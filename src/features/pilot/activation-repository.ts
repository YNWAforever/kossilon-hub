import { getSqlClient } from "@/server/db/client";
import { senderFingerprint, simulateEmail } from "@/server/email-activation-runtime";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  currentOperatingProfile,
  resolveEmergencyPauses,
} from "@/features/runtime/operating-profile";
import { asPilotAdmin, type PilotAdmin, type PilotSql } from "./control-scope";
import {
  approvalInput,
  emailStageFromEnv,
  resolveEmailActivation,
  type EmailApproval,
  type RehearsalStage,
  type RecordEmailApprovalInput,
} from "./email-activation";

function currentSender() {
  return senderFingerprint(process.env.KOSSILON_SIMULATION_FROM);
}

// An owner and Admin must both still hold the exact access granted at approval.
// Do not filter revoked, expired or stale records out before selecting the latest.
async function readActivation({ tx, workspaceId, scope }: PilotAdmin) {
  const [row] = await tx<
    {
      id: string;
      max_stage: RehearsalStage;
      provider_fingerprint: string;
      allowed_recipients: string[];
      eligible: boolean;
      approved_at: Date;
      expires_at: Date;
      revoked_at: Date | null;
      owner_name: string;
      approver_name: string;
      observed_at: Date;
      used: number;
    }[]
  >`select a.id,a.max_stage,a.provider_fingerprint,a.allowed_recipients,a.approved_at,a.expires_at,a.revoked_at,
    owner.name owner_name,approver.name approver_name,clock_timestamp() observed_at,
    (select coalesce(sum(s.simulated_count),0)::int from pilot_email_simulations s where s.approval_id=a.id) as used,
    (a.scope_sha256=${scope} and a.environment='preview' and approver.active and approver.role='Admin'
      and ap.active and ap.role=approver.role and ap.team_id is not distinct from approver.team_id and ap.access_revision=a.approver_revision
      and owner.active and owner.role in ('Staff','Manager','Admin') and op.active and op.role=owner.role
      and op.team_id is not distinct from owner.team_id and op.access_revision=a.owner_revision
      and (owner.team_id is null or exists(select from teams t where t.id=owner.team_id and t.active))
      and (approver.team_id is null or exists(select from teams t where t.id=approver.team_id and t.active))) eligible
    from pilot_activation_approvals a join users owner on owner.id=a.owner_user_id join users approver on approver.id=a.approved_by
    left join staff_profiles ap on ap.user_id=a.approved_by left join staff_profiles op on op.user_id=a.owner_user_id
    where a.workspace_id=${workspaceId} and a.capability='email_delivery'
    order by a.approved_at desc,a.id desc limit 1`;
  const approval: EmailApproval | null = row
    ? {
        id: row.id,
        workspaceId,
        capability: "email_delivery",
        environment: "preview",
        maxStage: row.max_stage,
        providerFingerprint: row.provider_fingerprint,
        allowedRecipients: row.allowed_recipients,
        approvedAt: row.approved_at.toISOString(),
        expiresAt: row.expires_at.toISOString(),
        revokedAt: row.revoked_at?.toISOString() ?? null,
      }
    : null;
  const requestedStage = emailStageFromEnv(process.env);
  const resolved = resolveEmailActivation({
    profile: currentOperatingProfile(),
    requestedStage,
    workspaceId,
    environment: "preview",
    providerFingerprint: currentSender(),
    approval: row?.eligible ? approval : null,
    now: row?.observed_at ?? new Date(),
  });
  const count = resolved.stage === "pilot_recipients" ? resolved.allowedRecipients.length : 1;
  const activation =
    resolved.stage !== "disabled" && row && row.used + count > 10
      ? {
          stage: "disabled" as const,
          approvalId: null,
          allowedRecipients: [],
          reason: "limit-reached" as const,
        }
      : resolved;
  return {
    activation,
    requestedStage,
    grant:
      row && approval
        ? {
            id: row.id,
            maxStage: row.max_stage,
            used: row.used,
            owner: row.owner_name,
            approver: row.approver_name,
            eligible: row.eligible === true,
            expiresAt: approval.expiresAt,
            revokedAt: approval.revokedAt,
          }
        : null,
  };
}

export function createPilotActivationRepository(sql: PilotSql = getSqlClient()) {
  return {
    status(actor: AuthenticatedActor) {
      return asPilotAdmin(sql, actor, false, async (ctx) => {
        const { tx, adminId, workspaceId, scope } = ctx;
        const state = await readActivation(ctx);
        const owners = await tx<
          { id: string; name: string }[]
        >`select u.id,u.name from users u join staff_profiles sp on sp.user_id=u.id
          where u.id<>${adminId} and u.active and sp.active and sp.role=u.role and sp.team_id is not distinct from u.team_id
          and u.role in ('Staff','Manager','Admin') and (u.team_id is null or exists(select from teams t where t.id=u.team_id and t.active)) order by u.name,u.id`;
        const history = await tx<
          {
            id: string;
            stage: RehearsalStage;
            count: number;
            at: Date;
            actor: string;
            approval: string;
          }[]
        >`
          select s.id,s.stage,s.simulated_count as count,s.created_at as at,u.name actor,s.approval_id approval from pilot_email_simulations s
          join pilot_activation_approvals a on a.id=s.approval_id join users u on u.id=s.actor_user_id
          where a.workspace_id=${workspaceId} and a.scope_sha256=${scope} order by s.created_at desc,s.id desc limit 20`;
        const teams = await tx<
          { id: string; name: string }[]
        >`select id,name from teams where active order by name,id`;
        const [safety] = await tx<
          { active_reminders: number; outbox_rows: number }[]
        >`select (select count(*)::int from companies where reminder_activation_id is not null) as active_reminders,
          (select count(*)::int from notification_outbox) as outbox_rows`;
        return {
          ...state,
          owners: [...owners],
          teams: [...teams],
          senderConfigured: !!currentSender(),
          pauses: resolveEmergencyPauses(process.env),
          safety: {
            activeCompanyReminders: safety.active_reminders,
            outboxRows: safety.outbox_rows,
          },
          history: history.map((row) => ({ ...row, at: row.at.toISOString() })),
        };
      });
    },
    recordEmailApproval(actor: AuthenticatedActor, raw: RecordEmailApprovalInput) {
      return asPilotAdmin(
        sql,
        actor,
        true,
        async ({ tx, workspaceId, scope, adminId, revision }) => {
          const input = approvalInput.parse(raw);
          const sender = currentSender();
          if (
            !sender ||
            !currentOperatingProfile().allows.outboundClientChannels.includes("email") ||
            emailStageFromEnv(process.env) === "disabled" ||
            input.ownerUserId === adminId
          )
            throw new Error("Approval unavailable");
          const [owner] = await tx<
            { access_revision: number }[]
          >`select sp.access_revision from users u join staff_profiles sp on sp.user_id=u.id
          where u.id=${input.ownerUserId} and u.active and sp.active and sp.role=u.role and sp.team_id is not distinct from u.team_id
          and u.role in ('Staff','Manager','Admin') and (u.team_id is null or exists(select from teams t where t.id=u.team_id and t.active)) for share of u,sp`;
          if (!owner) throw new Error("Active owner required");
          await tx`update pilot_activation_approvals set revoked_at=clock_timestamp(),revoked_by=${adminId},revoke_reason='superseded'
          where workspace_id=${workspaceId} and capability='email_delivery' and revoked_at is null`;
          const [row] = await tx<{ id: string }[]>`insert into pilot_activation_approvals(
          workspace_id,scope_sha256,capability,max_stage,environment,provider_fingerprint,allowed_recipients,
          approved_by,owner_user_id,approver_revision,owner_revision,approved_at,expires_at)
          values(${workspaceId},${scope},'email_delivery',${input.maxStage},'preview',${sender},${input.allowedRecipients},
          ${adminId},${input.ownerUserId},${revision},${owner.access_revision},statement_timestamp(),
          statement_timestamp()+${input.expiresInHours}::int * interval '1 hour') returning id`;
          return { id: row.id };
        },
      );
    },
    revokeEmailApproval(actor: AuthenticatedActor, id: string) {
      return asPilotAdmin(sql, actor, true, async ({ tx, workspaceId, scope, adminId }) => {
        const [row] =
          await tx`update pilot_activation_approvals set revoked_at=clock_timestamp(), revoked_by=${adminId},revoke_reason='admin stop'
          where workspace_id=${workspaceId} and scope_sha256=${scope} and id=${id} and revoked_at is null returning id`;
        return !!row;
      });
    },
    simulate(actor: AuthenticatedActor, id: string) {
      return asPilotAdmin(sql, actor, true, async (ctx) => {
        const { tx, adminId, scope } = ctx;
        const { activation } = await readActivation(ctx);
        if (!activation.approvalId || activation.approvalId !== id)
          throw new Error("Inactive approval");
        const result = await simulateEmail(activation, new Date());
        const [receipt] =
          await tx`insert into pilot_email_simulations(approval_id,actor_user_id,stage,simulated_count)
          select a.id,${adminId},${result.stage},${result.simulated} from pilot_activation_approvals a where a.id=${id}
          and a.scope_sha256=${scope} and a.revoked_at is null and a.expires_at>clock_timestamp()
          and (select coalesce(sum(simulated_count),0) from pilot_email_simulations where approval_id=a.id)+${result.simulated}<=10 returning id`;
        if (!receipt) throw new Error("Expired or exhausted approval");
        return result;
      });
    },
  };
}
