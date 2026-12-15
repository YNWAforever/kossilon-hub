import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MaintenanceJobStore,
  MaintenanceTickInput,
  PersistedJobState,
} from "./maintenance-trigger";
import type { MaintenanceRunDraft } from "@/features/operations/repository";
import { EXPECTED_MIGRATIONS } from "@/features/operations/schema-health";

const fixture = vi.hoisted(() => ({
  effects: [] as string[],
  drafts: [] as MaintenanceRunDraft[],
  store: undefined as unknown as MaintenanceJobStore,
}));

vi.mock("@/server/db/client", () => ({
  getSqlClient: () => {
    throw new Error("Real database forbidden in operating-profile unit test");
  },
  createSqlClient: () => {
    throw new Error("Real database forbidden in operating-profile unit test");
  },
}));
vi.mock("@/features/operations/maintenance-job-repository", () => ({
  createMaintenanceJobRepository: () => fixture.store,
}));
vi.mock("@/features/operations/repository", () => ({
  createMaintenanceRunRepository: () => ({
    async schemaCatalog() {
      return {
        ledger: { present: true, applied: [...EXPECTED_MIGRATIONS] },
        facts: [
          {
            key: "notification_outbox.dispatch_started_attempt",
            present: true,
            expected: "integer",
            observed: "integer",
          },
          {
            key: "notification_outbox_dispatch_marker_idx",
            present: true,
            expected: "index",
            observed: "index",
          },
        ],
        applicationPresent: true,
      };
    },
    async recordRun(draft: MaintenanceRunDraft) {
      fixture.drafts.push(draft);
      return { id: "receipt" };
    },
    async close() {},
  }),
}));
vi.mock("@/features/annual-return/repository", () => ({
  createAnnualReturnRepository: () => ({
    async evaluateReminders() {
      fixture.effects.push("annualReminderSweep");
      return { sent: 2, skipped: 0 };
    },
    async close() {},
  }),
}));
vi.mock("@/features/service-subscriptions/repository", () => ({
  createServiceSubscriptionRepository: () => ({
    async evaluateReminders() {
      fixture.effects.push("subscriptionReminderSweep");
      return { sent: 2, skipped: 0 };
    },
    async close() {},
  }),
}));
vi.mock("@/features/notifications/runtime-dispatch", () => ({
  async dispatchDueNotificationsOnServer() {
    fixture.effects.push("notificationDispatch");
    return { claimed: 1, sent: 1 };
  },
}));

import { runRuntimeMaintenanceTick } from "./maintenance-trigger-runtime";

const slot = "2026-12-01T00:00:00.000Z";
function tick(runId: string) {
  const input: MaintenanceTickInput = {
    trigger: "scheduled",
    triggerEvidence: "native-hook",
    scheduledAt: slot,
    runId,
    allowedJobs: ["runReminderSweeps", "dispatchNotifications"],
  };
  return runRuntimeMaintenanceTick(input);
}

beforeEach(() => {
  fixture.effects = [];
  fixture.drafts = [];
  const states = new Map<string, PersistedJobState>();
  fixture.store = {
    async claim(data) {
      const key = `${data.scheduledAt}:${data.job}`;
      if (states.has(key)) return null;
      states.set(key, "claimed");
      return { token: key };
    },
    async stateOf(at, job) {
      return states.get(`${at}:${job}`) ?? null;
    },
    async begin(at, job) {
      states.set(`${at}:${job}`, "started");
      return true;
    },
    async finish(at, job, _token, outcome) {
      states.set(`${at}:${job}`, outcome);
      return true;
    },
    async close() {},
  };
  for (const name of [
    "RESEND_API_KEY",
    "EMAIL_FROM",
    "RESEND_FROM",
    "WOZTELL_API_BASE_URL",
    "WOZTELL_ACCESS_TOKEN",
    "WOZTELL_CHANNEL_ID",
    "WOZTELL_WEBHOOK_SECRET",
  ]) {
    vi.stubEnv(name, "");
  }
});
afterEach(() => vi.unstubAllEnvs());

describe("maintenance under the operating profile", () => {
  it("pauses automatic sweeps and dispatch setup for the email-first pilot", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
    const result = await tick("pilot-paused");
    expect(result.outcome).toBe("succeeded");
    const sweep = result.jobs.find((job) => job.job === "runReminderSweeps");
    expect(sweep?.state).toBe("succeeded");
    expect(sweep?.result).toEqual({ policyBlocked: 1 });
    const dispatch = result.jobs.find((job) => job.job === "dispatchNotifications");
    expect(dispatch?.state).toBe("succeeded");
    expect(dispatch?.result).toEqual({ channelConfigured: 0 });
    expect(fixture.effects).toEqual([]);
    expect(fixture.drafts).toHaveLength(1);
  });

  it("locks both jobs when the configured profile is invalid", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot;typo");
    const result = await tick("invalid-profile");
    expect(result.outcome).toBe("succeeded");
    for (const job of ["runReminderSweeps", "dispatchNotifications"] as const) {
      expect(result.jobs.find((candidate) => candidate.job === job)).toMatchObject({
        state: "succeeded",
        result: { policyBlocked: 1 },
      });
    }
    expect(fixture.effects).toEqual([]);
  });
});
