import {
  createMaintenanceTrigger,
  type MaintenanceJobKind,
  type MaintenanceTickInput,
} from "./maintenance-trigger";
import { createMaintenanceJobRepository } from "@/features/operations/maintenance-job-repository";
import {
  createMaintenanceRunRepository,
  type MaintenanceRunRepository,
} from "@/features/operations/repository";
import { toHongKongBusinessDate } from "@/lib/hong-kong-time";
import { assertMaintenanceSchema, MaintenanceSchemaError } from "./maintenance-schema";
export const SAFE_SCHEDULED_JOBS: readonly MaintenanceJobKind[] = [
  "evaluateEscalations",
  "settleNotificationAttempts",
  "redactNotifications",
  "escalateStalledQuarantine",
  "runBulkAssignments",
  // Queues reminder rows; still sends nothing on its own, because delivery is
  // the separate dispatch job below. That separation is what makes the first
  // enablement after a long silence reviewable instead of a mass mailing.
  "runReminderSweeps",
  "dispatchNotifications",
];

async function runSafeJob(job: MaintenanceJobKind, now: string): Promise<Record<string, number>> {
  if (job === "runBulkAssignments") {
    const [{ createBulkOperationsRepository }, { runScheduledBulkAssignments }] = await Promise.all(
      [
        import("@/features/bulk-operations/repository"),
        import("@/features/bulk-operations/worker"),
      ],
    );
    return runScheduledBulkAssignments({ repository: createBulkOperationsRepository() });
  }
  if (job === "evaluateEscalations") {
    const { createWorkItemRepository } = await import("@/features/work-items/repository");
    const repository = createWorkItemRepository();
    try {
      return await repository.evaluateEscalations(now);
    } finally {
      await repository.close();
    }
  }
  if (job === "runReminderSweeps") {
    // Both sweeps read a business date, not an instant: 16:00Z onward is already
    // tomorrow in Hong Kong, and the reminder milestones are day counts.
    const businessDate = toHongKongBusinessDate(now);
    const [{ createAnnualReturnRepository }, { createServiceSubscriptionRepository }] =
      await Promise.all([
        import("@/features/annual-return/repository"),
        import("@/features/service-subscriptions/repository"),
      ]);
    const annual = createAnnualReturnRepository();
    const subscriptions = createServiceSubscriptionRepository();
    try {
      const annualResult = await annual.evaluateReminders(businessDate);
      const subscriptionResult = await subscriptions.evaluateReminders(businessDate);
      return {
        annualSent: annualResult.sent,
        annualSkipped: annualResult.skipped,
        subscriptionsSent: subscriptionResult.sent,
        subscriptionsSkipped: subscriptionResult.skipped,
      };
    } finally {
      await annual.close();
      await subscriptions.close();
    }
  }
  if (job === "dispatchNotifications") {
    // Gate on channels, not on the all-or-nothing readiness list. Readiness is
    // false whenever any binding is missing -- today that includes the WOZTELL
    // set, which is excluded from the pilot on purpose -- so gating on it would
    // make a configured email channel permanently undispatchable.
    const [capabilityModule, dispatchModule] = await Promise.all([
      import("./capabilities-http"),
      import("@/features/notifications/runtime-dispatch"),
    ]);
    const { capabilities } = capabilityModule.runtimeCapabilities(process.env);
    const channelConfigured = capabilities.some(
      (entry) => entry.configured && (entry.id === "email" || entry.id === "whatsapp"),
    );
    // Claiming with no channel would fail every row permanently, so nothing is
    // claimed. The counter says which of the two happened; a zero here is not
    // the same fact as an empty queue.
    if (!channelConfigured) return { channelConfigured: 0 };
    const summary = await dispatchModule.dispatchDueNotificationsOnServer({ now, limit: 50 });
    return {
      channelConfigured: 1,
      claimed: summary.claimed,
      sent: summary.sent,
      retried: summary.retried,
      permanentlyFailed: summary.permanentlyFailed,
      staleSuperseded: summary.staleSuperseded ?? 0,
    };
  }
  if (job === "settleNotificationAttempts" || job === "redactNotifications") {
    const { createNotificationOutboxRepository } = await import("@/features/notifications/outbox");
    const repository = createNotificationOutboxRepository();
    try {
      return job === "settleNotificationAttempts"
        ? await repository.failStranded(now)
        : await repository.redactExpired(now);
    } finally {
      await repository.close();
    }
  }
  if (job === "escalateStalledQuarantine") {
    const { createDocumentRepository } = await import("@/features/documents/repository");
    const repository = createDocumentRepository();
    try {
      return { stalled: (await repository.listStalledQuarantine(now)).length };
    } finally {
      await repository.close();
    }
  }
  throw new Error("Job is outside the approved safe scheduler scope");
}

export type RuntimeMaintenanceDependencies = {
  createRunRepository(): Pick<MaintenanceRunRepository, "schemaCatalog" | "recordRun" | "close">;
  createJobRepository: typeof createMaintenanceJobRepository;
  runJob: typeof runSafeJob;
};

export async function runRuntimeMaintenanceTick(
  data: MaintenanceTickInput,
  dependencies: RuntimeMaintenanceDependencies = {
    createRunRepository: createMaintenanceRunRepository,
    createJobRepository: createMaintenanceJobRepository,
    runJob: runSafeJob,
  },
) {
  if (data.allowedJobs.some((job) => !SAFE_SCHEDULED_JOBS.includes(job)))
    throw new Error("Unapproved scheduled job");
  const runs = dependencies.createRunRepository();
  let store: ReturnType<typeof createMaintenanceJobRepository> | undefined;
  const startedAt = new Date();
  try {
    // A failed precondition must not write even a failed heartbeat into a
    // schema this build cannot trust. Do not cache: a later retry reads anew.
    try {
      assertMaintenanceSchema(await runs.schemaCatalog());
    } catch {
      throw new MaintenanceSchemaError();
    }
    store = dependencies.createJobRepository();
    const trigger = createMaintenanceTrigger({
      store,
      runJob: dependencies.runJob,
      recordRun: async (result) => {
        const finishedAt = new Date();
        const failedPasses = result.jobs
          .filter(
            ({ state, priorState }) =>
              state === "failed" ||
              state === "unknown" ||
              (state === "skipped" && priorState !== "succeeded"),
          )
          .map(({ job }) => job);
        const ref = process.env.VERCEL_GIT_COMMIT_SHA;
        await runs.recordRun({
          scheduledFor: data.scheduledAt,
          startedAt: startedAt.toISOString(),
          finishedAt: finishedAt.toISOString(),
          durationMs: finishedAt.getTime() - startedAt.getTime(),
          // The existing ledger has no skipped outcome, and partial requires a
          // named failed pass. Use its non-success envelope without inventing
          // job failures; passes.outcome/counts retain the exact skipped fact.
          outcome:
            result.outcome === "skipped" ? "failed" : failedPasses.length ? "partial" : "succeeded",
          passes: {
            ...result,
            executionScope: "safe-maintenance-only",
            triggerEvidence: data.triggerEvidence ?? "manual",
            platformTriggerVerified:
              data.trigger === "scheduled" &&
              (data.triggerEvidence === "native-hook" ||
                data.triggerEvidence === "platform-header"),
            build: ref && /^[a-f0-9]{40}$/.test(ref) ? ref : "unknown",
          },
          failedPasses,
          failureSummary:
            result.outcome === "skipped"
              ? "Invocation skipped; no maintenance jobs were performed. Inspect prior durable job states."
              : null,
          triggerSource: data.trigger,
        });
      },
    });
    return await trigger.runMaintenanceTick(data);
  } finally {
    await Promise.all([store?.close(), runs.close()]);
  }
}
