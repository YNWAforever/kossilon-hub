import type postgres from "postgres";

import {
  createSqlClient,
  getSqlClient,
  type CreateSqlClientOptions,
  type SqlClient,
} from "@/server/db/client";
import type {
  EnqueuedNotification,
  DispatchSummary,
  EnqueueNotificationInput,
  NotificationDelivery,
  NotificationOutboxRecord,
} from "./types";
import { staleNotificationCutoff } from "./types";
import {
  currentOperatingProfile,
  isAutomaticReminderNotification,
} from "@/features/runtime/operating-profile";
import { CLIENT_SEND_WINDOW_EXEMPT_LIKE } from "./send-window";
import { sha256Hex } from "@/lib/sha256";

type QueryClient = SqlClient | postgres.TransactionSql;

// A pause invalidates all earlier generations, including an in-flight attempt
// that later reports a retryable failure. Only the final pre-provider fence
// needs to serialize with a concurrent company pause.
function reminderAllowed(sql: QueryClient, fence = false) {
  return sql`(notification_outbox.notification_type not in (
    'annual_return_reminder_1_month','annual_return_reminder_2_week','annual_return_reminder_1_week',
    'service_subscription_reminder_1_month','service_subscription_reminder_2_week','service_subscription_reminder_1_week'
  ) or exists (
    select 1 from companies policy
    where policy.id=notification_outbox.company_id and to_jsonb(policy)->>'status'='active'
      and to_jsonb(policy)->>'reminder_activation_id'=notification_outbox.payload->>'reminderActivationId'
    ${fence ? sql`for share of policy` : sql``}
  ))`;
}
// Cover old pending rows and recheck immediately before a provider attempt.
function dispatchAllowed(sql: QueryClient) {
  const profile = currentOperatingProfile();
  if (profile.id !== "standard" || profile.allows.outboundClientChannels.length === 0)
    return sql`false`;
  if (profile.allows.automaticReminderSweeps) return sql`true`;
  return sql`(notification_type !~ '^(annual_return|service_subscription)_reminder_' or notification_type ~ '_manual$')`;
}
/**
 * Bounce, complaint and provider suppressions, firm-wide.
 *
 * Two stores. `notification_email_suppressions` (0101) is written by the Resend
 * webhook (`resend-webhook.ts`) for mail this outbox sent. The pilot live-email
 * ledger (0094) records what the internal readiness lane learned. The address is
 * the firm's problem whichever of them learned it, so the outbox honours every
 * row of both, regardless of workspace. Without a configured webhook only the
 * pilot ledger is ever written, and bounces of production mail go unnoticed.
 */
type SuppressionStores = { pilot: boolean; webhook: boolean };
async function suppressionStores(sql: QueryClient): Promise<SuppressionStores> {
  // Both migrations are rollout-optional, and either can be missing alone: a
  // database without them must keep dispatching rather than fail every claim on
  // a missing relation.
  const [row] = await sql<SuppressionStores[]>`
    select to_regclass('pilot_live_email_suppressions') is not null as pilot,
      to_regclass('notification_email_suppressions') is not null as webhook`;
  return { pilot: row?.pilot === true, webhook: row?.webhook === true };
}
function recipientNotSuppressed(sql: QueryClient, stores: SuppressionStores) {
  if (!stores.pilot && !stores.webhook) return sql`true`;
  return sql`(notification_outbox.channel <> 'email' or notification_outbox.recipient is null or not (
    ${
      stores.pilot
        ? sql`exists (
            select 1 from pilot_live_email_suppressions suppression
            where lower(suppression.email) = lower(btrim(notification_outbox.recipient))
          )`
        : sql`false`
    } or ${
      stores.webhook
        ? sql`exists (
            select 1 from notification_email_suppressions suppression
            where suppression.email = lower(btrim(notification_outbox.recipient))
          )`
        : sql`false`
    }
  ))`;
}
// Outside the client send window only staff-internal SLA alerts may be claimed.
function sendWindowAllows(sql: QueryClient, clientFacing: boolean | undefined) {
  return clientFacing === false
    ? sql`notification_outbox.notification_type like ${CLIENT_SEND_WINDOW_EXEMPT_LIKE}`
    : sql`true`;
}
type NotificationSqlOptions = CreateSqlClientOptions & { sql?: QueryClient };
type NotificationRow = {
  id: string;
  company_id: string;
  work_item_id: string | null;
  channel: NotificationOutboxRecord["channel"];
  notification_type: string;
  idempotency_key: string;
  recipient: string | null;
  payload: postgres.JSONValue | null;
  status: NotificationOutboxRecord["status"];
  attempt_count: number;
  max_attempts: number;
  next_attempt_at: string | Date;
  provider_message_id: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  sent_at: string | Date | null;
  retention_until: string | Date;
};

const RETRY_BASE_SECONDS = 60;
const RETRY_MAX_SECONDS = 60 * 60;

/**
 * How long a row may sit in 'processing' before another run may claim it.
 *
 * claimDue used to select only 'pending' and 'failed', and nothing else ever
 * moved a row out of 'processing'. A Worker killed between the claim and
 * markSent/markRetry — a CPU limit, an eviction, a deploy — stranded that
 * notification permanently, with no error anywhere: the SLA escalation simply
 * never arrived.
 *
 * Generous relative to a dispatch (seconds) so a slow run is not double-sent
 * while it is still working; short enough that a stranded row recovers on the
 * next few cron ticks rather than never. attempt_count was already incremented
 * at claim time, so a row that strands repeatedly still exhausts max_attempts
 * instead of looping forever.
 */
const PROCESSING_VISIBILITY_TIMEOUT_SECONDS = 15 * 60;

export function processingReclaimCutoff(now: string): string {
  return new Date(Date.parse(now) - PROCESSING_VISIBILITY_TIMEOUT_SECONDS * 1000).toISOString();
}

export function nextRetryAt(attempt: number, now: string): string {
  const normalizedAttempt = Math.max(1, Math.floor(attempt));
  const delaySeconds = Math.min(
    RETRY_MAX_SECONDS,
    RETRY_BASE_SECONDS * 2 ** Math.min(normalizedAttempt - 1, 10),
  );
  return new Date(Date.parse(now) + delaySeconds * 1000).toISOString();
}

/**
 * Idempotency keys must distinguish recipients without retaining their email
 * address or phone number after the outbox row is redacted.
 */
export async function notificationRecipientKey(
  recipient: string | null | undefined,
): Promise<string> {
  if (recipient === null || recipient === undefined) return "none";
  return sha256Hex(recipient);
}

/**
 * Replaces a legacy plaintext recipient embedded in an existing key while
 * preserving the surrounding key shape and any replay lookup contract.
 */
export async function redactNotificationIdempotencyKey(
  key: string,
  recipient: string | null,
  rowId: string,
): Promise<string> {
  if (!recipient) return key;
  const segments = key.split(":");
  if (!segments.includes(recipient)) return key;
  return sha256Hex(`${recipient}\u0000${rowId}`).then((replacement) =>
    segments.map((segment) => (segment === recipient ? replacement : segment)).join(":"),
  );
}

export async function notificationIdempotencyKey(input: {
  companyId: string;
  workItemId?: string | null;
  channel: string;
  notificationType: string;
  recipient?: string | null;
}): Promise<string> {
  return [
    "notification",
    input.companyId,
    input.workItemId ?? "none",
    input.channel,
    input.notificationType,
    await notificationRecipientKey(input.recipient),
  ].join(":");
}

function iso(value: string | Date | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function mapRow(row: NotificationRow): NotificationOutboxRecord {
  return {
    id: row.id,
    companyId: row.company_id,
    workItemId: row.work_item_id,
    channel: row.channel,
    notificationType: row.notification_type,
    idempotencyKey: row.idempotency_key,
    recipient: row.recipient,
    payload: row.payload,
    status: row.status,
    attemptCount: row.attempt_count,
    maxAttempts: row.max_attempts,
    nextAttemptAt: new Date(row.next_attempt_at).toISOString(),
    providerMessageId: row.provider_message_id,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    sentAt: iso(row.sent_at),
    retentionUntil: new Date(row.retention_until).toISOString(),
  };
}

export async function enqueueNotification(
  client: QueryClient,
  input: EnqueueNotificationInput,
): Promise<EnqueuedNotification> {
  const profile = currentOperatingProfile();
  if (profile.id !== "standard" || !profile.allows.outboundClientChannels.includes(input.channel)) {
    throw new Error("Operating profile does not allow outbound client messaging on this channel.");
  }
  if (
    !profile.allows.automaticReminderSweeps &&
    isAutomaticReminderNotification(input.notificationType)
  ) {
    throw new Error("Operating profile does not allow automatic reminder queueing.");
  }
  const idempotencyKey =
    input.idempotencyKey ??
    (await notificationIdempotencyKey({
      companyId: input.companyId,
      workItemId: input.workItemId,
      channel: input.channel,
      notificationType: input.notificationType,
      recipient: input.recipient,
    }));
  const rows = await client<NotificationRow[]>`
    insert into notification_outbox (
      work_item_id, company_id, channel, notification_type, idempotency_key,
      recipient, payload, max_attempts, retention_until
    ) values (
      ${input.workItemId ?? null}, ${input.companyId}, ${input.channel},
      ${input.notificationType}, ${idempotencyKey}, ${input.recipient ?? null},
      ${client.json(input.payload ?? {})}, ${input.maxAttempts ?? 5},
      coalesce(${input.retentionUntil ?? null}, now() + interval '90 days')
    )
    on conflict (idempotency_key) do nothing
    returning *
  `;
  if (rows[0]) return { ...mapRow(rows[0]), idempotentReplay: false };

  // The key already existed. Returning the old row silently is how a recurring
  // reminder came to be counted as sent without ever being queued, so the fact
  // travels with the value rather than being left for the caller to infer.
  const existing = await client<NotificationRow[]>`
    select * from notification_outbox where idempotency_key = ${idempotencyKey} limit 1
  `;
  if (!existing[0]) throw new Error("Unable to load idempotent notification outbox row.");
  return { ...mapRow(existing[0]), idempotentReplay: true };
}

function withTransaction<T>(
  client: QueryClient,
  callback: (tx: postgres.TransactionSql) => Promise<T>,
) {
  return "begin" in client
    ? (client.begin(callback) as Promise<T>)
    : callback(client as postgres.TransactionSql);
}

export type NotificationOutboxRepository = {
  enqueue(input: EnqueueNotificationInput): Promise<NotificationOutboxRecord>;
  claimDue(
    now: string,
    limit: number,
    options?: {
      channels?: readonly NotificationOutboxRecord["channel"][];
      /** See types.ts: false restricts the claim to staff-internal SLA alerts. */
      clientFacing?: boolean;
    },
  ): Promise<NotificationOutboxRecord[]>;
  /**
   * Cancels queued notifications belonging to fixture-origin companies, so a
   * fixture replay cannot message a real recipient. Called before every claim.
   */
  cancelFixtureOriginNotifications(now: string): Promise<{ cancelled: number }>;
  /**
   * Settles a queued notification that has waited so long it is no longer news.
   *
   * `claimDue` takes any pending row whose `next_attempt_at` has passed, with no
   * upper bound on age. That is fine while a dispatcher runs every few minutes,
   * and wrong the moment one does not: production sat with four pending SLA
   * alerts for two months, and enabling dispatch would have delivered them as if
   * they described that morning's work. A backlog must not become a burst of
   * obsolete messages the first time delivery resumes.
   *
   * Optional so existing repository fakes keep compiling; the dispatch path
   * feature-detects it.
   */
  supersedeStaleNotifications?(now: string, olderThan: string): Promise<{ superseded: number }>;
  /**
   * Records that a transport call is about to be made, before it is made, so a
   * dispatch with no recorded outcome can never be silently re-sent.
   *
   * Fenced like the terminal writes, and `false` means it did not land, so the
   * caller must not make the transport call.
   */
  markDispatchStarted(id: string, input: { attemptCount: number }): Promise<boolean>;
  /**
   * The terminal writes all take the attempt_count the claim returned and fence on
   * it, and all report whether they actually landed.
   *
   * Without the fence they matched on `status = 'processing'` alone. The reclaim
   * re-enters that same state, so when a slow-but-alive dispatch and its reclaimer
   * both sent, whichever wrote first won and the other's write silently matched
   * nothing — while the dispatcher counted both as sent. `false` means this claim
   * was superseded: the row belongs to a later attempt and must not be counted.
   */
  markSent(
    id: string,
    input: {
      providerMessageId: string | null;
      delivery: NotificationDelivery;
      sentAt: string;
      attemptCount: number;
    },
  ): Promise<boolean>;
  markRetry(
    id: string,
    input: { errorCode: string; errorMessage: string; now: string; attemptCount: number },
  ): Promise<boolean>;
  markFailed(
    id: string,
    input: {
      errorCode: string;
      errorMessage: string;
      now: string;
      attemptCount: number;
      /**
       * Settles the row so nothing can ever claim it again.
       *
       * `status = 'failed'` alone is not terminal: claimDue takes
       * `status in ('pending','failed') and next_attempt_at <= now` for any row
       * with attempt_count < max_attempts, and markFailed writes
       * next_attempt_at = now. A provider-accepted send settled without this is
       * re-claimed on the next tick and the client gets a second copy. It is also
       * what makes the row redactable at all -- redactExpired only settles a
       * 'failed' row once its attempts are spent.
       */
      spendAttempts?: boolean;
    },
  ): Promise<boolean>;
  failStranded(now: string, limit?: number): Promise<{ failed: number }>;
  redactExpired(now: string, limit?: number): Promise<{ redacted: number }>;
  /**
   * Settles a claimed row as 'cancelled' because the chase it was queued for no
   * longer applies. Not a failure: the recipient was not contacted, but nothing
   * broke either, so it must not be retried and must not be recorded with an
   * error code that reads as a delivery failure. Fenced on the claim's
   * attempt_count, exactly like the other terminal writes.
   */
  cancel(id: string, input: { attemptCount: number; reason: string }): Promise<boolean>;
  cancelSuppressedRecipients(now: string): Promise<{ cancelled: number }>;
  releaseForSendWindow(
    id: string,
    input: { attemptCount: number; notBefore: string },
  ): Promise<boolean>;
  close(): Promise<void>;
};

export function createNotificationOutboxRepository(
  options?: NotificationSqlOptions,
): NotificationOutboxRepository;
export function createNotificationOutboxRepository(
  databaseUrl: string,
  options?: CreateSqlClientOptions,
): NotificationOutboxRepository;
export function createNotificationOutboxRepository(
  databaseUrlOrOptions: string | NotificationSqlOptions = {},
  maybeOptions: CreateSqlClientOptions = {},
): NotificationOutboxRepository {
  const databaseUrl = typeof databaseUrlOrOptions === "string" ? databaseUrlOrOptions : undefined;
  const suppliedSql =
    typeof databaseUrlOrOptions === "string" ? undefined : databaseUrlOrOptions.sql;
  const options: CreateSqlClientOptions =
    typeof databaseUrlOrOptions === "string" ? maybeOptions : databaseUrlOrOptions;
  const sql = suppliedSql ?? (databaseUrl ? createSqlClient(databaseUrl, options) : getSqlClient());
  const ownsClient = Boolean(databaseUrl) && !suppliedSql;

  return {
    enqueue: (input) => enqueueNotification(sql, input),
    async claimDue(now, limit, options) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 500)
        throw new Error("Outbox limit must be between 1 and 500.");
      const channels = options?.channels ? [...options.channels] : null;
      if (channels?.length === 0) return [];
      return withTransaction(sql, async (tx) => {
        const suppressions = await suppressionStores(tx);
        const rows = await tx<NotificationRow[]>`
          select * from notification_outbox
          where attempt_count < max_attempts
            and created_at >= ${staleNotificationCutoff(now)}
            -- Origin is a predicate of the CLAIM, not only of the cancel pass that
            -- runs just before it. Those are two statements and the five-minute
            -- cron holds no lease, so a reminder enqueued for a fixture-origin
            -- company after the cancel swept past -- or during an overlapping tick
            -- -- was claimed, and a claimed row is one dispatch away from a real
            -- client's phone. The cancel pass still runs: it is what SETTLES those
            -- rows, so they stop sitting due forever.
            --
            -- Phrased as "not in (the fixtures)" rather than as a positive
            -- data_origin test because companies_data_origin_idx is partial on
            -- data_origin <> 'client': the index can answer "which companies are
            -- fixtures" and nothing else, so the positive form would seq-scan
            -- companies on every cron tick. companies.id is the primary key, so
            -- the subquery yields no nulls and NOT IN cannot collapse to unknown.
            and company_id not in (select id from companies where data_origin <> 'client')
            and (${channels}::text[] is null or channel = any(${channels}::text[]))
          and ${dispatchAllowed(tx)} and ${reminderAllowed(tx)}
            and ${recipientNotSuppressed(tx, suppressions)}
            and ${sendWindowAllows(tx, options?.clientFacing)}
            and not exists(select 1 from annual_return_cases h where h.company_id=notification_outbox.company_id and h.import_origin='historical' and (h.id::text=notification_outbox.payload->>'caseId' or exists(select 1 from work_items hw where hw.id=notification_outbox.work_item_id and hw.annual_return_case_id=h.id)))
            -- A marker means a transport call was BEGUN for this row and no
            -- outcome was ever recorded, so the provider may already have the
            -- message. Re-claiming it is how the same statutory reminder reached a
            -- client twice: the attempt fence only makes the loser's markSent
            -- fail, long after both dispatches went out. WOZTELL takes no
            -- client-side idempotency key, so nothing downstream can collapse the
            -- duplicate. failStranded settles these for a human instead.
            --
            -- Terminal writes clear the marker, so an ordinary retry is unaffected.
            and dispatch_started_attempt is null
            and (
              (status in ('pending', 'failed') and next_attempt_at <= ${now})
              -- Stranded by a Worker that died mid-dispatch. Without this the row
              -- is never claimable again and the notification is silently lost.
              or (status = 'processing' and updated_at <= ${processingReclaimCutoff(now)})
            )
          order by next_attempt_at asc, created_at asc
          limit ${limit}
          for update skip locked
        `;
        if (rows.length === 0) return [];
        const ids = rows.map((row) => row.id);
        const claimed = await tx<NotificationRow[]>`
          update notification_outbox
          set status = 'processing', attempt_count = attempt_count + 1, updated_at = now()
          where id = any(${ids}::uuid[])
          returning *
        `;
        return claimed.map(mapRow);
      });
    },
    /**
     * Cancels anything queued for a company that is fixture data.
     *
     * The plan forbids sending customer reminders during fixture replay, and
     * nothing enforced it: the only thing standing between a seeded company and
     * a live message was that the seed happens not to create a contact row.
     *
     * Enforced here, at the last gate before dispatch, rather than in each
     * producer. The annual-return sweep, the subscription sweep and the
     * staff-initiated follow-up all queue through this table, and a guard in one
     * of them is a guard the next producer will not have.
     *
     * 'cancelled' is a status notification_outbox has always permitted and
     * nothing has ever written. It is the honest terminal state here: the row is
     * not pending, not failed, and must never be retried.
     */
    async cancelFixtureOriginNotifications(now) {
      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        -- updated_at records when, because notification_outbox has no
        -- completed_at column -- this query named one and threw on every call,
        -- so the fixture-origin guard did not run at all. sent_at would be the
        -- wrong column to reach for instead: nothing was sent, and that is the
        -- entire point of cancelling.
        set status = 'cancelled', updated_at = now(),
          last_error_code = 'fixture-origin'
        where status in ('pending', 'failed', 'processing')
          -- Redacted rows are excluded, and this is not tidiness. The retention
          -- constraint requires last_error_code to be null once redacted_at is
          -- set, so writing 'fixture-origin' onto one throws -- and because this
          -- runs at the head of the dispatch path, the whole dispatch pass would
          -- then fail on every tick, forever, since the offending row never goes
          -- away. redactExpired settles 'failed' rows past retention, which is
          -- squarely inside the status filter above. Verified against Postgres.
          --
          -- Nothing is lost by skipping them: a redacted row is already settled,
          -- its content is gone, and its attempts are spent.
          and redacted_at is null
          and next_attempt_at <= ${now}
          and (company_id in (select id from companies where data_origin <> 'client') or not (not exists(select 1 from annual_return_cases h where h.company_id=notification_outbox.company_id and h.import_origin='historical' and (h.id::text=notification_outbox.payload->>'caseId' or exists(select 1 from work_items hw where hw.id=notification_outbox.work_item_id and hw.annual_return_case_id=h.id)))))
        returning id
      `;
      return { cancelled: rows.length };
    },
    async supersedeStaleNotifications(now, olderThan) {
      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        -- 'cancelled' rather than 'failed': nothing went wrong, the message
        -- simply stopped being worth sending. claimDue takes 'pending' and
        -- 'failed', so this settles the row permanently.
        set status = 'cancelled', updated_at = now(),
          last_error_code = 'stale-superseded'
        where (
          (status in ('pending', 'failed') and next_attempt_at <= ${now})
          or (status = 'processing' and dispatch_started_attempt is null)
        )
          -- Same reason as the fixture-origin sweep above: a redacted row must
          -- keep last_error_code null or the retention constraint throws, and
          -- this runs at the head of the dispatch path where one throw would
          -- fail the pass forever.
          and redacted_at is null
          and created_at < ${olderThan}
        returning id
      `;
      return { superseded: rows.length };
    },
    /**
     * Records that a transport call is about to be made, before it is made.
     *
     * If the write does not land the dispatch must not proceed — the whole point
     * is that no send happens without a marker to say it might have. A throw
     * honoured that; a 0-row update did not. The update is fenced on the claim's
     * attempt_count, and a row another run has reclaimed re-enters 'processing'
     * with the count moved on, so it matches nothing — and the caller went on to
     * send, unmarked, a message the reclaimer is also sending. So this reports
     * whether it applied, exactly like the terminal writes below.
     */
    async markDispatchStarted(id, input) {
      return withTransaction(sql, async (tx) => {
        const suppressions = await suppressionStores(tx);
        const rows = await tx<{ id: string }[]>`
          update notification_outbox
          set dispatch_started_attempt = ${input.attemptCount}, updated_at = now()
          where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
            and company_id in (select id from companies where data_origin = 'client')
            and ${dispatchAllowed(tx)} and ${reminderAllowed(tx, true)}
            and ${recipientNotSuppressed(tx, suppressions)}
            and not exists(select 1 from annual_return_cases h where h.company_id=notification_outbox.company_id and h.import_origin='historical' and (h.id::text=notification_outbox.payload->>'caseId' or exists(select 1 from work_items hw where hw.id=notification_outbox.work_item_id and hw.annual_return_case_id=h.id)))
          returning id
        `;
        return rows.length === 1;
      });
    },
    /**
     * Terminal send. In the same statement as `status = 'sent'`, and only for a
     * confirmed live-provider acknowledgement of a NEW automated reminder, it
     * records the acceptance evidence that moves the filing's reminder counter.
     *
     * Why here and not in a caller hook: the claim fence and this update are one
     * atomic fact. A second write after it (even a few milliseconds later) can be
     * lost by a crash, and the reminder then sits accepted-by-the-provider with
     * `reminders_sent` still short by one. The queue event already carries the
     * case and milestone, so the link is `metadata->>'outboxId'` and no payload
     * read (which retention nulls) is involved.
     *
     * Scope is deliberately narrow: simulated/local deliveries never count, a
     * missing provider id never counts (the invariant in types.ts ties it to a
     * real provider acknowledgement), and a row with no
     * `annual_return_reminder_queued` event is a legacy row whose counter was
     * already advanced at enqueue — it must not be counted twice.
     *
     * Both the evidence insert and the counter update are guarded on the outbox
     * id, so even a replayed call records nothing the second time.
     */
    async markSent(id, input) {
      const rows = await sql<{ applied: number; accepted: number }[]>`
        with updated as (
          update notification_outbox set status = 'sent', provider_message_id = ${input.providerMessageId},
            delivery = ${input.delivery}, sent_at = ${input.sentAt}, updated_at = now(),
            -- Outcome recorded, so the row is no longer unknown and the marker has
            -- done its job. Left set, it would only make the row unclaimable.
            dispatch_started_attempt = null
          where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
          returning id, notification_type
        ),
        queued as (
          select
            te.case_id,
            te.company_id,
            te.metadata->>'milestone' as milestone,
            te.metadata->>'channel' as channel
          from updated u
          join timeline_events te
            on te.event_type = 'annual_return_reminder_queued'
            and te.metadata->>'outboxId' = u.id::text
          where u.notification_type like 'annual_return_reminder_%'
            and ${input.delivery}::text = 'provider'
            and ${input.providerMessageId}::text is not null
          limit 1
        ),
        accepted as (
          insert into timeline_events (
            company_id, case_id, event_type, actor_type, actor_id, description, metadata
          )
          select
            q.company_id, q.case_id, 'annual_return_reminder_sent', 'system', null,
            'Automated reminder accepted by the provider.',
            jsonb_build_object(
              'milestone', q.milestone,
              'channel', q.channel,
              'outboxId', ${id}::text,
              'providerMessageId', ${input.providerMessageId}::text,
              'acceptedAt', ${input.sentAt}::text
            )
          from queued q
          where not exists (
            select 1 from timeline_events evidence
            where evidence.case_id = q.case_id
              and evidence.event_type = 'annual_return_reminder_sent'
              and evidence.metadata->>'outboxId' = ${id}::text
          )
          returning case_id
        ),
        counted as (
          update annual_return_cases arc
          set reminders_sent = arc.reminders_sent + 1,
              -- Only the status the sweep advances. A person may have moved the
              -- case on while the provider was being called; their work wins.
              current_status = case
                when arc.current_status = 'Upcoming' then 'Client reminder sent'
                else arc.current_status
              end,
              updated_at = now()
          from accepted a
          where arc.id = a.case_id
          returning arc.id
        )
        select
          (select count(*)::int from updated) as applied,
          (select count(*)::int from counted) as accepted
      `;
      return rows[0]?.applied === 1;
    },
    async markRetry(id, input) {
      let applied = false;
      await withTransaction(sql, async (tx) => {
        const rows = await tx<{ attempt_count: number; allowed: boolean }[]>`
          select attempt_count, ${reminderAllowed(tx, true)} as allowed
          from notification_outbox where id = ${id} for update
        `;
        if (!rows[0]) throw new Error("Notification outbox row not found.");
        const updated = await tx<{ id: string }[]>`
          update notification_outbox set status = ${rows[0].allowed ? "failed" : "cancelled"}, next_attempt_at = ${nextRetryAt(rows[0].attempt_count, input.now)},
            last_error_code = ${rows[0].allowed ? input.errorCode : "company_reminders_paused"}, last_error_message = ${input.errorMessage}, updated_at = now(),
            -- The outcome is recorded, so the marker is spent. It must be cleared
            -- or this row -- a perfectly ordinary retry -- would never be claimed
            -- again.
            dispatch_started_attempt = null
          where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
          returning id
        `;
        applied = updated.length === 1;
      });
      return applied;
    },
    /**
     * A claim-time recheck refused the send. `cancelled` is a settlement, not a
     * delivery failure: nothing was attempted, so no error code that an operator
     * could mistake for "the message bounced", and no attempt is spent.
     */
    async cancel(id, input) {
      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        set status = 'cancelled', updated_at = now(),
            last_error_code = 'chase_no_longer_applies',
            last_error_message = ${input.reason},
            dispatch_started_attempt = null
        where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
        returning id
      `;
      return rows.length === 1;
    },
    async cancelSuppressedRecipients(now) {
      const suppressions = await suppressionStores(sql);
      if (!suppressions.pilot && !suppressions.webhook) return { cancelled: 0 };
      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        set status = 'cancelled', updated_at = now(),
          last_error_code = 'recipient_suppressed',
          last_error_message = 'The address bounced, complained or is suppressed by the email provider.'
        where (
          (status in ('pending', 'failed') and attempt_count < max_attempts and next_attempt_at <= ${now})
          or (status = 'processing' and dispatch_started_attempt is null)
        )
          -- Same reason as the fixture-origin sweep: a redacted row must keep
          -- last_error_code null or the retention constraint throws.
          and redacted_at is null
          and not ${recipientNotSuppressed(sql, suppressions)}
        returning id
      `;
      return { cancelled: rows.length };
    },
    async releaseForSendWindow(id, input) {
      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        set status = 'pending', attempt_count = attempt_count - 1,
          next_attempt_at = ${input.notBefore}, updated_at = now(),
          dispatch_started_attempt = null
        where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
          and attempt_count > 0
        returning id
      `;
      return rows.length === 1;
    },
    async markFailed(id, input) {
      const rows = await sql<{ id: string }[]>`
        update notification_outbox set status = 'failed', next_attempt_at = ${input.now},
          last_error_code = ${input.errorCode}, last_error_message = ${input.errorMessage}, updated_at = now(),
          -- Terminal, and the outcome is written down; the marker is spent.
          dispatch_started_attempt = null,
          -- 'failed' is not by itself terminal: claimDue takes a failed row whose
          -- next_attempt_at has passed for as long as attempts remain, and the
          -- line above sets next_attempt_at = now. A caller settling a send the
          -- provider ALREADY accepted has to say so, or the next tick delivers a
          -- second copy -- and redactExpired, which skips a failed row with
          -- attempts left, would keep the recipient past retention forever.
          attempt_count = case
            when ${input.spendAttempts ?? false}::boolean or not ${reminderAllowed(sql, true)} then max_attempts
            else attempt_count
          end
        where id = ${id} and status = 'processing' and attempt_count = ${input.attemptCount}
        returning id
      `;
      return rows.length === 1;
    },
    /**
     * retention_until was written on every insert and read back on every row, and
     * nothing ever acted on it — the column, its check constraint and its index
     * existed while the table grew without bound, carrying recipient addresses and
     * message bodies indefinitely.
     *
     * This REDACTS rather than deletes, which is what the schema was built for:
     * `redacted_at` plus a check constraint spelling out the redacted shape
     * (recipient, payload, provider_message_id and both error columns all null),
     * and `notification_outbox_retention_idx on (retention_until) where
     * redacted_at is null` — an index whose only purpose is finding rows due for
     * redaction. The row survives with its id, company, work item, channel, type,
     * status and timestamps, so the audit trail of "we sent this client their
     * statutory reminder" outlives the phone number it was sent to. For a
     * regulated firm that distinction matters; an earlier draft of this deleted
     * the row outright and would have destroyed that record.
     *
     * Only settled rows are touched: anything pending, mid-dispatch, or failed
     * within its attempt budget keeps its recipient, because redacting it would
     * null the address it still needs to be delivered to.
     *
     * Bounded per run because it shares a five-minute cron with the dispatch pass.
     * `redacted_at is null` in the subquery matches the partial index predicate,
     * so this uses the index rather than scanning.
     */
    /**
     * Finalises rows stranded in 'processing' on their LAST attempt.
     *
     * The reclaim branch in claimDue is gated on `attempt_count < max_attempts`,
     * and claimDue increments the count when it claims. So a row claimed on its
     * final attempt whose Worker then died sits at status='processing' with
     * attempt_count = max_attempts: claimDue will not take it again, and
     * redactExpired skips it because 'processing' is not settled. It is stuck
     * forever and invisible — the same failure the reclaim was written to fix,
     * one attempt later.
     *
     * Marking it 'failed' makes it terminal, gives it an error code an operator
     * can search for, and lets retention redact it in due course. It is NOT
     * re-sent: the attempt budget is spent.
     */
    async failStranded(now, limit = 500) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
        throw new Error("Outbox stranded limit must be between 1 and 5000.");
      }

      const rows = await sql<{ id: string }[]>`
        update notification_outbox
        set status = 'failed',
            last_error_code = case
              when dispatch_started_attempt is not null then 'dispatch_outcome_unknown'
              else 'dispatch_stranded'
            end,
            last_error_message = case
              when dispatch_started_attempt is not null
                then 'A send was begun and no outcome was recorded. The provider may already have delivered it; decide by hand rather than re-sending.'
              else 'Dispatch did not complete before the visibility timeout and no attempts remain.'
            end,
            -- Spending the budget on the marker arm is not bookkeeping tidiness:
            -- redactExpired only settles a 'failed' row once attempt_count >=
            -- max_attempts, so a row escalated with attempts left would keep its
            -- recipient and message body past retention, forever. The attempts are
            -- genuinely spent -- this row must never be dispatched again.
            attempt_count = case
              when dispatch_started_attempt is not null then max_attempts
              else attempt_count
            end,
            updated_at = now()
        where id in (
          select id from notification_outbox
          where status = 'processing'
            -- Two distinct strandings settle here. The original: attempts are
            -- spent, so nothing will ever claim this row again. The second: a
            -- transport call was begun and no outcome was recorded, so claimDue
            -- refuses the row NO MATTER how many attempts remain -- re-sending on
            -- an unknown outcome is exactly what must not happen. Without this
            -- arm such a row would be neither re-sent nor settled nor visible,
            -- which is the silent loss the reclaim was written to end.
            and (attempt_count >= max_attempts or dispatch_started_attempt is not null)
            and updated_at <= ${processingReclaimCutoff(now)}
          order by updated_at asc
          limit ${limit}
          for update skip locked
        )
        returning id
      `;

      return { failed: rows.length };
    },
    async redactExpired(now, limit = 500) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 5000) {
        throw new Error("Outbox redaction limit must be between 1 and 5000.");
      }

      return withTransaction(sql, async (tx) => {
        const rows = await tx<{ id: string; idempotency_key: string; recipient: string | null }[]>`
          select id, idempotency_key, recipient from notification_outbox
          where redacted_at is null
            and retention_until <= ${now}
            and (
              status in ('sent', 'cancelled')
              or (status = 'failed' and attempt_count >= max_attempts)
            )
          order by retention_until asc
          limit ${limit}
          for update skip locked
        `;
        for (const row of rows) {
          await tx`
            update notification_outbox
            set redacted_at = now(),
                recipient = null,
                payload = null,
                provider_message_id = null,
                last_error_code = null,
                last_error_message = null,
                idempotency_key = ${await redactNotificationIdempotencyKey(row.idempotency_key, row.recipient, row.id)},
                updated_at = now()
            where id = ${row.id}
          `;
        }
        return { redacted: rows.length };
      });
    },
    async close() {
      if (ownsClient && "end" in sql) await sql.end();
    },
  };
}

export type { DispatchSummary };
