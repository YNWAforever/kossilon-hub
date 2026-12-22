import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  MaintenanceJobKind,
  MaintenanceJobStore,
  PersistedJobState,
} from "./maintenance-trigger";
import type { MaintenanceRunDraft } from "@/features/operations/repository";
import { EXPECTED_MIGRATIONS } from "@/features/operations/schema-health";

/**
 * Release 3 makes the document queue produce work on the scheduled maintenance runner.
 *
 * These are unit tests: the real database is forbidden, and every repository is
 * a fake. What they pin down is the contract the live deployment depends on:
 *
 * - the queue is reported before it is touched, so the oldest pending age is a
 *   baseline rather than a leftover of this tick's own claims;
 * - only scan leases are recovered; analysis is not settled by a pass that never
 *   claimed it;
 * - with no scanner configured the job reports the backlog and claims nothing,
 *   instead of failing every five minutes;
 * - the drain is bounded to one claim, and a throwing drain fails its own job
 *   rather than the whole tick.
 */

const fixture = vi.hoisted(() => ({
  effects: [] as string[],
  drafts: [] as MaintenanceRunDraft[],
  ledger: undefined as unknown as { present: boolean; applied: string[] },
  facts: [] as {
    key: string;
    present: boolean | null;
    expected: string;
    observed: string | null;
  }[],
  scanQueue: {
    pending: 3,
    processing: 1,
    failed: 2,
    oldestPendingCreatedAt: new Date(Date.parse("2026-11-30T23:58:00.000Z")).toISOString(),
  } as {
    pending: number;
    processing: number;
    failed: number;
    oldestPendingCreatedAt: string | null;
  },
  stranded: { failed: 1 },
  drainThrows: false,
  statements: {
    summaryAt: [] as string[],
    strandedAt: [] as string[],
    drainInput: undefined as { now: string; limit?: number } | undefined,
  },
}));

vi.mock("@/server/db/client", () => ({
  getSqlClient: () => {
    throw new Error("Real DB client forbidden in document pipeline unit test");
  },
  createSqlClient: () => {
    throw new Error("Real DB client forbidden in document pipeline unit test");
  },
}));

vi.mock("@/features/operations/maintenance-job-repository", () => ({
  createMaintenanceJobRepository: () => createFakeStore(),
}));

vi.mock("@/features/operations/repository", () => ({
  createMaintenanceRunRepository: () => ({
    async schemaCatalog() {
      return { ledger: fixture.ledger, facts: fixture.facts, applicationPresent: true };
    },
    async recordRun(draft: MaintenanceRunDraft) {
      fixture.drafts.push(structuredClone(draft));
      return { id: `receipt-${fixture.drafts.length}` };
    },
    async close() {},
  }),
}));

vi.mock("./provider-mode", () => ({
  currentProviderMode: () => "live",
}));

// Declared with vi.hoisted so the mock factory (which vitest hoists above the
// imports) can reach it. A missing scanner has to be a normal state: the live
// branch must report the queue rather than throw.
const scannerFixture = vi.hoisted(() => ({
  config: null as null | { endpoint: string; apiKey: string },
  storageThrows: false,
}));
vi.mock("./runtime-env", () => ({
  getDocumentScannerConfig: () => scannerFixture.config,
  getDocumentsBucketBinding: () => ({ kind: "fake-bucket" }),
}));

vi.mock("@/features/documents/repository", () => ({
  // No expireUploads here on purpose: the bounded scan milestone must not run
  // the irreversible expiration/delete pass, so a stray call fails the test.
  createDocumentRepository: () => ({
    async getUploadIntent() {
      return null;
    },
    async recordScanResult() {},
    async close() {},
  }),
}));

vi.mock("@/features/documents/scan-jobs", () => ({
  createDocumentScanJobRepository: () => ({
    async pendingSummary(now: string) {
      fixture.statements.summaryAt.push(now);
      return { ...fixture.scanQueue };
    },
    async failStranded(now: string) {
      fixture.statements.strandedAt.push(now);
      return { ...fixture.stranded };
    },
    async close() {},
  }),
}));

vi.mock("@/features/documents/scan-worker", () => ({
  async drainDocumentScanJobs(input: { now: string; limit?: number }, _dependencies: unknown) {
    fixture.statements.drainInput = input;
    if (fixture.drainThrows) throw new Error("provider outage must not leak");
    return {
      claimed: 1,
      clean: 1,
      rejected: 0,
      retried: 0,
      failed: 0,
      superseded: 0,
    };
  },
}));

vi.mock("@/features/documents/server-fns", () => ({
  createDocumentStorageForProviderMode: () => {
    if (scannerFixture.storageThrows)
      throw new Error("Live document storage requires an R2 bucket.");
    return {
      async delete() {},
      async head() {
        return null;
      },
    };
  },
  createDocumentScannerForProviderMode: () => ({
    verdictSource: "provider",
    async scan() {
      return { status: "clean", providerReference: "test" };
    },
  }),
}));

import { documentScanBatchLimit, runRuntimeMaintenanceTick } from "./maintenance-trigger-runtime";
import { scheduledMaintenanceIntervalSeconds } from "@/features/operations/health";

const slot = "2026-12-01T00:00:00.000Z";
const job: MaintenanceJobKind = "runDocumentPipeline";

function createFakeStore(): MaintenanceJobStore {
  const states = new Map<string, PersistedJobState>();
  return {
    async claim(data) {
      const key = `${data.scheduledAt}:${data.job}`;
      if (states.has(key)) return null;
      states.set(key, "claimed");
      return { token: key };
    },
    async stateOf(at, kind) {
      return states.get(`${at}:${kind}`) ?? null;
    },
    async begin(at, kind) {
      states.set(`${at}:${kind}`, "started");
      return true;
    },
    async finish(at, kind, _token, outcome) {
      states.set(`${at}:${kind}`, outcome);
      return true;
    },
    async close() {},
  };
}

function tick(runId: string) {
  return runRuntimeMaintenanceTick({
    trigger: "scheduled",
    triggerEvidence: "native-hook",
    scheduledAt: slot,
    runId,
    allowedJobs: [job],
  });
}

beforeEach(() => {
  fixture.drafts = [];
  fixture.effects = [];
  fixture.ledger = { present: true, applied: [...EXPECTED_MIGRATIONS] };
  // The preconditions the runtime checks before it writes anything: the schema
  // ledger, plus the two physical facts the quiet-failure detector relies on.
  fixture.facts = [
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
  ];
  fixture.scanQueue = {
    pending: 3,
    processing: 1,
    failed: 2,
    oldestPendingCreatedAt: new Date(Date.parse(slot) - 120_000).toISOString(),
  };
  fixture.stranded = { failed: 1 };
  fixture.drainThrows = false;
  fixture.statements = {
    summaryAt: [],
    strandedAt: [],
    drainInput: undefined,
  };
  scannerFixture.config = null;
  scannerFixture.storageThrows = false;
});
afterEach(() => vi.unstubAllEnvs());

describe("document pipeline job on the safe runtime", () => {
  it("reports queue state and age without claiming when no scanner is configured", async () => {
    const result = await tick("pipeline-report");

    expect(result.outcome).toBe("succeeded");
    const entry = result.jobs.find((candidate) => candidate.job === job);
    expect(entry?.state).toBe("succeeded");
    expect(entry?.result).toMatchObject({
      strandedFailed: 1,
      scannerConfigured: 0,
      storageConfigured: 1,
      scanned: 0,
      scanPending: 3,
      scanProcessing: 1,
      scanFailed: 2,
      oldestScanAgeSeconds: 120,
    });
    // No scanner: no claim and no provider construction. The backlog stays put
    // and visible instead of failing the job every five minutes.
    expect(fixture.statements.drainInput).toBeUndefined();
    expect(fixture.statements.summaryAt).toEqual([slot]);
    expect(fixture.statements.strandedAt).toEqual([slot]);
  });

  it("scales the scan batch with the declared interval so daily throughput stays at 288", () => {
    expect(documentScanBatchLimit(5 * 60)).toBe(1);
    expect(documentScanBatchLimit(60 * 60)).toBe(12);
    expect(documentScanBatchLimit(60)).toBe(1);
    expect(
      documentScanBatchLimit(scheduledMaintenanceIntervalSeconds()) *
        (86_400 / scheduledMaintenanceIntervalSeconds()),
    ).toBe(288);
  });

  it("drains one bounded claim per scheduled tick when a scanner is configured", async () => {
    scannerFixture.config = { endpoint: "https://scanner.invalid", apiKey: "unit-only" };

    const result = await tick("pipeline-send");

    const entry = result.jobs.find((candidate) => candidate.job === job);
    expect(entry?.state).toBe("succeeded");
    expect(fixture.statements.drainInput?.limit).toBe(
      documentScanBatchLimit(scheduledMaintenanceIntervalSeconds()),
    );
    expect(entry?.result).toMatchObject({
      strandedFailed: 1,
      storageConfigured: 1,
      scannerConfigured: 1,
      scanned: 1,
      clean: 1,
      rejected: 0,
    });
  });

  it("reports a missing storage binding instead of failing the job", async () => {
    scannerFixture.config = { endpoint: "https://scanner.invalid", apiKey: "unit-only" };
    scannerFixture.storageThrows = true;

    const result = await tick("pipeline-no-storage");

    const entry = result.jobs.find((candidate) => candidate.job === job);
    expect(entry?.state).toBe("succeeded");
    expect(entry?.result).toMatchObject({
      storageConfigured: 0,
      scannerConfigured: 1,
      scanned: 0,
      scanPending: 3,
      oldestScanAgeSeconds: 120,
    });
    // Queue evidence is still reported and nothing is claimed.
    expect(fixture.statements.drainInput).toBeUndefined();
  });

  it("fails its own job, not the tick, when the scan drain throws", async () => {
    scannerFixture.config = { endpoint: "https://scanner.invalid", apiKey: "unit-only" };
    fixture.drainThrows = true;

    const result = await tick("pipeline-provider-down");

    const entry = result.jobs.find((candidate) => candidate.job === job);
    expect(entry?.state).toBe("failed");
    // The job failure is recorded, but no provider error text is persisted.
    expect(result.outcome).toBe("partial");
    expect(JSON.stringify(fixture.drafts)).not.toContain("provider outage must not leak");
  });

  it("leaves scan jobs untouched when the email-first pilot forbids scanner release", async () => {
    scannerFixture.config = { endpoint: "https://scanner.invalid", apiKey: "unit-only" };
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");

    const result = await tick("pipeline-pilot-held");

    const entry = result.jobs.find((candidate) => candidate.job === job);
    expect(entry?.state).toBe("succeeded");
    expect(entry?.result).toEqual({ policyBlocked: 1 });
    expect(fixture.statements.drainInput).toBeUndefined();
    expect(fixture.statements.summaryAt).toEqual([]);
    expect(fixture.statements.strandedAt).toEqual([]);
  });
});
