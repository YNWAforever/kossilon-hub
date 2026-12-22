import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import {
  createHealthHttpHandler,
  createSharedRead,
  databaseFingerprint,
  HEALTH_FAILURE_TTL_MS,
  HEALTH_READ_TTL_MS,
  schedulerCandidateFreshness,
} from "./health-http";
import type { MaintenanceRunRecord } from "./health";

const NOW = "2026-11-09T03:00:00.000Z";

function run(overrides: Partial<MaintenanceRunRecord> = {}): MaintenanceRunRecord {
  return {
    id: "run-1",
    scheduledFor: "2026-11-09T02:58:00.000Z",
    startedAt: "2026-11-09T02:58:01.000Z",
    finishedAt: "2026-11-09T02:58:04.000Z",
    durationMs: 3000,
    outcome: "succeeded",
    failedPasses: [],
    dispatch: null,
    triggerSource: "scheduled",
    ...overrides,
  };
}

function handler(
  options: {
    runs?: MaintenanceRunRecord[];
    candidateRuns?: MaintenanceRunRecord[];
    lastScheduledSuccessAt?: string | null;
    profileId?: string;
  } = {},
) {
  const runs = options.runs ?? [run({ platformTriggerVerified: true })];
  return createHealthHttpHandler({
    now: () => new Date(NOW),
    operatingProfileId: () => options.profileId ?? "email-first-pilot",
    readMaintenance: async () => ({
      runs,
      candidateRuns: options.candidateRuns ?? runs,
      lastScheduledSuccessAt: options.lastScheduledSuccessAt ?? null,
      database: { database: "neondb", branchId: "br-muddy-mountain-aov8bbku" },
    }),
  });
}

describe("/api/health", () => {
  it("returns 200 for a recent clean tick and reports a database fingerprint, not its name", async () => {
    const response = await handler()(new Request("https://app.test/api/health"));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.ok).toBe(true);
    expect(body.maintenance.state).toBe("healthy");
    expect(body.scheduler).toMatchObject({
      running: true,
      failing: false,
      evidence: "platform-verified",
    });
    // The runbook's own recipe, so an operator can still prove which branch this is.
    expect(body.database).toEqual({
      fingerprint: createHash("sha256")
        .update("neondb:br-muddy-mountain-aov8bbku")
        .digest("hex")
        .slice(0, 16),
    });
    expect(JSON.stringify(body)).not.toMatch(/neondb|br-muddy|branchId/);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("treats a live but unverified HTTP candidate schedule as running, and says so", async () => {
    // This is the production shape: strict platform-verified runs are months
    // old while authenticated cron candidates arrive every five minutes.
    const response = await handler({
      runs: [run({ finishedAt: "2026-09-30T01:55:21.103Z", platformTriggerVerified: true })],
      candidateRuns: [run({ platformTriggerVerified: false })],
    })(new Request("https://app.test/api/health"));

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.scheduler.running).toBe(true);
    expect(body.scheduler.evidence).toBe("http-candidate");
    expect(body.maintenance.state).toBe("stale");
  });

  it("returns 503 when standard (live reminders and dispatch) runs on the hourly pilot cadence", async () => {
    const response = await handler({ profileId: "standard" })(
      new Request("https://app.test/api/health"),
    );

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.ok).toBe(false);
    expect(body.scheduler.running).toBe(true);
    expect(body.cadence).toMatchObject({
      state: "too-slow-for-profile",
      profileId: "standard",
      intervalSeconds: 3600,
    });
  });

  it("keeps the paused pilot healthy on the hourly cadence", async () => {
    const response = await handler({ profileId: "email-first-pilot" })(
      new Request("https://app.test/api/health"),
    );

    expect(response.status).toBe(200);
    expect((await response.json()).cadence.state).toBe("ok");
  });

  it("returns 503 when the scheduler has never run", async () => {
    const response = await handler({ runs: [], candidateRuns: [] })(
      new Request("https://app.test/api/health"),
    );

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.scheduler.running).toBe(false);
    expect(body.maintenance.state).toBe("never-observed");
  });

  it("returns 503 when the newest candidate went stale", async () => {
    const stale = run({ finishedAt: "2026-11-09T00:40:00.000Z" });
    const response = await handler({ runs: [], candidateRuns: [stale] })(
      new Request("https://app.test/api/health"),
    );

    expect(response.status).toBe(503);
    expect((await response.json()).scheduler.running).toBe(false);
  });

  it("returns 503 when the newest candidate failed", async () => {
    const failed = run({ outcome: "failed" });
    const response = await handler({ runs: [failed], candidateRuns: [failed] })(
      new Request("https://app.test/api/health"),
    );

    expect(response.status).toBe(503);
    expect((await response.json()).scheduler).toMatchObject({ running: true, failing: true });
  });

  it("returns 503 without leaking the failure when the read throws", async () => {
    const response = await createHealthHttpHandler({
      now: () => new Date(NOW),
      operatingProfileId: () => "email-first-pilot",
      readMaintenance: async () => {
        throw new Error("postgres://user:secret@host/db is unreachable");
      },
    })(new Request("https://app.test/api/health"));

    expect(response.status).toBe(503);
    const text = JSON.stringify(await response.json());
    expect(text).not.toContain("postgres://");
    expect(text).not.toContain("secret");
  });

  it("names an exhausted quota instead of one opaque failure", async () => {
    const quotaError = Object.assign(new Error("quota"), { code: "53000" });
    const response = await createHealthHttpHandler({
      now: () => new Date(NOW),
      operatingProfileId: () => "email-first-pilot",
      readMaintenance: async () => {
        throw quotaError;
      },
    })(new Request("https://app.test/api/health"));

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      error: "health-unavailable",
      reason: "database-quota-exceeded",
    });
  });

  it("separates connection failures from quota and from unknown causes", async () => {
    const reasonFor = async (error: unknown) => {
      const response = await createHealthHttpHandler({
        now: () => new Date(NOW),
        operatingProfileId: () => "email-first-pilot",
        readMaintenance: async () => {
          throw error;
        },
      })(new Request("https://app.test/api/health"));
      return (await response.json()).reason;
    };

    expect(await reasonFor(Object.assign(new Error("x"), { code: "53300" }))).toBe(
      "database-connection-refused",
    );
    expect(await reasonFor(Object.assign(new Error("x"), { code: "08006" }))).toBe(
      "database-connection-refused",
    );
    expect(await reasonFor(new Error("mystery"))).toBe("database-unavailable");
  });

  it("only answers GET", async () => {
    const response = await handler()(
      new Request("https://app.test/api/health", { method: "POST" }),
    );

    expect(response.status).toBe(405);
  });
});

describe("databaseFingerprint", () => {
  it("separates branches and databases and copes with a missing branch", () => {
    const values = [
      databaseFingerprint({ database: "neondb", branchId: "br-a" }),
      databaseFingerprint({ database: "neondb", branchId: "br-b" }),
      databaseFingerprint({ database: "other", branchId: "br-a" }),
      databaseFingerprint({ database: "neondb", branchId: null }),
    ];
    expect(new Set(values).size).toBe(values.length);
    for (const value of values) expect(value).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe("createSharedRead", () => {
  function setup(read: () => Promise<string>) {
    let now = 1_000_000;
    const spy = vi.fn(read);
    return {
      spy,
      advance: (ms: number) => (now += ms),
      shared: createSharedRead(spy, { clock: () => now }),
    };
  }

  it("shares one read between concurrent and repeated callers, then reads again", async () => {
    let finish!: (value: string) => void;
    const { spy, shared, advance } = setup(() => new Promise((resolve) => (finish = resolve)));

    const both = Promise.all([shared(), shared()]);
    await Promise.resolve();
    finish("first");
    expect(await both).toEqual(["first", "first"]);
    expect(spy).toHaveBeenCalledTimes(1);

    advance(HEALTH_READ_TTL_MS - 1);
    expect(await shared()).toBe("first");
    expect(spy).toHaveBeenCalledTimes(1);

    advance(1);
    const third = shared();
    await Promise.resolve();
    finish("second");
    expect(await third).toBe("second");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("shares a failure too, for no longer than a success", async () => {
    let failing = true;
    const { spy, shared, advance } = setup(async () => {
      if (failing) throw Object.assign(new Error("quota"), { code: "53000" });
      return "recovered";
    });

    const outcomes = await Promise.allSettled([shared(), shared()]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(["rejected", "rejected"]);
    await expect(shared()).rejects.toMatchObject({ code: "53000" });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(HEALTH_FAILURE_TTL_MS).toBeLessThanOrEqual(HEALTH_READ_TTL_MS);

    failing = false;
    advance(HEALTH_FAILURE_TTL_MS);
    expect(await shared()).toBe("recovered");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("does not leave every later caller waiting on a read that never returns", async () => {
    let attempts = 0;
    const { spy, shared, advance } = setup(() =>
      ++attempts === 1 ? new Promise<string>(() => undefined) : Promise.resolve("fresh"),
    );
    void shared();
    advance(HEALTH_READ_TTL_MS);
    expect(await shared()).toBe("fresh");
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("still judges a shared read against the current time", async () => {
    // Only the database rows are shared. A schedule that goes stale while they
    // are held must still turn the endpoint to 503.
    let now = Date.parse(NOW);
    const read = vi.fn(async () => ({
      runs: [run({ platformTriggerVerified: true })],
      candidateRuns: [run({ finishedAt: new Date(now - 7_190_000).toISOString() })],
      lastScheduledSuccessAt: null,
      database: { database: "neondb", branchId: null },
    }));
    const handle = createHealthHttpHandler({
      now: () => new Date(now),
      operatingProfileId: () => "email-first-pilot",
      readMaintenance: createSharedRead(read, { clock: () => now }),
    });
    const get = () => handle(new Request("https://app.test/api/health"));

    const first = await get();
    now += HEALTH_READ_TTL_MS - 1;
    const second = await get();

    expect([first.status, second.status]).toEqual([200, 503]);
    expect((await second.json()).checkedAt).toBe(new Date(now).toISOString());
    expect(read).toHaveBeenCalledTimes(1);
  });
});

describe("schedulerCandidateFreshness", () => {
  it("uses the newest finished run, ignoring trigger and verification for liveness", () => {
    const freshness = schedulerCandidateFreshness({
      runs: [
        run({ id: "older", finishedAt: "2026-11-09T02:50:00.000Z" }),
        run({
          id: "newer",
          finishedAt: "2026-11-09T02:59:00.000Z",
          platformTriggerVerified: false,
        }),
      ],
      nowIso: NOW,
      toleranceSeconds: 600,
    });

    expect(freshness.state).toBe("fresh");
    expect(freshness.lastRunAt).toBe("2026-11-09T02:59:00.000Z");
    expect(freshness.unverified).toBe(true);
  });
});
