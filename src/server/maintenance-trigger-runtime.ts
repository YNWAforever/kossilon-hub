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
import { resolveAttestedCommit } from "./build-attestation";
import { embeddedBuildAttestation } from "./embedded-build";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import { scheduledMaintenanceIntervalSeconds } from "@/features/operations/health";
/**
 * Scan claims per tick, derived from the declared schedule.
 *
 * The rollout scans slowly on purpose: a tick that claims twenty files would
 * spend itself inside one provider call chain and turn a provider outage into a
 * stalled scheduler. The budget is one file per five minutes -- 288 a day --
 * which drains a pilot queue while keeping the blast radius of a single bad
 * verdict small and observable. On the five-minute cadence that is one claim
 * per tick; on the paused pilot's hourly cadence it is twelve, so moving the
 * cron does not silently cut daily throughput twelvefold.
 */
const DOCUMENT_SCANS_PER_FIVE_MINUTES = 1;

export function documentScanBatchLimit(intervalSeconds: number): number {
  return Math.max(1, Math.ceil(intervalSeconds / 300) * DOCUMENT_SCANS_PER_FIVE_MINUTES);
}

const DOCUMENT_SCAN_BATCH_LIMIT = documentScanBatchLimit(scheduledMaintenanceIntervalSeconds());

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
  "cleanupExpiredUploads",
  "runDocumentAnalysis",
  // The document lifecycle. Bounded per tick (see DOCUMENT_SCAN_BATCH_LIMIT) and deliberately
  // separate from the reminder sweep: a scan provider timeout must not decide
  // whether a reminder was evaluated, and vice versa.
  "runDocumentPipeline",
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
    if (!currentOperatingProfile().allows.automaticReminderSweeps) {
      return { policyBlocked: 1 };
    }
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
      // The repository field is still called `sent` for compatibility, but what
      // the sweep does is enqueue: dispatchNotifications is the only pass that
      // leaves the building. The runtime counters say so.
      return {
        annualQueued: annualResult.sent,
        annualSkipped: annualResult.skipped,
        subscriptionsQueued: subscriptionResult.sent,
        subscriptionsSkipped: subscriptionResult.skipped,
      };
    } finally {
      await annual.close();
      await subscriptions.close();
    }
  }
  if (job === "runDocumentPipeline") {
    if (!currentOperatingProfile().allows.documentScanRelease) {
      return { policyBlocked: 1 };
    }
    // Everything below is the document lifecycle and nothing else. The scan
    // queue is reported before it is touched: the oldest pending age is the fact
    // that distinguishes a busy queue from a stuck one, and once a tick has
    // claimed rows that baseline is gone.
    const [
      providerModeModule,
      runtimeEnvModule,
      documentsModule,
      documentServerFnsModule,
      scanJobsModule,
      scanWorkerModule,
    ] = await Promise.all([
      import("./provider-mode"),
      import("./runtime-env"),
      import("@/features/documents/repository"),
      import("@/features/documents/server-fns"),
      import("@/features/documents/scan-jobs"),
      import("@/features/documents/scan-worker"),
    ]);
    const providerMode = providerModeModule.currentProviderMode();
    const scanJobs = scanJobsModule.createDocumentScanJobRepository();
    const documents = documentsModule.createDocumentRepository();
    try {
      const queue = await scanJobs.pendingSummary(now);
      const oldestScanAgeSeconds = queue.oldestPendingCreatedAt
        ? Math.max(
            0,
            Math.floor((Date.parse(now) - Date.parse(queue.oldestPendingCreatedAt)) / 1000),
          )
        : 0;

      // Recover scan leases only. A worker killed on a job's final attempt would
      // otherwise sit in 'processing' forever and stay invisible; marking it
      // failed is terminal and leaves the file quarantined. Analysis leases are
      // not this release's business and must not be settled by a pass that never
      // claimed them.
      const stranded = await scanJobs.failStranded(now);

      const scannerConfig =
        providerMode === "live" ? runtimeEnvModule.getDocumentScannerConfig() : null;
      const scannerConfigured = providerMode !== "live" || Boolean(scannerConfig);
      let storage: ReturnType<
        typeof documentServerFnsModule.createDocumentStorageForProviderMode
      > | null = null;
      try {
        storage = documentServerFnsModule.createDocumentStorageForProviderMode(
          providerMode,
          providerMode === "live" ? runtimeEnvModule.getDocumentsBucketBinding() : undefined,
        );
      } catch {
        // A missing storage binding leaves jobs quarantined and still visible in the queue.
      }

      const result: Record<string, number> = {
        strandedFailed: stranded.failed,
        scannerConfigured: Number(scannerConfigured),
        storageConfigured: Number(Boolean(storage)),
        scanned: 0,
        clean: 0,
        rejected: 0,
        retried: 0,
        failed: 0,
        superseded: 0,
        scanPending: queue.pending,
        scanProcessing: queue.processing,
        scanFailed: queue.failed,
        oldestScanAgeSeconds,
      };

      if (scannerConfigured && storage) {
        const scanner = documentServerFnsModule.createDocumentScannerForProviderMode(providerMode, {
          config: scannerConfig,
          storage,
        });
        const drained = await scanWorkerModule.drainDocumentScanJobs(
          { now, limit: DOCUMENT_SCAN_BATCH_LIMIT },
          { jobs: scanJobs, documents, storage, scanner },
        );
        result.scanned = drained.claimed;
        result.clean = drained.clean;
        result.rejected = drained.rejected;
        result.retried = drained.retried;
        result.failed = drained.failed;
        result.superseded = drained.superseded;
      }

      return result;
    } finally {
      await scanJobs.close();
      await documents.close();
    }
  }
  if (job === "cleanupExpiredUploads") {
    const [
      providerModeModule,
      runtimeEnvModule,
      documentsModule,
      documentServerFnsModule,
      cleanupModule,
    ] = await Promise.all([
      import("./provider-mode"),
      import("./runtime-env"),
      import("@/features/documents/repository"),
      import("@/features/documents/server-fns"),
      import("@/features/documents/expiry-cleanup"),
    ]);
    const repository = documentsModule.createDocumentRepository();
    try {
      const providerMode = providerModeModule.currentProviderMode();
      return await cleanupModule.cleanupExpiredUploadObjects(
        repository,
        () =>
          documentServerFnsModule.createDocumentStorageForProviderMode(
            providerMode,
            providerMode === "live" ? runtimeEnvModule.getDocumentsBucketBinding() : undefined,
          ),
        now,
      );
    } finally {
      await repository.close();
    }
  }
  if (job === "runDocumentAnalysis") {
    const [
      providerModeModule,
      runtimeEnvModule,
      documentServerFnsModule,
      analysisJobsModule,
      analysisRepositoryModule,
      analysisWorkerModule,
      aiProviderModule,
      textExtractionModule,
    ] = await Promise.all([
      import("./provider-mode"),
      import("./runtime-env"),
      import("@/features/documents/server-fns"),
      import("@/features/documents/analysis-jobs"),
      import("@/features/documents/analysis-repository"),
      import("@/features/documents/analysis-worker"),
      import("@/features/documents/ai-provider"),
      import("@/features/documents/text-extraction"),
    ]);
    const providerMode = providerModeModule.currentProviderMode();
    let storage: ReturnType<typeof documentServerFnsModule.createDocumentStorageForProviderMode>;
    try {
      storage = documentServerFnsModule.createDocumentStorageForProviderMode(
        providerMode,
        providerMode === "live" ? runtimeEnvModule.getDocumentsBucketBinding() : undefined,
      );
    } catch {
      return {
        storageConfigured: 0,
        claimed: 0,
        analysed: 0,
        awaitingScan: 0,
        retried: 0,
        failed: 0,
        superseded: 0,
        providerSkipped: 0,
      };
    }
    const jobs = analysisJobsModule.createDocumentAnalysisJobRepository();
    const analysis = analysisRepositoryModule.createDocumentAnalysisRepository();
    try {
      const analyzer = aiProviderModule.createDocumentAiAnalyzerForProviderMode(providerMode, {
        config: providerMode === "live" ? runtimeEnvModule.getDocumentAiConfig() : null,
      });
      const summary = await analysisWorkerModule.drainDocumentAnalysisJobs(
        { now, limit: 20 },
        {
          jobs,
          versions: analysis,
          findings: analysis,
          storage,
          analyzer,
          extractor: {
            extract: (input) =>
              textExtractionModule.extractPdfText({ ...input, includePages: true }),
          },
          texts: analysis,
          ocr: null,
          publish: analysis.publishAnalysis,
        },
      );
      return { ...summary, storageConfigured: 1 };
    } finally {
      await Promise.all([jobs.close(), analysis.close()]);
    }
  }
  if (job === "dispatchNotifications") {
    const profile = currentOperatingProfile();
    const allowedChannels = profile.allows.outboundClientChannels;
    if (allowedChannels.length === 0) return { policyBlocked: 1 };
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
      (entry) =>
        entry.configured &&
        ((entry.id === "email" && allowedChannels.includes("email")) ||
          (entry.id === "whatsapp" && allowedChannels.includes("whatsapp"))),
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
      sentButUnrecorded: summary.sentButUnrecorded,
      staleSuperseded: summary.staleSuperseded ?? 0,
      suppressedRecipient: summary.suppressedRecipient ?? 0,
      suppressedFixtureOrigin: summary.suppressedFixtureOrigin,
      deferredForSendWindow: summary.deferredForSendWindow ?? 0,
      cancelledNoLongerApplicable: summary.cancelledNoLongerApplicable ?? 0,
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
        const ref = resolveAttestedCommit(process.env, embeddedBuildAttestation);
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
            build: ref.sha === "unknown" ? "unknown" : ref.sha,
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
