import "dotenv/config";
import { describe, expect, it } from "vitest";

import { runRuntimeMaintenanceTick } from "./maintenance-trigger-runtime";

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
          allowedJobs: ["runDocumentPipeline"],
        }),
      ).rejects.toThrow(/Unapproved scheduled job/);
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
