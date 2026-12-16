import type postgres from "postgres";
import { getSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import { asPilotAdmin, type PilotAdmin, type PilotSql } from "./control-scope";
import {
  LIVE_EMAIL_APPROVAL_MIGRATION,
  LIVE_EMAIL_PROVIDER,
  LIVE_INTERNAL_TEMPLATE,
  liveEmailApprovalInput,
  parseLiveEmailProvider,
  publicLiveEmailReadiness,
  type LiveEmailReadiness,
  type RecordLiveEmailApprovalInput,
} from "./live-email";
import { fetchLiveEmailProviderStatus, sendLiveReadinessEmail } from "./live-email-transport";

export const LIVE_EMAIL_MAX_PER_24_HOURS = 5;

export type LiveEmailMessageStatus =
  | "sending"
  | "accepted"
  | "delivered"
  | "bounced"
  | "complained"
  | "suppressed"
  | "failed"
  | "uncertain"
  | "cancelled";

export type LiveEmailMessageView = {
  id: string;
  approvalId: string;
  recipient: string;
  status: LiveEmailMessageStatus;
  errorCode: string | null;
  hasProviderMessageId: boolean;
  canReconcile: boolean;
  createdAt: string;
  updatedAt: string;
  acceptedAt: string | null;
  deliveredAt: string | null;
  terminalAt: string | null;
};

export type LiveEmailApprovalView = {
  id: string;
  recipient: string;
  provider: "resend";
  fromAddress: string;
  owner: string;
  approver: string;
  approvedAt: string;
  expiresAt: string;
  consumedAt: string | null;
  revokedAt: string | null;
  eligible: boolean;
  state: "open" | "consumed" | "expired" | "revoked" | "inactive";
  suppressed: boolean;
  canSend: boolean;
};

export type LiveEmailSendOutcome = {
  outcome: "accepted" | "failed" | "uncertain" | "cancelled" | "duplicate";
  messageId: string | null;
  status: LiveEmailMessageStatus | null;
  errorCode: string | null;
  duplicate: boolean;
};

export type LiveEmailReconcileOutcome = {
  outcome:
    | "accepted"
    | "delivered"
    | "bounced"
    | "complained"
    | "suppressed"
    | "failed"
    | "unavailable";
  messageId: string;
  status: LiveEmailMessageStatus | null;
  errorCode: string | null;
  changed: boolean;
};

export type LiveEmailStatus = {
  readiness: LiveEmailReadiness;
  owners: { id: string; name: string }[];
  approval: LiveEmailApprovalView | null;
  messages: LiveEmailMessageView[];
  suppressions: {
    email: string;
    reason: "bounce" | "complaint" | "provider_suppressed";
    createdAt: string;
  }[];
  quota: { used: number; limit: number; remaining: number };
  preflight: LiveEmailPreflight;
};

export type LiveEmailOperationalBlocker =
  | "no-second-owner"
  | "unresolved-sends"
  | "quota-exhausted";

export type LiveEmailPreflight = {
  readyForApproval: boolean;
  blockers: LiveEmailOperationalBlocker[];
  unresolvedSends: number;
};

type Tx = postgres.TransactionSql;
type ProviderConfig = Extract<
  ReturnType<typeof parseLiveEmailProvider>,
  { configured: true }
>["config"];

type ApprovalRow = {
  id: string;
  recipient: string;
  provider: "resend";
  environment: "preview";
  from_address: string;
  provider_fingerprint: string;
  approved_by: string;
  owner_user_id: string;
  approver_revision: number;
  owner_revision: number;
  approved_at: Date;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
  revoke_reason: string | null;
  owner_name: string;
  approver_name: string;
  observed_at: Date;
  eligible: boolean;
};

type MessageRow = {
  id: string;
  approval_id: string;
  recipient: string;
  provider: string;
  from_address: string;
  provider_fingerprint: string;
  status: LiveEmailMessageStatus;
  error_code: string | null;
  provider_message_id: string | null;
  created_at: Date;
  updated_at: Date;
  accepted_at: Date | null;
  delivered_at: Date | null;
  terminal_at: Date | null;
};

type RepositoryOptions = {
  sql?: PilotSql;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
};

const iso = (value: Date | null): string | null => (value ? new Date(value).toISOString() : null);
const deliveryRank: Record<LiveEmailMessageStatus, number> = {
  cancelled: 0,
  sending: 0,
  uncertain: 1,
  accepted: 2,
  delivered: 3,
  failed: 4,
  bounced: 5,
  suppressed: 6,
  complained: 7,
};

function messageView(row: MessageRow): LiveEmailMessageView {
  const hasProviderMessageId =
    typeof row.provider_message_id === "string" && row.provider_message_id.length > 0;
  return {
    id: row.id,
    approvalId: row.approval_id,
    recipient: row.recipient,
    status: row.status,
    errorCode: row.error_code,
    hasProviderMessageId,
    canReconcile:
      hasProviderMessageId &&
      ["accepted", "delivered", "bounced", "complained", "suppressed", "failed"].includes(
        row.status,
      ),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    acceptedAt: iso(row.accepted_at),
    deliveredAt: iso(row.delivered_at),
    terminalAt: iso(row.terminal_at),
  };
}

function providerMatches(row: ApprovalRow | MessageRow, provider: ProviderConfig): boolean {
  return (
    row.provider === LIVE_EMAIL_PROVIDER &&
    row.from_address === provider.fromAddress &&
    row.provider_fingerprint === provider.fingerprint
  );
}

function approvalView(
  row: ApprovalRow,
  provider: ReturnType<typeof parseLiveEmailProvider>,
  suppressedEmails: ReadonlySet<string>,
  runtimeConfigured: boolean,
): LiveEmailApprovalView {
  const providerReady =
    runtimeConfigured &&
    provider.configured &&
    providerMatches(row, provider.config) &&
    provider.config.recipients.includes(row.recipient);
  const eligible = row.eligible === true && providerReady && row.environment === "preview";
  const consumed = row.consumed_at !== null;
  const revoked = row.revoked_at !== null;
  const expired = row.observed_at.getTime() >= row.expires_at.getTime();
  const state: LiveEmailApprovalView["state"] = revoked
    ? "revoked"
    : consumed
      ? "consumed"
      : expired
        ? "expired"
        : eligible
          ? "open"
          : "inactive";
  const suppressed = suppressedEmails.has(row.recipient.toLowerCase());
  return {
    id: row.id,
    recipient: row.recipient,
    provider: LIVE_EMAIL_PROVIDER,
    fromAddress: row.from_address,
    owner: row.owner_name,
    approver: row.approver_name,
    approvedAt: new Date(row.approved_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    consumedAt: iso(row.consumed_at),
    revokedAt: iso(row.revoked_at),
    eligible,
    state,
    suppressed,
    canSend: state === "open" && eligible && !suppressed,
  };
}

async function requireLiveMigration(tx: Tx): Promise<void> {
  const [installed] =
    await tx`select id from schema_migrations where id=${LIVE_EMAIL_APPROVAL_MIGRATION}`;
  if (!installed) throw new Error("Live email readiness unavailable");
}

function withLiveAdmin<T>(
  database: PilotSql,
  actor: AuthenticatedActor,
  write: boolean,
  run: (ctx: PilotAdmin) => Promise<T>,
): Promise<T> {
  return asPilotAdmin(database, actor, write, async (ctx) => {
    await requireLiveMigration(ctx.tx);
    return run(ctx);
  });
}

async function quotaUsed(tx: Tx, ctx: PilotAdmin): Promise<number> {
  const [row] = await tx<{ used: number }[]>`
    select count(*)::int as used from pilot_live_email_messages
    where workspace_id=${ctx.workspaceId} and scope_sha256=${ctx.scope}
      and created_at > clock_timestamp() - interval '24 hours'`;
  return row.used;
}

async function unresolvedSendCount(tx: Tx, ctx: PilotAdmin): Promise<number> {
  const [row] = await tx<{ count: number }[]>`
    select count(*)::int as count from pilot_live_email_messages
    where workspace_id=${ctx.workspaceId} and scope_sha256=${ctx.scope}
      and status in ('sending','uncertain')`;
  return row.count;
}

function latestApprovalSql(tx: Tx, ctx: PilotAdmin, id?: string, lock = false) {
  const filter = id ? tx`and a.id=${id}` : tx``;
  const lockClause = lock ? tx`for update of a` : tx``;
  return tx<ApprovalRow[]>`
    select a.id,a.recipient,a.provider,a.environment,a.from_address,a.provider_fingerprint,
      a.approved_by,a.owner_user_id,a.approver_revision,a.owner_revision,a.approved_at,a.expires_at,
      a.consumed_at,a.revoked_at,a.revoke_reason,owner.name owner_name,approver.name approver_name,
      clock_timestamp() observed_at,
      (a.scope_sha256=${ctx.scope} and approver.active and approver.role='Admin'
        and ap.active and ap.role=approver.role and ap.team_id is not distinct from approver.team_id
        and ap.access_revision=a.approver_revision
        and owner.active and owner.role in ('Staff','Manager','Admin')
        and op.active and op.role=owner.role and op.team_id is not distinct from owner.team_id
        and op.access_revision=a.owner_revision
        and (owner.team_id is null or exists(select from teams t where t.id=owner.team_id and t.active))
        and (approver.team_id is null or exists(select from teams t where t.id=approver.team_id and t.active))) eligible
    from pilot_live_email_approvals a
    join users owner on owner.id=a.owner_user_id
    join users approver on approver.id=a.approved_by
    left join staff_profiles ap on ap.user_id=a.approved_by
    left join staff_profiles op on op.user_id=a.owner_user_id
    where a.workspace_id=${ctx.workspaceId} ${filter}
    order by a.approved_at desc,a.id desc limit 1 ${lockClause}`;
}

async function messageById(tx: Tx, ctx: PilotAdmin, id: string, lock = false) {
  const [row] = await tx<MessageRow[]>`
    select m.id,m.approval_id,m.recipient,m.provider,m.from_address,a.provider_fingerprint,
      m.status,m.error_code,m.provider_message_id,m.created_at,m.updated_at,m.accepted_at,m.delivered_at,m.terminal_at
    from pilot_live_email_messages m
    join pilot_live_email_approvals a on a.id=m.approval_id
    where m.id=${id} and m.workspace_id=${ctx.workspaceId} and m.scope_sha256=${ctx.scope}
    ${lock ? tx`for update of m,a` : tx``}`;
  return row ?? null;
}

async function isSuppressed(tx: Tx, ctx: PilotAdmin, email: string): Promise<boolean> {
  const [row] = await tx`select 1 from pilot_live_email_suppressions
    where workspace_id=${ctx.workspaceId} and email=${email.toLowerCase()} limit 1`;
  return Boolean(row);
}

export function createPilotLiveEmailRepository(options: RepositoryOptions = {}) {
  const database = options.sql ?? getSqlClient();
  const env = options.env ?? process.env;
  const fetcher = options.fetchImpl ?? fetch;
  const profile = () => currentOperatingProfile();
  const provider = () => parseLiveEmailProvider(env);
  const readiness = () => publicLiveEmailReadiness(provider(), profile());

  return {
    async status(actor: AuthenticatedActor): Promise<LiveEmailStatus> {
      return withLiveAdmin(database, actor, false, async (ctx) => {
        const owners = await ctx.tx<{ id: string; name: string }[]>`
          select u.id,u.name from users u join staff_profiles sp on sp.user_id=u.id
          where u.id<>${ctx.adminId} and u.active and sp.active and sp.role=u.role
            and sp.team_id is not distinct from u.team_id and u.role in ('Staff','Manager','Admin')
            and (u.team_id is null or exists(select from teams t where t.id=u.team_id and t.active))
          order by u.name,u.id`;
        const suppressions = await ctx.tx<
          {
            email: string;
            reason: "bounce" | "complaint" | "provider_suppressed";
            created_at: Date;
          }[]
        >`
          select email,reason,created_at from pilot_live_email_suppressions
          where workspace_id=${ctx.workspaceId} and scope_sha256=${ctx.scope} order by created_at desc,email`;
        const suppressedEmails = new Set(suppressions.map((row) => row.email.toLowerCase()));
        const [latest] = await latestApprovalSql(ctx.tx, ctx);
        const messageRows = await ctx.tx<MessageRow[]>`
          select m.id,m.approval_id,m.recipient,m.provider,m.from_address,a.provider_fingerprint,
            m.status,m.error_code,m.provider_message_id,m.created_at,m.updated_at,m.accepted_at,m.delivered_at,m.terminal_at
          from pilot_live_email_messages m join pilot_live_email_approvals a on a.id=m.approval_id
          where m.workspace_id=${ctx.workspaceId} and m.scope_sha256=${ctx.scope}
          order by m.created_at desc,m.id desc limit 20`;
        const used = await quotaUsed(ctx.tx, ctx);
        const parsedProvider = provider();
        const publicReadiness = readiness();
        const unresolvedSends = await unresolvedSendCount(ctx.tx, ctx);
        const preflightBlockers: LiveEmailOperationalBlocker[] = [];
        if (owners.length === 0) preflightBlockers.push("no-second-owner");
        if (unresolvedSends > 0) preflightBlockers.push("unresolved-sends");
        if (used >= LIVE_EMAIL_MAX_PER_24_HOURS) preflightBlockers.push("quota-exhausted");
        return {
          readiness: publicReadiness,
          owners: [...owners],
          approval: latest
            ? approvalView(latest, parsedProvider, suppressedEmails, publicReadiness.configured)
            : null,
          messages: messageRows.map(messageView),
          suppressions: suppressions.map((row) => ({
            email: row.email,
            reason: row.reason,
            createdAt: new Date(row.created_at).toISOString(),
          })),
          quota: {
            used,
            limit: LIVE_EMAIL_MAX_PER_24_HOURS,
            remaining: Math.max(0, LIVE_EMAIL_MAX_PER_24_HOURS - used),
          },
          preflight: {
            readyForApproval: publicReadiness.configured && preflightBlockers.length === 0,
            blockers: preflightBlockers,
            unresolvedSends,
          },
        };
      });
    },

    async approve(actor: AuthenticatedActor, rawInput: RecordLiveEmailApprovalInput) {
      return withLiveAdmin(database, actor, true, async (ctx) => {
        const input = liveEmailApprovalInput.parse(rawInput);
        const parsedProvider = provider();
        const state = readiness();
        if (!parsedProvider.configured || !state.configured)
          throw new Error("Live email readiness is not active");
        if (!state.recipients.includes(input.recipient))
          throw new Error("Recipient is not approved internally");
        if (input.ownerUserId === ctx.adminId)
          throw new Error("A distinct accountable owner is required");
        const [owner] = await ctx.tx<{ access_revision: number }[]>`
          select sp.access_revision from users u join staff_profiles sp on sp.user_id=u.id
          where u.id=${input.ownerUserId} and u.active and sp.active and sp.role=u.role
            and sp.team_id is not distinct from u.team_id and u.role in ('Staff','Manager','Admin')
            and (u.team_id is null or exists(select from teams t where t.id=u.team_id and t.active))
          for share of u,sp`;
        if (!owner) throw new Error("Active owner required");
        if (await isSuppressed(ctx.tx, ctx, input.recipient))
          throw new Error("Recipient is suppressed");
        if ((await quotaUsed(ctx.tx, ctx)) >= LIVE_EMAIL_MAX_PER_24_HOURS)
          throw new Error("Live email quota reached");
        if ((await unresolvedSendCount(ctx.tx, ctx)) > 0)
          throw new Error("Unresolved live email sends require investigation");
        await ctx.tx`update pilot_live_email_approvals
          set revoked_at=clock_timestamp(),revoked_by=${ctx.adminId},revoke_reason='superseded'
          where workspace_id=${ctx.workspaceId} and revoked_at is null`;
        const [row] = await ctx.tx<{ id: string }[]>`
          insert into pilot_live_email_approvals(
            workspace_id,scope_sha256,provider,environment,from_address,provider_fingerprint,recipient,
            approved_by,owner_user_id,approver_revision,owner_revision,expires_at
          ) values(
            ${ctx.workspaceId},${ctx.scope},${LIVE_EMAIL_PROVIDER},'preview',${parsedProvider.config.fromAddress},
            ${parsedProvider.config.fingerprint},${input.recipient},${ctx.adminId},${input.ownerUserId},
            ${ctx.revision},${owner.access_revision},statement_timestamp()+${input.expiresInHours}::int * interval '1 hour'
          ) returning id`;
        return { id: row.id };
      });
    },

    async revoke(actor: AuthenticatedActor, id: string) {
      return withLiveAdmin(database, actor, true, async (ctx) => {
        const [row] = await ctx.tx`update pilot_live_email_approvals
          set revoked_at=clock_timestamp(),revoked_by=${ctx.adminId},revoke_reason='admin stop'
          where id=${id} and workspace_id=${ctx.workspaceId} and scope_sha256=${ctx.scope} and revoked_at is null returning id`;
        return Boolean(row);
      });
    },

    async send(actor: AuthenticatedActor, approvalId: string): Promise<LiveEmailSendOutcome> {
      type Reservation =
        | { reserved: false; existing: MessageRow }
        | { reserved: true; approvalId: string; messageId: string };
      const reservation = await withLiveAdmin(
        database,
        actor,
        true,
        async (ctx): Promise<Reservation> => {
          const parsedProvider = provider();
          if (!parsedProvider.configured || !readiness().configured)
            throw new Error("Live email readiness is not active");
          const [approval] = await latestApprovalSql(ctx.tx, ctx, approvalId, true);
          if (!approval) throw new Error("Live email approval unavailable");
          const [existing] = await ctx.tx<MessageRow[]>`
          select m.id,m.approval_id,m.recipient,m.provider,m.from_address,a.provider_fingerprint,
            m.status,m.error_code,m.provider_message_id,m.created_at,m.updated_at,m.accepted_at,m.delivered_at,m.terminal_at
          from pilot_live_email_messages m join pilot_live_email_approvals a on a.id=m.approval_id
          where m.approval_id=${approval.id} and m.workspace_id=${ctx.workspaceId} and m.scope_sha256=${ctx.scope} for update of m`;
          if (existing) return { reserved: false, existing };
          if ((await unresolvedSendCount(ctx.tx, ctx)) > 0)
            throw new Error("Unresolved live email sends require investigation");
          const suppressed = await isSuppressed(ctx.tx, ctx, approval.recipient);
          const view = approvalView(
            approval,
            parsedProvider,
            new Set(suppressed ? [approval.recipient] : []),
            true,
          );
          if (view.state !== "open" || !view.canSend)
            throw new Error("Live email approval is not active");
          if ((await quotaUsed(ctx.tx, ctx)) >= LIVE_EMAIL_MAX_PER_24_HOURS)
            throw new Error("Live email quota reached");
          const [consumed] =
            await ctx.tx`update pilot_live_email_approvals set consumed_at=clock_timestamp()
          where id=${approval.id} and workspace_id=${ctx.workspaceId} and scope_sha256=${ctx.scope}
            and revoked_at is null and consumed_at is null and expires_at>clock_timestamp() returning id`;
          if (!consumed) throw new Error("Live email approval changed");
          const idempotencyKey = `pilot-live-readiness/v1:${approval.id}`;
          const [message] = await ctx.tx<{ id: string }[]>`
          insert into pilot_live_email_messages(
            approval_id,workspace_id,scope_sha256,provider,from_address,recipient,template,idempotency_key,status
          ) values(
            ${approval.id},${ctx.workspaceId},${ctx.scope},${LIVE_EMAIL_PROVIDER},${approval.from_address},
            ${approval.recipient},${LIVE_INTERNAL_TEMPLATE},${idempotencyKey},'sending'
          ) returning id`;
          return { reserved: true, approvalId: approval.id, messageId: message.id };
        },
      );

      if (!reservation.reserved) {
        return {
          outcome: "duplicate",
          messageId: reservation.existing.id,
          status: reservation.existing.status,
          errorCode: reservation.existing.error_code,
          duplicate: true,
        };
      }

      return withLiveAdmin(database, actor, true, async (ctx): Promise<LiveEmailSendOutcome> => {
        const parsedProvider = provider();
        const state = readiness();
        const [approval] = await latestApprovalSql(ctx.tx, ctx, reservation.approvalId, true);
        if (!approval) throw new Error("Live email approval unavailable");
        const message = await messageById(ctx.tx, ctx, reservation.messageId, true);
        if (!message) throw new Error("Live email reservation missing");
        if (message.status !== "sending") {
          return {
            outcome: "duplicate",
            messageId: message.id,
            status: message.status,
            errorCode: message.error_code,
            duplicate: true,
          };
        }

        let blocked: string | null = null;
        if (!parsedProvider.configured || !state.configured) blocked = "preflight_not_ready";
        else if (approval.revoked_at !== null) blocked = "approval_revoked";
        else if (approval.observed_at.getTime() >= approval.expires_at.getTime())
          blocked = "approval_expired";
        else if (approval.consumed_at === null) blocked = "reservation_missing";
        else if (
          !providerMatches(approval, parsedProvider.config) ||
          !state.recipients.includes(approval.recipient)
        )
          blocked = "approval_inactive";
        else if (!approval.eligible) blocked = "approval_inactive";
        else if (approval.recipient !== message.recipient) blocked = "recipient_mismatch";
        else if (await isSuppressed(ctx.tx, ctx, approval.recipient))
          blocked = "recipient_suppressed";
        else if ((await quotaUsed(ctx.tx, ctx)) > LIVE_EMAIL_MAX_PER_24_HOURS)
          blocked = "quota_exceeded";

        if (blocked) {
          await ctx.tx`update pilot_live_email_messages set status='cancelled',error_code=${blocked},terminal_at=clock_timestamp(),updated_at=clock_timestamp() where id=${message.id}`;
          return {
            outcome: "cancelled",
            messageId: message.id,
            status: "cancelled",
            errorCode: blocked,
            duplicate: false,
          };
        }

        if (!parsedProvider.configured) throw new Error("Live email provider is not configured");
        const result = await sendLiveReadinessEmail(
          parsedProvider.config,
          {
            messageId: message.id,
            approvalId: approval.id,
            recipient: message.recipient,
            idempotencyKey: `pilot-live-readiness/v1:${approval.id}`,
          },
          fetcher,
        );
        if (result.kind === "accepted") {
          await ctx.tx`update pilot_live_email_messages set status='accepted',provider_message_id=${result.providerMessageId},
            error_code=null,accepted_at=clock_timestamp(),updated_at=clock_timestamp() where id=${message.id}`;
          await ctx.tx`insert into pilot_live_email_events(message_id,event_type,provider_event_id,occurred_at)
            values(${message.id},'accepted',${`resend:send:${message.id}`},clock_timestamp()) on conflict (provider_event_id) do nothing`;
          return {
            outcome: "accepted",
            messageId: message.id,
            status: "accepted",
            errorCode: null,
            duplicate: false,
          };
        }
        if (result.kind === "rejected") {
          await ctx.tx`update pilot_live_email_messages set status='failed',error_code=${result.code},terminal_at=clock_timestamp(),updated_at=clock_timestamp() where id=${message.id}`;
          await ctx.tx`insert into pilot_live_email_events(message_id,event_type,provider_event_id,occurred_at)
            values(${message.id},'failed',${`resend:send:${message.id}`},clock_timestamp()) on conflict (provider_event_id) do nothing`;
          return {
            outcome: "failed",
            messageId: message.id,
            status: "failed",
            errorCode: result.code,
            duplicate: false,
          };
        }
        await ctx.tx`update pilot_live_email_messages set status='uncertain',error_code=${result.code},updated_at=clock_timestamp() where id=${message.id}`;
        return {
          outcome: "uncertain",
          messageId: message.id,
          status: "uncertain",
          errorCode: result.code,
          duplicate: false,
        };
      });
    },

    async reconcile(
      actor: AuthenticatedActor,
      messageId: string,
    ): Promise<LiveEmailReconcileOutcome> {
      const lookup = await withLiveAdmin(database, actor, false, async (ctx) => {
        const parsedProvider = provider();
        if (!parsedProvider.configured) throw new Error("Live email provider is not configured");
        const message = await messageById(ctx.tx, ctx, messageId);
        if (!message || !message.provider_message_id)
          throw new Error("Provider message reference unavailable");
        if (!providerMatches(message, parsedProvider.config))
          throw new Error("Provider identity changed");
        return { config: parsedProvider.config, providerMessageId: message.provider_message_id };
      });
      const statusResult = await fetchLiveEmailProviderStatus(
        lookup.config,
        lookup.providerMessageId,
        fetcher,
      );
      if (statusResult.kind === "unavailable")
        return {
          outcome: "unavailable",
          messageId,
          status: null,
          errorCode: statusResult.code,
          changed: false,
        };
      return withLiveAdmin(database, actor, true, async (ctx) => {
        const parsedProvider = provider();
        if (!parsedProvider.configured) throw new Error("Live email provider is not configured");
        const message = await messageById(ctx.tx, ctx, messageId, true);
        if (
          !message ||
          !message.provider_message_id ||
          !providerMatches(message, parsedProvider.config)
        )
          throw new Error("Provider identity changed");
        const target = statusResult.status;
        if (
          deliveryRank[target] < deliveryRank[message.status] ||
          (target === "accepted" && message.status !== "sending" && message.status !== "uncertain")
        ) {
          const current = message.status;
          if (
            current !== "accepted" &&
            current !== "delivered" &&
            current !== "bounced" &&
            current !== "complained" &&
            current !== "suppressed" &&
            current !== "failed"
          ) {
            return {
              outcome: "unavailable",
              messageId,
              status: current,
              errorCode: message.error_code,
              changed: false,
            };
          }
          return {
            outcome: current,
            messageId,
            status: current,
            errorCode: message.error_code,
            changed: false,
          };
        }
        if (target === message.status) {
          return {
            outcome: target,
            messageId,
            status: message.status,
            errorCode: message.error_code,
            changed: false,
          };
        }
        const changed =
          target !== message.status || (target === "accepted" && message.status !== "accepted");
        if (changed) {
          await ctx.tx`update pilot_live_email_messages set status=${target},error_code=null,updated_at=clock_timestamp(),
            delivered_at=case when ${target}='delivered' then coalesce(delivered_at,clock_timestamp()) else delivered_at end,
            terminal_at=case when ${target} in ('bounced','complained','suppressed','failed') then coalesce(terminal_at,clock_timestamp()) else terminal_at end
            where id=${message.id}`;
        }
        const providerEventId = `resend:status:${message.provider_message_id}:${target}`;
        await ctx.tx`insert into pilot_live_email_events(message_id,event_type,provider_event_id,occurred_at)
          values(${message.id},${target},${providerEventId},clock_timestamp()) on conflict (provider_event_id) do nothing`;
        if (target === "complained") {
          await ctx.tx`insert into pilot_live_email_suppressions(workspace_id,scope_sha256,email,reason,provider_event_id)
            values(${ctx.workspaceId},${ctx.scope},${message.recipient},'complaint',${providerEventId})
            on conflict (workspace_id,email) do update set reason='complaint',provider_event_id=excluded.provider_event_id,updated_at=clock_timestamp()`;
        } else if (target === "bounced" || target === "suppressed") {
          await ctx.tx`insert into pilot_live_email_suppressions(workspace_id,scope_sha256,email,reason,provider_event_id)
            values(${ctx.workspaceId},${ctx.scope},${message.recipient},${target === "bounced" ? "bounce" : "provider_suppressed"},${providerEventId})
            on conflict (workspace_id,email) do nothing`;
        }
        return {
          outcome: target,
          messageId,
          status: changed ? target : message.status,
          errorCode: null,
          changed,
        };
      });
    },
  };
}
