import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { MaintenanceHealth } from "@/features/operations/health";
import type { QueueDepths } from "@/features/operations/repository";
import type { SchemaHealth } from "@/features/operations/schema-health";
import { assessTrustOperations, type TrustAssessment } from "./controls";
import { createTrustAlertHttpHandler } from "./probe-http";

const NOW = "2026-12-15T12:00:00.000Z";
const secret = "unit-only-trust-probe-bearer-0123456789";
const schema: SchemaHealth = {
  state: "current",
  missing: [],
  ahead: [],
  appliedCount: 56,
  expectedCount: 56,
  summary: "結構一致",
};
const maintenance: MaintenanceHealth = {
  state: "healthy",
  lastRunAt: NOW,
  lastSuccessAt: NOW,
  lagSeconds: 0,
  toleranceSeconds: 600,
  failedPasses: [],
  summary: "排程按時執行",
};
const emptyDepth = {
  pending: 0,
  processing: 0,
  retrying: 0,
  failed: 0,
  dueNow: 0,
  oldestPendingAt: null,
};
const queues: QueueDepths = {
  documentScans: emptyDepth,
  documentAnalysis: emptyDepth,
  notifications: emptyDepth,
  handoffsAwaitingTransmission: 0,
};
function assessment(overrides: Partial<Parameters<typeof assessTrustOperations>[0]> = {}) {
  return assessTrustOperations({
    now: NOW,
    schema,
    maintenance,
    queues,
    schedulerLeases: { startedUnknown: 0, claimedExpired: 0, lastStartedAt: null },
    recovery: {
      capture: { at: NOW, passed: true, maxAgeHours: 24 },
      restore: { at: NOW, passed: true, maxAgeHours: 72 },
      storage: { at: NOW, passed: true, maxAgeHours: 72 },
    },
    ...overrides,
  });
}
function handler(read: () => Promise<TrustAssessment>, configured: string | null = secret) {
  return createTrustAlertHttpHandler({
    now: () => new Date(NOW),
    secret: configured,
    read,
  });
}
function request(token: string | null = secret, method = "GET") {
  return new Request("https://app.test/api/trust/alerts", {
    method,
    headers: token === null ? {} : { authorization: `Bearer ${token}` },
  });
}

describe("/api/trust/alerts", () => {
  it("reports failed recovery without leaking receipt details", async () => {
    const response = await handler(async () =>
      assessment({
        recovery: {
          capture: null,
          restore: null,
          storage: { at: NOW, passed: false, maxAgeHours: 24 },
        },
      }),
    )(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      counts: { critical: 1, unknownControls: 2 },
      alerts: [{ control: "storage", severity: "critical" }],
    });
  });
  it.each([null, ""])("stays unconfigured without a usable secret (%s)", async (configured) => {
    const read = vi.fn(async () => assessment());
    const response = await handler(read, configured)(request());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ok: false, error: "trust_probe_unconfigured" });
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses missing, malformed and wrong bearer values without reading data", async () => {
    const read = vi.fn(async () => assessment());
    for (const token of [null, "", "wrong", `${secret}x`]) {
      const response = await handler(read)(request(token));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ ok: false, error: "unauthorized" });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
    for (const value of [undefined, null, "", "short", "x".repeat(31)]) {
      const response = await createTrustAlertHttpHandler({
        now: () => new Date(NOW),
        secret: value,
        read: async () => assessment(),
      })(request());
      expect(response.status).toBe(503);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("only answers GET and returns no token in errors", async () => {
    const read = vi.fn(async () => assessment());
    for (const method of ["POST", "PUT", "DELETE"]) {
      const response = await handler(read)(request(secret, method));
      expect(response.status).toBe(405);
      const text = await response.text();
      expect(text).not.toContain(secret);
    }
    expect(read).not.toHaveBeenCalled();
  });

  it("returns ok true only for a healthy assessment with no alerts", async () => {
    const response = await handler(async () => assessment())(request());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      level: "healthy",
      checkedAt: NOW,
      counts: { critical: 0, warning: 0, unknownControls: 0 },
      alerts: [],
    });
  });

  it("returns 200 with ok false for warnings and unknown controls", async () => {
    const value = assessment({
      maintenance: { ...maintenance, state: "degraded", summary: "internal queue detail" },
      schedulerLeases: null,
    });
    const response = await handler(async () => value)(request());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: false,
      level: "warning",
      counts: { critical: 0, warning: 1, unknownControls: 1 },
    });
    expect(body.alerts).toHaveLength(1);
    expect(body.alerts[0]).toMatchObject({
      control: "scheduler",
      severity: "warning",
      owner: "系統運作／發佈負責人",
    });
    expect(JSON.stringify(body)).not.toContain("internal queue detail");
  });

  it("returns 503 for critical alerts so a standard uptime monitor can page", async () => {
    const value = assessment({
      schema: { ...schema, state: "diverged", summary: "must-not-leak-raw-summary" },
      queues: {
        ...queues,
        documentScans: { ...emptyDepth, failed: 2 },
      },
    });
    const response = await handler(async () => value)(request());
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({
      ok: false,
      level: "critical",
      counts: { critical: 2, warning: 0, unknownControls: 0 },
    });
    expect(body.alerts.map((item: { control: string }) => item.control)).toEqual([
      "schema",
      "document-scans",
    ]);
    expect(JSON.stringify(body)).not.toContain("must-not-leak-raw-summary");
  });

  it("fails closed without leaking a read error or the configured token", async () => {
    const response = await handler(async () => {
      throw new Error("postgres://user:fictional@host/db and " + secret);
    })(request());
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ ok: false, error: "trust-unavailable" });
    expect(text).not.toContain("postgres://");
    expect(text).not.toContain(secret);
  });
});

describe("trust alert route wiring", () => {
  it("is served from the worker entry before session authentication", () => {
    const server = readFileSync(new URL("../../server.ts", import.meta.url), "utf8");
    const route = server.indexOf('"/api/trust/alerts"');
    const authProxy = server.indexOf("const isAuthProxyRequest");
    expect(route).toBeGreaterThan(-1);
    expect(authProxy).toBeGreaterThan(route);
    expect(server).toContain("createTrustAlertHttpHandler");
    expect(server).toContain("getTrustAlertProbeSecret");
  });
});
