import { createHash } from "node:crypto";

import {
  defaultToleranceSeconds,
  maintenanceHealthOf,
  scheduledMaintenanceIntervalSeconds,
  schedulerCadenceForProfile,
  type MaintenanceRunRecord,
} from "./health";

export type HealthHttpDependencies = {
  now: () => Date;
  /**
   * The operating profile in force. Required, not defaulted: the cadence check
   * is what stops `standard` from silently running on the pilot's hourly tick.
   */
  operatingProfileId: () => string;
  readMaintenance: () => Promise<{
    runs: readonly MaintenanceRunRecord[];
    candidateRuns: readonly MaintenanceRunRecord[];
    lastScheduledSuccessAt: string | null;
    database: { database: string; branchId: string | null };
  }>;
};

export type SchedulerFreshness = {
  state: "fresh" | "stale" | "never-observed";
  lastRunAt: string | null;
  lagSeconds: number | null;
  toleranceSeconds: number;
  /** True when the newest run was an unverified HTTP candidate. */
  unverified: boolean;
  /** True when the newest run recorded a failed outcome. */
  failing: boolean;
};

/**
 * Is the schedule firing right now?
 *
 * Deliberately different from `maintenanceHealthOf`: that rule asks whether a
 * *platform-verified* run is recent, so it reports `stale` while the cron is
 * demonstrably firing as unverified HTTP candidates. For an uptime alarm that
 * would be a false negative — a dead cron is the emergency, verification is a
 * separate fact. `maintenance` stays in the response so the gap is visible.
 */
export function schedulerCandidateFreshness(input: {
  runs: readonly MaintenanceRunRecord[];
  nowIso: string;
  toleranceSeconds: number;
}): SchedulerFreshness {
  const scheduled = input.runs.filter((run) => run.triggerSource === "scheduled");
  const latest = scheduled.reduce<MaintenanceRunRecord | null>(
    (newest, run) =>
      !newest || Date.parse(run.finishedAt) > Date.parse(newest.finishedAt) ? run : newest,
    null,
  );
  if (!latest) {
    return {
      state: "never-observed",
      lastRunAt: null,
      lagSeconds: null,
      toleranceSeconds: input.toleranceSeconds,
      unverified: false,
      failing: false,
    };
  }
  const lagSeconds = Math.round((Date.parse(input.nowIso) - Date.parse(latest.finishedAt)) / 1000);
  return {
    state: lagSeconds > input.toleranceSeconds ? "stale" : "fresh",
    lastRunAt: latest.finishedAt,
    lagSeconds,
    toleranceSeconds: input.toleranceSeconds,
    unverified: latest.platformTriggerVerified !== true,
    failing: latest.outcome === "failed",
  };
}

/**
 * Which database this runtime reads, without naming it.
 *
 * The endpoint is public, so the database name and Neon branch id do not belong
 * in it, but an operator still has to prove that a deployment points at the
 * intended branch. They know that branch and can compute the same value:
 * `printf '%s' '<database>:<branch id>' | sha256sum | cut -c1-16`.
 */
export function databaseFingerprint(identity: {
  database: string;
  branchId: string | null;
}): string {
  return createHash("sha256")
    .update(`${identity.database}:${identity.branchId ?? ""}`)
    .digest("hex")
    .slice(0, 16);
}

/** How long one database read answers every anonymous caller of this instance. */
export const HEALTH_READ_TTL_MS = 15_000;
/** Shorter, so a recovery shows quickly; still long enough to spare a failing database. */
export const HEALTH_FAILURE_TTL_MS = 5_000;

/**
 * Lets concurrent and repeated callers share one read.
 *
 * `/api/health` needs no sign-in and each answer costs several queries, so a
 * monitor on a short interval, or anyone with a loop, could keep Neon compute
 * awake and spend its quota. Only the rows are shared: the handler still judges
 * them against the current time. A failure is shared as the same failure.
 *
 * A caller joins a running read for no longer than the success window, so one
 * read that never returns cannot hold every later request.
 */
export function createSharedRead<T>(
  read: () => Promise<T>,
  options: { clock?: () => number } = {},
): () => Promise<T> {
  const clock = options.clock ?? Date.now;
  let current: { promise: Promise<T>; expiresAt: number } | null = null;
  return () => {
    if (current && clock() < current.expiresAt) return current.promise;
    const entry = { promise: read(), expiresAt: clock() + HEALTH_READ_TTL_MS };
    current = entry;
    entry.promise.then(
      () => (entry.expiresAt = clock() + HEALTH_READ_TTL_MS),
      () => (entry.expiresAt = clock() + HEALTH_FAILURE_TTL_MS),
    );
    return entry.promise;
  };
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

/**
 * Public, secret-free runtime health for uptime/cron alerting.
 *
 * It answers two questions that were previously only available to a signed-in
 * staff member reading `/operations`:
 *
 * - is the app up at all (`200` vs `503`), and
 * - is the scheduled maintenance tick still running (`maintenance.state`).
 *
 * A scheduler that never ran, went stale or failed returns `503` so a scheduled
 * smoke job alerts instead of the failure being discovered on a monthly screen
 * review. `degraded` stays `200`: some pass failed but the schedule is alive.
 * A declared schedule slower than the operating profile allows (`cadence`)
 * also returns `503`, so `standard` cannot run on the paused pilot's hourly tick.
 */
export type HealthFailureReason =
  | "database-quota-exceeded"
  | "database-connection-refused"
  | "database-unavailable";

/**
 * Maps a database failure to a reason a human can act on, using only SQLSTATE.
 *
 * 53000 is `insufficient_resources`, which is what Neon returns when a plan's
 * compute or storage allowance is spent, and what this incident returned instead
 * of a readable message. 53300 is `too_many_connections`. Anything in class 08
 * is a connection exception. Everything else stays generic, because guessing a
 * cause from an unknown error is worse than admitting we do not know.
 */
export function healthFailureReason(error: unknown): HealthFailureReason {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    if (code === "53000") return "database-quota-exceeded";
    if (code === "53300") return "database-connection-refused";
    if (code.startsWith("08")) return "database-connection-refused";
  }
  return "database-unavailable";
}

export function createHealthHttpHandler(dependencies: HealthHttpDependencies) {
  return async (request: Request): Promise<Response> => {
    if (request.method !== "GET") {
      return json(405, { ok: false, error: "method-not-allowed" });
    }

    try {
      const [maintenance, now] = await Promise.all([
        dependencies.readMaintenance(),
        Promise.resolve(dependencies.now()),
      ]);
      const health = maintenanceHealthOf({
        runs: maintenance.runs,
        now: now.toISOString(),
        toleranceSeconds: defaultToleranceSeconds(),
        lastScheduledSuccessAt: maintenance.lastScheduledSuccessAt,
      });
      const scheduler = schedulerCandidateFreshness({
        runs: maintenance.candidateRuns,
        nowIso: now.toISOString(),
        toleranceSeconds: defaultToleranceSeconds(),
      });
      const cadence = schedulerCadenceForProfile({
        profileId: dependencies.operatingProfileId(),
        intervalSeconds: scheduledMaintenanceIntervalSeconds(),
      });
      // A schedule too slow for the profile is unhealthy even while it fires:
      // live reminders, dispatch and SLA escalation would all run an hour late.
      const ok = scheduler.state === "fresh" && !scheduler.failing && cadence.state === "ok";

      return json(ok ? 200 : 503, {
        ok,
        checkedAt: now.toISOString(),
        database: { fingerprint: databaseFingerprint(maintenance.database) },
        scheduler: {
          running: scheduler.state === "fresh",
          failing: scheduler.failing,
          lastRunAt: scheduler.lastRunAt,
          lagSeconds: scheduler.lagSeconds,
          toleranceSeconds: scheduler.toleranceSeconds,
          evidence: scheduler.unverified ? "http-candidate" : "platform-verified",
        },
        cadence,
        // Kept for parity with `/operations`: this is the strict
        // platform-verified view, which may still say stale while the schedule
        // is alive.
        maintenance: health,
      });
    } catch (error) {
      // No database, no repository, a timeout: the endpoint is unhealthy, and it
      // must not print the error, which can carry connection details.
      //
      // It used to answer with one opaque string, so a quota refusal, a dropped
      // connection and a bad credential all looked identical to whoever was
      // paged. The SQLSTATE is the one part of a driver error that is both
      // stable and free of hostnames or credentials, so it is the only thing
      // reported, and only as a fixed set of reasons.
      return json(503, {
        ok: false,
        error: "health-unavailable",
        reason: healthFailureReason(error),
      });
    }
  };
}
