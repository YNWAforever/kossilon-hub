import type { TransactionSql } from "postgres";
import {
  createSqlClient,
  getSqlClient,
  type CreateSqlClientOptions,
  type SqlClient,
} from "@/server/db/client";
import type { MaintenanceRunOutcome, MaintenanceRunRecord } from "./health";
import type { SchemaLedger } from "./schema-health";
import { readSchemaCatalog } from "./schema-catalog";
import { readReleaseCatalog } from "./release-catalog";
import { createTrustRepository } from "@/features/trust/repository";
import type { ReminderSafetySnapshot } from "@/features/trust/reminders";
import type { RecoveryEvidence } from "@/features/trust/controls";

/**
 * Reads and writes the record of the scheduled tick.
 *
 * The write side is called by the maintenance entrypoint, which is actor-free --
 * a scheduler has no request to derive an actor from -- and the read side by a
 * staff-gated server function. Same table, one file, because a record nobody
 * reads is as useless as a screen with nothing behind it.
 */

type RunRow = {
  platform_trigger_verified: string | null;
  execution_scope: string | null;
  correlation_id: string | null;
  job_counts: MaintenanceRunRecord["jobCounts"];
  id: string;
  scheduled_for: string | Date;
  started_at: string | Date;
  finished_at: string | Date;
  duration_ms: number;
  outcome: MaintenanceRunOutcome;
  failed_passes: string[];
  dispatch_sent: number | string | null;
  dispatch_suppressed: number | string | null;
  trigger_source: "scheduled" | "manual";
};

type DepthRow = {
  pending: string | number;
  processing: string | number;
  retrying: string | number;
  failed: string | number;
  due_now: string | number;
  oldest_pending_at: string | Date | null;
};

export type MaintenanceRunDraft = {
  scheduledFor: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outcome: MaintenanceRunOutcome;
  /** The whole ScheduledMaintenanceResult, stored as jsonb. */
  passes: unknown;
  failedPasses: readonly string[];
  /**
   * Composed from `MaintenancePassFailure.message` only, never from a thrown
   * value: a maintenance failure can carry a provider payload or a connection
   * string, and this row is read by a screen.
   */
  failureSummary: string | null;
  triggerSource: "scheduled" | "manual";
};

export type JobQueueDepth = {
  pending: number;
  processing: number;
  /**
   * Failed an attempt and waiting to run again.
   *
   * Counted apart from `failed`, because the two need opposite reactions and the
   * screen previously merged them. `claimDue` matches
   * `status in ('pending','failed')` while `attempt_count < max_attempts`, so a
   * backing-off job is live work -- and folding it into a failure count made a
   * queue that was entirely mid-retry render as idle with some dead rows.
   */
  retrying: number;
  /** Attempts exhausted. The only genuinely terminal state, and it needs a person. */
  failed: number;
  /** Pending or retrying and already due. What the next tick should pick up. */
  dueNow: number;
  /**
   * When the oldest unfinished job arrived -- pending or retrying. Null when
   * there is none.
   *
   * A depth on its own cannot tell a busy queue from a stuck one -- fifty jobs
   * arriving every tick and fifty jobs that have sat there since March look
   * identical. This is the difference.
   */
  oldestPendingAt: string | null;
};

export type QueueDepths = {
  documentScans: JobQueueDepth;
  documentAnalysis: JobQueueDepth;
  notifications: JobQueueDepth;
  /**
   * Approved packages nothing has been able to transmit. Under
   * BLOCKED_INTEGRATION: external-handoff-destination this is every prepared
   * package, and it is a missing integration rather than a fault -- which is why
   * it is its own number and not folded into a failure count.
   */
  handoffsAwaitingTransmission: number;
};

export type MaintenanceRunRepository = {
  schemaCatalog(): ReturnType<typeof readSchemaCatalog>;
  releaseCatalog(): ReturnType<typeof readReleaseCatalog>;
  maintenanceLeaseHealth(): Promise<{
    startedUnknown: number;
    claimedExpired: number;
    lastStartedAt: string | null;
  }>;
  recordRun(draft: MaintenanceRunDraft): Promise<{ id: string }>;
  /** Most recent first, every trigger source. What the run table on screen shows. */
  listRecentRuns(limit?: number): Promise<MaintenanceRunRecord[]>;
  /**
   * Most recent scheduled runs only.
   *
   * The health rule judges the schedule, and a window filled with manual runs
   * would leave it nothing to judge -- twelve invocations by hand would push
   * every cron row out of view and make a healthy schedule read as
   * `never-observed`.
   */
  listRecentScheduledRuns(limit?: number): Promise<MaintenanceRunRecord[]>;
  /**
   * Recent scheduled candidates, regardless of platform verification.
   *
   * The cron reaches the app over authenticated HTTP, so its runs are recorded
   * as candidates until someone correlates them with platform logs. That means
   * the strict list above can be empty while the schedule is demonstrably
   * alive. Liveness (is the cron firing now?) reads this list; trust (has the
   * schedule been platform-verified?) still comes from the strict one.
   */
  listRecentScheduledCandidates(limit?: number): Promise<MaintenanceRunRecord[]>;
  /**
   * The last clean scheduled run in ALL of history, not within a window.
   *
   * "When did this last work" is a question about the whole record. Deriving it
   * from the same twelve rows the staleness rule uses meant that twelve
   * consecutive partial ticks -- an hour of one pass failing -- made the screen
   * say the schedule had never once succeeded, while the row proving otherwise
   * sat just outside the window.
   */
  lastScheduledSuccessAt(): Promise<string | null>;
  queueDepths(now: string): Promise<QueueDepths>;
  /**
   * What `schema_migrations` records, or that it is not there.
   *
   * The one read in this repository that must survive the database being in the
   * wrong state, because that is the state it exists to report. It asks whether
   * the table is visible before selecting from it, so a database that has never
   * been migrated answers the question instead of throwing on the way to
   * answering it.
   */
  schemaLedger(): Promise<SchemaLedger>;
  /**
   * Whether the analysis pass has ever recorded a text-layer extraction: the
   * runtime evidence for `document-text-extraction` (see capabilities.ts).
   */
  textLayerObserved(): Promise<boolean>;
  /** Aggregate company-reminder safety for trust controls, with no recipients or content. */
  reminderSafety(): Promise<ReminderSafetySnapshot>;
  recoveryEvidence(): Promise<RecoveryEvidence | null>;
  /**
   * Which database this runtime is connected to.
   *
   * Two deployment records can agree on the commit while pointing at different
   * Neon branches; without this, "the scheduler is stale" is unactionable.
   * `branchId` is Neon's branch identifier when the platform exposes it, null
   * otherwise. No hostname or credential is returned. `/api/health` is public
   * and publishes only a fingerprint of this (`databaseFingerprint`).
   */
  databaseIdentity(): Promise<{ database: string; branchId: string | null }>;
  close(): Promise<void>;
};

const DEFAULT_RUN_LIMIT = 20;

/**
 * Separator for the failed-pass list, written as an escape so nothing between
 * here and Postgres can mangle a raw control byte. A unit separator appears in
 * no pass name, so joining cannot depend on a convention holding.
 */
const PASS_SEPARATOR = "\u0001";

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function isoOrNull(value: string | Date | null): string | null {
  return value === null ? null : iso(value);
}

function count(value: string | number): number {
  return Number(value);
}

function jobCounts(value: unknown): MaintenanceRunRecord["jobCounts"] {
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const keys = ["claimed", "completed", "failed", "unknown", "skipped"] as const;
  if (!keys.every((key) => Number.isSafeInteger(row[key]) && Number(row[key]) >= 0)) return null;
  return Object.fromEntries(keys.map((key) => [key, row[key]])) as NonNullable<
    MaintenanceRunRecord["jobCounts"]
  >;
}

function mapRun(row: RunRow): MaintenanceRunRecord {
  return {
    id: row.id,
    ...(row.execution_scope ? { executionScope: row.execution_scope } : {}),
    ...(row.execution_scope === "safe-maintenance-only"
      ? { platformTriggerVerified: row.platform_trigger_verified === "true" }
      : {}),
    ...(row.correlation_id ? { correlationId: row.correlation_id } : {}),
    ...(row.job_counts ? { jobCounts: jobCounts(row.job_counts) } : {}),
    scheduledFor: iso(row.scheduled_for),
    startedAt: iso(row.started_at),
    finishedAt: iso(row.finished_at),
    durationMs: Number(row.duration_ms),
    outcome: row.outcome,
    failedPasses: row.failed_passes ?? [],
    // DispatchSummary always writes both counts together, so today this only
    // fires when the pass produced no summary at all -- `passes` was absent,
    // or the dispatch pass itself threw. Checked per half rather than as one
    // presence check, so a future shape change that adds one count without
    // the other cannot report half a fact as a whole one.
    dispatch:
      row.dispatch_sent === null || row.dispatch_suppressed === null
        ? null
        : {
            sent: Number(row.dispatch_sent),
            suppressedFixtureOrigin: Number(row.dispatch_suppressed),
          },
    triggerSource: row.trigger_source,
  };
}

function mapDepth(row: DepthRow | undefined): JobQueueDepth {
  if (!row) {
    return { pending: 0, processing: 0, retrying: 0, failed: 0, dueNow: 0, oldestPendingAt: null };
  }
  return {
    pending: count(row.pending),
    processing: count(row.processing),
    retrying: count(row.retrying),
    failed: count(row.failed),
    dueNow: count(row.due_now),
    oldestPendingAt: isoOrNull(row.oldest_pending_at),
  };
}

export function createMaintenanceRunRepository(
  databaseUrl?: string,
  options: CreateSqlClientOptions & { sql?: SqlClient | TransactionSql } = {},
): MaintenanceRunRepository {
  const sql = options.sql ?? (databaseUrl ? createSqlClient(databaseUrl, options) : getSqlClient());
  // Only a client this factory opened is a client this factory may close. The
  // shared singleton is used by every other repository in the request.
  const ownsClient = Boolean(databaseUrl) && !options.sql;

  // Shared by listRecentRuns and listRecentScheduledRuns below: both read the
  // same table for the same shape, and a hand-copied second list is exactly
  // the kind of thing one query can update without the other -- leaving
  // whichever screen reads the missed copy reporting dispatch as permanently
  // unknown. One fragment means there is nothing to fall out of sync.
  const runColumns = sql`
    id, scheduled_for, started_at, finished_at, duration_ms,
    outcome, failed_passes, trigger_source,
    passes->>'executionScope' execution_scope,passes->>'runId' correlation_id,passes->'counts' job_counts,
    passes->>'platformTriggerVerified' platform_trigger_verified,
    (passes -> 'dispatch' ->> 'sent')::int dispatch_sent,
    (passes -> 'dispatch' ->> 'suppressedFixtureOrigin')::int dispatch_suppressed
  `;

  async function depthOf(
    table: "document_scan_jobs" | "document_analysis_jobs" | "notification_outbox",
    now: string,
  ): Promise<JobQueueDepth> {
    // A table name cannot be a bound parameter, so each query is written out
    // against a literal table rather than interpolated from a variable.
    const rows =
      table === "document_scan_jobs"
        ? await sql<DepthRow[]>`
            select
              count(*) filter (where status = 'pending') pending,
                count(*) filter (where status = 'processing') processing,
                -- Failed an attempt and scheduled to run again. claimDue matches
                -- status in ('pending','failed') while attempts remain, so these
                -- are live work, not wreckage.
                count(*) filter (where status = 'failed' and attempt_count < max_attempts) retrying,
                -- Attempts exhausted. This is the only genuinely terminal one.
                count(*) filter (where status = 'failed' and attempt_count >= max_attempts) failed,
                count(*) filter (
                  where (status = 'pending' or (status = 'failed' and attempt_count < max_attempts))
                    and next_attempt_at <= ${now}
                ) due_now,
                min(created_at) filter (
                  where status = 'pending' or (status = 'failed' and attempt_count < max_attempts)
                ) oldest_pending_at
            from document_scan_jobs
          `
        : table === "document_analysis_jobs"
          ? await sql<DepthRow[]>`
              select
                count(*) filter (where status = 'pending') pending,
                count(*) filter (where status = 'processing') processing,
                -- Failed an attempt and scheduled to run again. claimDue matches
                -- status in ('pending','failed') while attempts remain, so these
                -- are live work, not wreckage.
                count(*) filter (where status = 'failed' and attempt_count < max_attempts) retrying,
                -- Attempts exhausted. This is the only genuinely terminal one.
                count(*) filter (where status = 'failed' and attempt_count >= max_attempts) failed,
                count(*) filter (
                  where (status = 'pending' or (status = 'failed' and attempt_count < max_attempts))
                    and next_attempt_at <= ${now}
                ) due_now,
                min(created_at) filter (
                  where status = 'pending' or (status = 'failed' and attempt_count < max_attempts)
                ) oldest_pending_at
              from document_analysis_jobs
            `
          : await sql<DepthRow[]>`
              select
                count(*) filter (where status = 'pending') pending,
                count(*) filter (where status = 'processing') processing,
                -- Failed an attempt and scheduled to run again. claimDue matches
                -- status in ('pending','failed') while attempts remain, so these
                -- are live work, not wreckage.
                count(*) filter (where status = 'failed' and attempt_count < max_attempts) retrying,
                -- Attempts exhausted. This is the only genuinely terminal one.
                count(*) filter (where status = 'failed' and attempt_count >= max_attempts) failed,
                count(*) filter (
                  where (status = 'pending' or (status = 'failed' and attempt_count < max_attempts))
                    and next_attempt_at <= ${now}
                ) due_now,
                min(created_at) filter (
                  where status = 'pending' or (status = 'failed' and attempt_count < max_attempts)
                ) oldest_pending_at
              from notification_outbox
            `;

    return mapDepth(rows[0]);
  }

  return {
    async recordRun(draft) {
      /**
       * Built in SQL from a delimited string, not passed as an array parameter.
       *
       * `sql.array` resolves its element type through a map the driver fills in
       * lazily from the server, and until it does the value goes out as plain
       * `text` -- so the insert is refused against a `text[]` column whether the
       * array is empty or not. Casting cannot rescue it, because by then the
       * value has already been serialised as `dispatchDue,redactNotifications`
       * rather than as an array literal. `string_to_array` has no inference in
       * it at all.
       *
       * The separator is a unit separator rather than a comma so this does not
       * quietly depend on pass names never containing one.
       *
       * CI found this, twice. It was not findable by reading, and not findable
       * by the local suite, which skips every database test.
       */
      const failedPasses =
        draft.failedPasses.length > 0
          ? sql`string_to_array(${[...draft.failedPasses].join(PASS_SEPARATOR)}, ${PASS_SEPARATOR})`
          : sql`'{}'::text[]`;

      const rows = await sql<{ id: string }[]>`
        insert into maintenance_runs (
          scheduled_for, started_at, finished_at, duration_ms,
          outcome, passes, failed_passes, failure_summary, trigger_source
        ) values (
          ${draft.scheduledFor}, ${draft.startedAt}, ${draft.finishedAt}, ${draft.durationMs},
          ${draft.outcome}, ${sql.json(draft.passes as never)},
          ${failedPasses}, ${draft.failureSummary},
          ${draft.triggerSource}
        )
        returning id
      `;
      return { id: rows[0].id };
    },

    async listRecentScheduledRuns(limit = DEFAULT_RUN_LIMIT) {
      const rows = await sql<RunRow[]>`
        select ${runColumns}
        from maintenance_runs
        where trigger_source = 'scheduled'
          and (passes->>'executionScope' is distinct from 'safe-maintenance-only'
            or passes->>'platformTriggerVerified' = 'true')
        order by scheduled_for desc
        limit ${limit}
      `;
      return rows.map(mapRun);
    },

    async listRecentScheduledCandidates(limit = DEFAULT_RUN_LIMIT) {
      const rows = await sql<RunRow[]>`
        select ${runColumns}
        from maintenance_runs
        where trigger_source = 'scheduled'
        order by scheduled_for desc
        limit ${limit}
      `;
      return rows.map(mapRun);
    },

    async lastScheduledSuccessAt() {
      const rows = await sql<{ finished_at: string | Date | null }[]>`
        select max(finished_at) finished_at
        from maintenance_runs
        where trigger_source = 'scheduled' and outcome = 'succeeded'
          and (passes->>'executionScope' is distinct from 'safe-maintenance-only'
            or passes->>'platformTriggerVerified' = 'true')
      `;
      return isoOrNull(rows[0]?.finished_at ?? null);
    },

    async listRecentRuns(limit = DEFAULT_RUN_LIMIT) {
      const rows = await sql<RunRow[]>`
        select ${runColumns}
        from maintenance_runs
        order by scheduled_for desc
        limit ${limit}
      `;
      return rows.map(mapRun);
    },

    async queueDepths(now) {
      const [documentScans, documentAnalysis, notifications, handoffs] = await Promise.all([
        depthOf("document_scan_jobs", now),
        depthOf("document_analysis_jobs", now),
        depthOf("notification_outbox", now),
        sql<{ prepared: string | number }[]>`
          select count(*) prepared from package_handoffs where status = 'prepared'
        `,
      ]);

      return {
        documentScans,
        documentAnalysis,
        notifications,
        handoffsAwaitingTransmission: count(handoffs[0]?.prepared ?? 0),
      };
    },

    async schemaLedger() {
      // One catalog read keeps the ledger and the release receipt consistent;
      // the reconciled lineage proves forward candidates with the receipt.
      return (await readSchemaCatalog(sql)).ledger;
    },

    schemaCatalog: () => readSchemaCatalog(sql),
    releaseCatalog: () =>
      "begin" in sql
        ? sql.begin("isolation level repeatable read read only", (tx) => readReleaseCatalog(tx))
        : readReleaseCatalog(sql),
    async maintenanceLeaseHealth() {
      const [row] = await sql<
        { started_unknown: number; claimed_expired: number; last_started_at: string | null }[]
      >`
        select count(*) filter(where state='unknown' or (state='started' and lease_expires_at<=now()))::int started_unknown,
          count(*) filter(where state='claimed' and lease_expires_at<=now())::int claimed_expired,
          max(started_at)::text last_started_at from maintenance_job_runs
      `;
      return {
        startedUnknown: row.started_unknown,
        claimedExpired: row.claimed_expired,
        lastStartedAt: row.last_started_at,
      };
    },
    async databaseIdentity() {
      const [row] = await sql<{ database: string; branch_id: string | null }[]>`
        select current_database() as database, current_setting('neon.branch_id', true) as branch_id
      `;
      return {
        database: row?.database ?? "unknown",
        branchId: row?.branch_id ?? null,
      };
    },
    async textLayerObserved() {
      const [row] = await sql<{ observed: boolean }[]>`
        select exists(
          select 1 from document_version_texts where extraction_method = 'text-layer'
        ) observed
      `;
      return row?.observed === true;
    },
    reminderSafety: () => createTrustRepository(sql).reminderSafety(),
    async recoveryEvidence() {
      const { recoveryRuntime } = await import("@/features/trust/workspace");
      const runtime = recoveryRuntime();
      if (!runtime?.secret) return null;
      const { readRecovery } = await import("@/features/trust/recovery-repository");
      const read = (tx: TransactionSql) => readRecovery(tx, runtime.workspace);
      return "begin" in sql
        ? sql.begin("isolation level repeatable read read only", read)
        : read(sql);
    },

    async close() {
      if (ownsClient && "end" in sql) await sql.end();
    },
  };
}
