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
        database: maintenance.database,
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
