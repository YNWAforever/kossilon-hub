import { describe, expect, it } from "vitest";
import {
  scheduledMaintenanceIntervalSeconds,
  type MaintenanceHealth,
} from "@/features/operations/health";
import type { JobQueueDepth, QueueDepths } from "@/features/operations/repository";
import type { SchemaHealth } from "@/features/operations/schema-health";
import {
  assessTrustOperations,
  TRUST_BACKLOG_AGE_WARNING_SECONDS,
  TRUST_DUE_AGE_WARNING_SECONDS,
  trustDueAgeWarningSeconds,
  type TrustInput,
} from "./controls";

const NOW = "2026-12-15T12:00:00.000Z";

function depth(overrides: Partial<JobQueueDepth> = {}): JobQueueDepth {
  return {
    pending: 0,
    processing: 0,
    retrying: 0,
    failed: 0,
    dueNow: 0,
    oldestPendingAt: null,
    ...overrides,
  };
}

function queues(overrides: Partial<QueueDepths> = {}): QueueDepths {
  return {
    documentScans: depth(),
    documentAnalysis: depth(),
    notifications: depth(),
    handoffsAwaitingTransmission: 0,
    ...overrides,
  };
}

const currentSchema: SchemaHealth = {
  state: "current",
  missing: [],
  ahead: [],
  appliedCount: 56,
  expectedCount: 56,
  summary: "結構一致",
};
const healthyScheduler: MaintenanceHealth = {
  state: "healthy",
  lastRunAt: "2026-12-15T11:58:00.000Z",
  lastSuccessAt: "2026-12-15T11:58:00.000Z",
  lagSeconds: 120,
  toleranceSeconds: 600,
  failedPasses: [],
  summary: "排程按時執行",
};
const healthyLeases = {
  startedUnknown: 0,
  claimedExpired: 0,
  lastStartedAt: "2026-12-15T11:58:00Z",
};

function input(overrides: Partial<TrustInput> = {}): TrustInput {
  return {
    now: NOW,
    schema: currentSchema,
    maintenance: healthyScheduler,
    queues: queues(),
    schedulerLeases: healthyLeases,
    recovery: {
      capture: { at: NOW, passed: true, maxAgeHours: 12 },
      restore: { at: NOW, passed: true, maxAgeHours: 72 },
      storage: { at: NOW, passed: true, maxAgeHours: 72 },
    },
    ...overrides,
  };
}
const ages = (seconds: number) => new Date(Date.parse(NOW) - seconds * 1000).toISOString();
const byId = (result: ReturnType<typeof assessTrustOperations>, id: string) =>
  result.controls.find((control) => control.id === id)!;

describe("trust operational controls", () => {
  it("reports healthy only when the observed controls are fresh and clear", () => {
    const result = assessTrustOperations(input());
    expect(result.level).toBe("healthy");
    expect(result.alerts).toEqual([]);
    expect(result.controls).toHaveLength(9);
    expect(result.controls.every((control) => control.level === "healthy")).toBe(true);
    expect(result.summary).toContain("正常");
    expect(result.controls.every((control) => control.checkedAt === NOW)).toBe(true);
  });

  it("keeps missing or failed evidence unknown and never treats it as healthy zero", () => {
    const result = assessTrustOperations(
      input({
        schema: {
          state: "unavailable",
          missing: [],
          ahead: [],
          appliedCount: null,
          expectedCount: 56,
          summary: "讀取失敗",
        },
        maintenance: null,
        queues: null,
        schedulerLeases: null,
        recovery: null,
      }),
    );
    expect(result.level).toBe("warning");
    expect(result.alerts).toEqual([]);
    expect(result.controls.every((control) => control.level === "unknown")).toBe(true);
    expect(result.summary).toContain("缺少證據");
    expect(result.summary).toContain("未知");
    expect(result.controls.every((control) => control.nextAction !== null)).toBe(true);
  });

  it("keeps recovery scope, time and failures independent of a fresh backup", () => {
    const result = assessTrustOperations(
      input({
        recovery: {
          capture: { at: ages(60), passed: true, maxAgeHours: 12 },
          restore: { at: ages(72 * 3600), passed: true, maxAgeHours: 72 },
          storage: { at: ages(30), passed: false, maxAgeHours: 72 },
        },
      }),
    );
    expect(byId(result, "backup")).toMatchObject({ level: "healthy", observedAt: ages(60) });
    expect(byId(result, "restore").level).toBe("critical");
    expect(byId(result, "storage").level).toBe("critical");
    expect(result.alerts.map((x) => x.control)).toEqual(["restore", "storage"]);
    const missing = assessTrustOperations(
      input({
        recovery: {
          capture: { at: ages(-30), passed: true, maxAgeHours: 12 },
          restore: null,
          storage: null,
        },
      }),
    );
    expect(missing.level).toBe("warning");
    for (const id of ["backup", "restore", "storage"])
      expect(byId(missing, id).level).toBe("unknown");
  });

  it("escalates schema drift and a missing ledger differently from an unknown read", () => {
    for (const state of ["behind", "ahead", "diverged"] as const) {
      const result = assessTrustOperations(
        input({
          schema: {
            ...currentSchema,
            state,
            summary: "drift",
          },
        }),
      );
      expect(result.level).toBe("critical");
      expect(byId(result, "schema").level).toBe("critical");
      expect(result.alerts[0]).toMatchObject({ control: "schema", severity: "critical" });
      expect(byId(result, "schema").nextAction).toContain("停止");
    }
    const noLedger = assessTrustOperations(
      input({ schema: { ...currentSchema, state: "no-ledger" } }),
    );
    expect(byId(noLedger, "schema").level).toBe("unknown");
    expect(noLedger.level).toBe("warning");
  });

  it.each([
    ["degraded", "warning"],
    ["failing", "critical"],
    ["stale", "critical"],
    ["never-observed", "unknown"],
  ] as const)("maps the scheduler state %s to %s", (state, expected) => {
    const result = assessTrustOperations(
      input({ maintenance: { ...healthyScheduler, state, summary: `scheduler-${state}` } }),
    );
    expect(byId(result, "scheduler").level).toBe(expected);
    expect(byId(result, "scheduler").summary).toContain(`scheduler-${state}`);
    expect(result.alerts.some((alert) => alert.control === "scheduler")).toBe(
      expected === "warning" || expected === "critical",
    );
  });

  it("puts unknown maintenance work ahead of an expired lease and treats an expired lease as a warning", () => {
    const unknown = assessTrustOperations(
      input({ schedulerLeases: { ...healthyLeases, startedUnknown: 1, claimedExpired: 2 } }),
    );
    expect(byId(unknown, "maintenance-leases").level).toBe("critical");
    expect(byId(unknown, "maintenance-leases").summary).toContain("1");
    expect(byId(unknown, "maintenance-leases").nextAction).toContain("不可自動重跑");
    const expired = assessTrustOperations(
      input({ schedulerLeases: { ...healthyLeases, claimedExpired: 2 } }),
    );
    expect(byId(expired, "maintenance-leases").level).toBe("warning");
    expect(byId(expired, "maintenance-leases").summary).toContain("2");
  });

  it("declares the age thresholds explicitly and warns only after them", () => {
    // One declared maintenance interval plus a fifteen-minute margin: on the
    // hourly pilot cadence work legitimately waits up to an hour for the next
    // tick, so a 15-minute threshold fired routinely and trained operators to
    // ignore it.
    expect(TRUST_DUE_AGE_WARNING_SECONDS).toBe(scheduledMaintenanceIntervalSeconds() + 15 * 60);
    expect(trustDueAgeWarningSeconds(5 * 60)).toBe(20 * 60);
    expect(trustDueAgeWarningSeconds(60 * 60)).toBe(75 * 60);
    expect(TRUST_DUE_AGE_WARNING_SECONDS).toBeLessThan(TRUST_BACKLOG_AGE_WARNING_SECONDS);
    expect(TRUST_BACKLOG_AGE_WARNING_SECONDS).toBe(2 * 60 * 60);
    const scan = (oldestPendingAt: string, dueNow: number, pending = 1) =>
      assessTrustOperations(
        input({ queues: queues({ documentScans: depth({ oldestPendingAt, dueNow, pending }) }) }),
      );
    expect(byId(scan(ages(TRUST_DUE_AGE_WARNING_SECONDS), 1), "document-scans").level).toBe(
      "healthy",
    );
    const due = scan(ages(TRUST_DUE_AGE_WARNING_SECONDS + 1), 1);
    expect(byId(due, "document-scans").level).toBe("warning");
    expect(due.alerts[0]).toMatchObject({ control: "document-scans", severity: "warning" });
    expect(due.alerts[0].summary).toContain("分鐘");
    const backlog = scan(ages(TRUST_BACKLOG_AGE_WARNING_SECONDS + 1), 0);
    expect(byId(backlog, "document-scans").level).toBe("warning");
    expect(backlog.alerts[0].summary).toContain("最舊");
  });

  it("does not silently pass a due queue whose oldest timestamp cannot be read", () => {
    const result = assessTrustOperations(
      input({
        queues: queues({
          notifications: depth({ pending: 1, dueNow: 1, oldestPendingAt: "not-a-timestamp" }),
        }),
      }),
    );
    expect(byId(result, "notifications").level).toBe("warning");
    expect(result.alerts[0].summary).toContain("無法判斷");
  });

  it("treats exhausted failures as critical, in-flight retries as a warning and success with retries as healthy", () => {
    const failed = assessTrustOperations(
      input({ queues: queues({ documentScans: depth({ failed: 2, retrying: 3 }) }) }),
    );
    expect(byId(failed, "document-scans").level).toBe("critical");
    expect(failed.alerts.find((alert) => alert.control === "document-scans")).toMatchObject({
      severity: "critical",
      title: "文件掃描有 2 項已放棄工作",
    });
    const retrying = assessTrustOperations(
      input({ queues: queues({ documentAnalysis: depth({ retrying: 3 }) }) }),
    );
    expect(byId(retrying, "document-analysis").level).toBe("warning");
    expect(retrying.alerts[0]).toMatchObject({ control: "document-analysis", severity: "warning" });
    expect(retrying.alerts[0].summary).toContain("重試");
    const clear = assessTrustOperations(
      input({ queues: queues({ notifications: depth({ processing: 1 }) }) }),
    );
    expect(byId(clear, "notifications").level).toBe("healthy");
    expect(clear.alerts).toEqual([]);
  });

  it("orders critical alerts ahead of warnings without losing their controls", () => {
    const result = assessTrustOperations(
      input({
        schema: { ...currentSchema, state: "diverged" },
        queues: queues({
          documentScans: depth({ retrying: 1 }),
          notifications: depth({ failed: 1 }),
        }),
      }),
    );
    expect(result.level).toBe("critical");
    expect(result.alerts.map((alert) => [alert.severity, alert.control])).toEqual([
      ["critical", "schema"],
      ["critical", "notifications"],
      ["warning", "document-scans"],
    ]);
    expect(result.summary).toContain("即時");
    expect(result.summary).toContain("警告");
  });
});
