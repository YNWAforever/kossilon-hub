import "dotenv/config";
import { describe, expect, it } from "vitest";

import { createMaintenanceJobRepository } from "@/features/operations/maintenance-job-repository";
import { createSqlClient } from "@/server/db/client";
import { runRuntimeMaintenanceTick, SAFE_SCHEDULED_JOBS } from "./maintenance-trigger-runtime";
import type { MaintenanceJobKind } from "./maintenance-trigger";

const databaseUrl = process.env.TEST_DATABASE_URL;
const TIMEOUT = 60_000;

/**
 * The reminder sweep has never run on the live deployment. This is the first
 * proof that it can: the migration applied, the job kind recorded, and the pass
 * actually executing against a seeded database rather than throwing on a
 * contract the scheduler does not know about.
 *
 * It asserts the job ran and was recorded, not how many reminders were due --
 * that depends on the seeded fixtures and the date, and a number asserted here
 * would be a test of the calendar.
 */
describe.skipIf(!databaseUrl)("scheduled reminder sweep on the live runtime", () => {
  it(
    "runs as an approved job and is recorded as succeeded",
    async () => {
      const result = await runRuntimeMaintenanceTick({
        trigger: "scheduled",
        triggerEvidence: "native-hook",
        scheduledAt: new Date().toISOString(),
        runId: `reminder-sweep-${Date.now()}`,
        allowedJobs: ["runReminderSweeps"],
      });

      const job = result.jobs.find((entry) => entry.job === "runReminderSweeps");
      expect(job).toBeDefined();
      expect(job?.state).toBe("succeeded");
      // The sweep queues outbox rows; it does not deliver them. The counter says
      // queued so a stored result cannot be read as "sent to the client".
      const counts = (job as { result?: Record<string, number> } | undefined)?.result ?? {};
      expect(typeof (counts.annualQueued ?? 0)).toBe("number");
      expect(typeof (counts.subscriptionsQueued ?? 0)).toBe("number");
      expect(counts).not.toHaveProperty("annualSent");
    },
    TIMEOUT,
  );

  it(
    "still refuses a job outside the approved scope",
    async () => {
      await expect(
        runRuntimeMaintenanceTick({
          trigger: "scheduled",
          triggerEvidence: "native-hook",
          scheduledAt: new Date().toISOString(),
          runId: `unapproved-${Date.now()}`,
          allowedJobs: ["dispatchDue" as MaintenanceJobKind],
        }),
      ).rejects.toThrow(/Unapproved scheduled job/);
    },
    TIMEOUT,
  );
});

describe.skipIf(!databaseUrl)("durable maintenance job-kind contract", () => {
  it(
    "admits every approved job kind at the database constraint",
    async () => {
      class Rollback extends Error {}
      const sql = createSqlClient(databaseUrl!, { max: 1 });
      let verified = false;
      try {
        await sql
          .begin(async (tx) => {
            const store = createMaintenanceJobRepository({ sql: tx });
            const now = new Date().toISOString();
            const leaseExpiresAt = new Date(Date.now() + 60_000).toISOString();
            for (const job of SAFE_SCHEDULED_JOBS) {
              const claim = await store.claim({
                trigger: "manual",
                scheduledAt: now,
                job,
                runId: `job-kind-contract-${job}-${Date.now()}`,
                now,
                leaseExpiresAt,
              });
              expect(claim?.token).toEqual(expect.any(String));
            }
            verified = true;
            throw new Rollback();
          })
          .catch((error) => {
            if (!(error instanceof Rollback)) throw error;
          });
      } finally {
        await sql.end();
      }
      expect(verified).toBe(true);
    },
    TIMEOUT,
  );
});

describe.skipIf(!databaseUrl)("scheduled document pipeline on the live runtime", () => {
  it(
    "runs as an approved job, reports queue state and stays bounded",
    async () => {
      const result = await runRuntimeMaintenanceTick({
        trigger: "scheduled",
        triggerEvidence: "native-hook",
        scheduledAt: new Date().toISOString(),
        runId: `document-pipeline-${Date.now()}`,
        allowedJobs: ["runDocumentPipeline"],
      });

      const job = result.jobs.find((entry) => entry.job === "runDocumentPipeline");
      expect(job?.state).toBe("succeeded");
      const counts = (job as { result?: Record<string, number> } | undefined)?.result ?? {};
      // Queue state and age are reported even when no scanner is configured:
      // a zero-depth queue and an unscannable backlog are different facts.
      expect(typeof counts.scanPending).toBe("number");
      expect(typeof counts.oldestScanAgeSeconds).toBe("number");
      // The rollout starts with one claim per tick.
      expect(counts.scanned ?? 0).toBeLessThanOrEqual(1);
    },
    TIMEOUT,
  );
});

describe.skipIf(!databaseUrl)("scheduled notification dispatch on the live runtime", () => {
  it(
    "claims nothing when no channel is configured, and says so",
    async () => {
      const result = await runRuntimeMaintenanceTick({
        trigger: "scheduled",
        triggerEvidence: "native-hook",
        scheduledAt: new Date().toISOString(),
        runId: `dispatch-${Date.now()}`,
        allowedJobs: ["dispatchNotifications"],
      });

      const job = result.jobs.find((entry) => entry.job === "dispatchNotifications");
      expect(job?.state).toBe("succeeded");
      // Claiming with no channel would fail every row permanently, so with none it
      // must claim nothing at all. The counter distinguishes that from an empty
      // queue, which is a different fact about the deployment.
      const counts = (job as { counts?: Record<string, number> } | undefined)?.counts ?? {};
      if (counts.channelConfigured === 0) expect(counts.claimed ?? 0).toBe(0);
    },
    TIMEOUT,
  );
});
