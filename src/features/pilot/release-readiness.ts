import { z } from "zod";

const hash = z.string().regex(/^[a-f0-9]{40}$/);
const positiveCount = z.int().nonnegative();
const trustedAttestations = new Set(["vercel-git", "build-embedded", "vercel-git-and-build"]);
const operatingProfile = z
  .strictObject({
    id: z.enum(["standard", "email-first-pilot", "locked"]),
    valid: z.boolean(),
    allows: z
      .strictObject({
        outboundClientChannels: z.array(z.enum(["email", "whatsapp", "in_app"])),
        automaticReminderSweeps: z.boolean(),
        documentUploadIntake: z.enum(["allowed", "quarantine-only", "disabled"]),
        documentScanRelease: z.boolean(),
      })
      .strict(),
  })
  .strict();

export const pilotReleaseEvidenceSchema = z
  .strictObject({
    commit: z
      .strictObject({
        expectedSha: hash,
        deployedSha: z.string().max(40),
        deployedAttestation: z.enum([
          "vercel-git",
          "build-embedded",
          "vercel-git-and-build",
          "conflict",
          "missing",
        ]),
        ciHeadSha: z.string().max(40),
        ciConclusion: z.enum(["success", "pending", "failure", "cancelled", "unknown"]),
      })
      .strict(),
    schema: z
      .strictObject({
        requiredMigration: z.literal("0089_tenant_trust.sql"),
        applied: z.boolean(),
        isolatedRehearsalPassed: z.boolean(),
      })
      .strict(),
    recovery: z
      .strictObject({
        captureFresh: z.boolean(),
        capturePassed: z.boolean(),
        databaseRestoreFresh: z.boolean(),
        databaseRestorePassed: z.boolean(),
        storageRestoreFresh: z.boolean(),
        storageRestorePassed: z.boolean(),
      })
      .strict(),
    providers: z
      .strictObject({
        emailApproved: z.boolean(),
        emailVerified: z.boolean(),
        pagerDestinationApproved: z.boolean(),
        pagerCredentialApproved: z.boolean(),
        pagerRotaApproved: z.boolean(),
        documentUploadsEnabled: z.boolean(),
        scannerApproved: z.boolean(),
        scannerVerified: z.boolean(),
        quarantinedUntilScannerApproved: z.boolean(),
      })
      .strict(),
    policy: z
      .strictObject({
        retentionApproved: z.boolean(),
        recoveryTargetsApproved: z.boolean(),
        dataProcessingApproved: z.boolean(),
        incidentOwnerNamed: z.boolean(),
      })
      .strict(),
    operations: z
      .strictObject({
        activeCompanyReminders: positiveCount,
        scheduledCustomerReminders: positiveCount,
      })
      .strict(),
    operatingProfile,
  })
  .strict();

export type PilotReleaseEvidence = z.infer<typeof pilotReleaseEvidenceSchema>;

export type ReleaseBlocker = {
  id: string;
  category: "deployment" | "schema" | "recovery" | "provider" | "policy" | "operations";
  severity: "critical";
  summary: string;
};

export type PilotReleaseAssessment = {
  ready: boolean;
  level: "ready" | "blocked";
  blockers: ReleaseBlocker[];
  summary: string;
};

function block(
  blockers: ReleaseBlocker[],
  id: string,
  category: ReleaseBlocker["category"],
  summary: string,
) {
  blockers.push({ id, category, severity: "critical", summary });
}

export function assessPilotRelease(value: unknown): PilotReleaseAssessment {
  const parsed = pilotReleaseEvidenceSchema.safeParse(value);
  if (!parsed.success) {
    return {
      ready: false,
      level: "blocked",
      blockers: [
        {
          id: "evidence-invalid",
          category: "policy",
          severity: "critical",
          summary:
            "The release evidence is incomplete or malformed; no release decision is possible.",
        },
      ],
      summary: "Pilot release is blocked by invalid evidence.",
    };
  }
  const evidence = parsed.data;
  const blockers: ReleaseBlocker[] = [];
  if (
    evidence.commit.deployedSha !== evidence.commit.expectedSha ||
    !trustedAttestations.has(evidence.commit.deployedAttestation)
  )
    block(
      blockers,
      "deployment-commit",
      "deployment",
      "The target does not serve the reviewed commit with a trusted runtime attestation.",
    );
  if (evidence.commit.ciHeadSha !== evidence.commit.expectedSha)
    block(blockers, "ci-head", "deployment", "The CI evidence belongs to a different commit.");
  if (evidence.commit.ciConclusion !== "success")
    block(
      blockers,
      "ci-conclusion",
      "deployment",
      "The reviewed commit does not have successful CI.",
    );
  if (!evidence.schema.applied)
    block(blockers, "schema-migration", "schema", "The required trust migration is not installed.");
  if (!evidence.schema.isolatedRehearsalPassed)
    block(
      blockers,
      "schema-rehearsal",
      "schema",
      "The migration has not passed isolated rehearsal.",
    );

  const profile = evidence.operatingProfile;
  if (!profile.valid || profile.id !== "email-first-pilot") {
    block(
      blockers,
      "operating-profile",
      "policy",
      "The target does not run the explicit email-first pilot operating profile.",
    );
  }
  const emailOnly = [...profile.allows.outboundClientChannels].sort().join(",") === "email";
  if (
    !emailOnly ||
    profile.allows.automaticReminderSweeps ||
    profile.allows.documentUploadIntake !== "quarantine-only" ||
    profile.allows.documentScanRelease
  ) {
    block(
      blockers,
      "operating-profile-controls",
      "policy",
      "The pilot profile allows a channel, automation or document release outside the approved email-only scope.",
    );
  }
  if (evidence.providers.documentUploadsEnabled !== profile.allows.documentScanRelease) {
    block(
      blockers,
      "profile-document-conflict",
      "policy",
      "The provider upload evidence conflicts with the document release control reported by the operating profile.",
    );
  }

  const recovery = evidence.recovery;
  if (!recovery.captureFresh)
    block(blockers, "capture-fresh", "recovery", "The latest backup evidence is stale.");
  if (!recovery.capturePassed)
    block(blockers, "capture-passed", "recovery", "The latest backup attempt did not pass.");
  if (!recovery.databaseRestoreFresh)
    block(
      blockers,
      "database-restore-fresh",
      "recovery",
      "The database restore evidence is stale.",
    );
  if (!recovery.databaseRestorePassed)
    block(
      blockers,
      "database-restore-passed",
      "recovery",
      "The database restore did not match the backup.",
    );
  if (!recovery.storageRestoreFresh)
    block(
      blockers,
      "storage-restore-fresh",
      "recovery",
      "The private-file restore evidence is stale.",
    );
  if (!recovery.storageRestorePassed)
    block(
      blockers,
      "storage-restore-passed",
      "recovery",
      "The private-file restore did not match the inventory.",
    );

  const providers = evidence.providers;
  if (!providers.emailApproved)
    block(
      blockers,
      "email-approved",
      "provider",
      "The sender and message scope have not been approved.",
    );
  if (!providers.emailVerified)
    block(
      blockers,
      "email-verified",
      "provider",
      "The approved sender has not passed an isolated delivery check.",
    );
  if (!providers.pagerDestinationApproved)
    block(
      blockers,
      "pager-destination",
      "provider",
      "No operator-owned pager destination is approved.",
    );
  if (!providers.pagerCredentialApproved)
    block(
      blockers,
      "pager-credential",
      "provider",
      "The pager credential has not been securely handed over.",
    );
  if (!providers.pagerRotaApproved)
    block(
      blockers,
      "pager-rota",
      "provider",
      "The primary and backup escalation rota is not approved.",
    );
  if (providers.documentUploadsEnabled) {
    if (!providers.scannerApproved)
      block(
        blockers,
        "scanner-approved",
        "provider",
        "Document uploads are enabled without an approved scanner.",
      );
    if (!providers.scannerVerified)
      block(
        blockers,
        "scanner-verified",
        "provider",
        "Document uploads are enabled without a verified scanner.",
      );
  } else if (!providers.quarantinedUntilScannerApproved) {
    block(
      blockers,
      "scanner-quarantine",
      "provider",
      "Document uploads must remain quarantined while the scanner is not approved.",
    );
  }

  const policy = evidence.policy;
  if (!policy.retentionApproved)
    block(blockers, "retention-policy", "policy", "Retention periods and holds are not approved.");
  if (!policy.recoveryTargetsApproved)
    block(blockers, "recovery-targets", "policy", "RPO and RTO targets are not approved.");
  if (!policy.dataProcessingApproved)
    block(
      blockers,
      "data-processing",
      "policy",
      "The data-processing and subprocessor terms are not approved.",
    );
  if (!policy.incidentOwnerNamed)
    block(blockers, "incident-owner", "policy", "No accountable incident owner is recorded.");

  if (evidence.operations.activeCompanyReminders !== 0)
    block(blockers, "company-reminders", "operations", "At least one company reminder is active.");
  if (evidence.operations.scheduledCustomerReminders !== 0)
    block(
      blockers,
      "customer-reminder-queue",
      "operations",
      "Customer reminders remain queued despite the paused pilot policy.",
    );

  return blockers.length === 0
    ? {
        ready: true,
        level: "ready",
        blockers,
        summary: "All reviewed pilot release gates are satisfied.",
      }
    : {
        ready: false,
        level: "blocked",
        blockers,
        summary: `${blockers.length} pilot release gate${blockers.length === 1 ? "" : "s"} ${blockers.length === 1 ? "remains" : "remain"} blocked.`,
      };
}
