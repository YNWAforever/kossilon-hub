import { z } from "zod";
import { assessPilotRelease } from "./release-readiness.ts";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const nonnegative = z.int().nonnegative();
const trustedAttestations = new Set(["vercel-git", "build-embedded", "vercel-git-and-build"]);
const conclusionSchema = z.enum(["success", "pending", "failure", "cancelled", "unknown"]);
const allowedPostFreezePath = /^docs\/(?:releases|runbooks)\/[A-Za-z0-9._/-]+$/;

/**
 * A verified merge between the frozen runtime commit and production.
 *
 * The source SHA does not have to equal the deployed merge SHA. Instead the
 * immutable evidence commit is carried by an annotated tag, merged with the
 * last production commit, and the two commits must have the same tree. The
 * only changes since the frozen runtime source are release documentation.
 * Prepare this shape with scripts/verify-release-identity.ts, which derives
 * every Git field from the repository rather than from an operator's claim.
 */
const releaseIdentitySchema = z
  .strictObject({
    sourceSha: sha,
    sourceTree: sha,
    tag: z.string().regex(/^pilot-rc-\d{4}-\d{2}-\d{2}$/),
    tagCommit: sha,
    tagTree: sha,
    mergeCommit: sha,
    mergeTree: sha,
    mergeParents: z.tuple([sha, sha]),
    changedPathsSinceSource: z.array(z.string().min(1).max(300)).max(500),
    mergeCiConclusion: conclusionSchema,
    postDeploySmokeConclusion: conclusionSchema,
  })
  .strict();

export type ControlledPilotReleaseIdentity = z.infer<typeof releaseIdentitySchema>;

/**
 * Reviewable slices of draft PR #260. This is a release plan, not a claim that
 * each slice has been published or approved as its own pull request.
 */
export const CONTROLLED_PILOT_MANIFEST = Object.freeze({
  schemaVersion: 1,
  name: "controlled-design-partner-pilot",
  baseSha: "c6066af33729ed5dd2ec880a0cc6c4cae8196ebb",
  migrations: Object.freeze([
    "0089_tenant_trust.sql",
    "0090_guided_firm_migration.sql",
    "0091_client_response_requests.sql",
    "0092_pilot_scorecard.sql",
    "0093_pilot_activation_controls.sql",
    "0094_pilot_live_email_readiness.sql",
    "0095_commercial_control_plane.sql",
    "0096_mock_checkout.sql",
    "0097_provider_checkout.sql",
  ]),
  slices: Object.freeze([
    {
      id: "trust-and-controls",
      title: "Tenant trust, recovery evidence and emergency controls",
      phases: ["E8A", "F4B"],
      migrations: ["0089_tenant_trust.sql", "0093_pilot_activation_controls.sql"],
      pilotUse: "included",
      activation:
        "Keep reminder, messaging, link, invitation and scan-release pauses authoritative.",
      rollback:
        "Retain additive evidence and control tables; roll back only to a compatible protection build. Never disable protections to recover service.",
    },
    {
      id: "guided-onboarding-and-feedback",
      title: "Guided firm import, client request centre and pilot scorecard",
      phases: ["F2", "F3"],
      migrations: [
        "0090_guided_firm_migration.sql",
        "0091_client_response_requests.sql",
        "0092_pilot_scorecard.sql",
      ],
      pilotUse: "included",
      activation:
        "Use for one nominated firm and manual, approved communication only; never auto-activate reminders.",
      rollback:
        "Keep import receipts, response history and scorecards. An older compatible build may hide the screens while the evidence remains intact.",
    },
    {
      id: "internal-email-readiness",
      title: "Guarded internal approved-recipient email lane",
      phases: ["G2", "G2B"],
      migrations: ["0094_pilot_live_email_readiness.sql"],
      pilotUse: "included-disabled",
      activation:
        "Leave disabled for the first firm until a separate sender, recipient and operational approval is recorded.",
      rollback:
        "Remove live stage and sender bindings; never replay unknown sends. Keep approvals, receipts, suppressions and audit evidence.",
    },
    {
      id: "commercial-observe-only",
      title: "Observe-only plans, internal ledger and management reporting",
      phases: ["H1", "H2", "H3"],
      migrations: ["0095_commercial_control_plane.sql"],
      pilotUse: "included-observe-only",
      activation:
        "Display usage, internal invoices, manual collections and reports only. No paywall blocks existing work and no automatic collection runs.",
      rollback:
        "Keep subscription, invoice, collection and snapshot history. Restore a build that treats commerce as observe-only.",
    },
    {
      id: "provider-checkout-foundation",
      title: "Mock and Stripe test-mode checkout foundation",
      phases: ["H4A", "H4B1", "H4B2"],
      migrations: ["0096_mock_checkout.sql", "0097_provider_checkout.sql"],
      pilotUse: "deferred",
      activation:
        "Do not activate live card payments for the first design-partner pilot. Any future sandbox rehearsal requires its own temporary controls.",
      rollback:
        "Cancel temporary test webhooks, expire open sandbox sessions, remove staging-only credentials and restore mock/disabled mode. Retain schema and test evidence.",
    },
  ]),
  firstPilotLimits: Object.freeze({
    operatingProfile: "email-first-pilot",
    nominatedFirmLimit: 1,
    externalSystemClientMessaging: false,
    automaticReminderSweeps: false,
    liveCardPayments: false,
    documentScanRelease: false,
    automaticTenantDeletion: false,
    manualWorkflowOnly: true,
    approvedRecipientsOnly: true,
  }),
});

export const CONTROLLED_PILOT_GATE_ORDER = Object.freeze([
  "candidate-frozen",
  "migration-rollback-rehearsed",
  "compatible-shadow-deployment",
  "shadow-opening-passed",
  "first-firm-authorized",
] as const);

export type ControlledPilotGateId = (typeof CONTROLLED_PILOT_GATE_ORDER)[number];

export const controlledPilotEvidenceSchema = z
  .strictObject({
    candidate: z
      .strictObject({
        sha: sha,
        frozen: z.boolean(),
        ciConclusion: conclusionSchema,
      })
      .strict(),
    baseline: z
      .strictObject({
        productionSha: sha,
        captured: z.boolean(),
      })
      .strict(),
    migrationPlan: z
      .strictObject({
        productionShapeRehearsalPassed: z.boolean(),
        compatibleRollbackVerified: z.boolean(),
      })
      .strict(),
    deployment: z
      .strictObject({
        approved: z.boolean(),
        deployedSha: z.string().max(40),
        attestation: z.enum([
          "vercel-git",
          "build-embedded",
          "vercel-git-and-build",
          "conflict",
          "missing",
          "unknown",
        ]),
        operatingProfileId: z.enum(["standard", "email-first-pilot", "locked", "unknown"]),
        automaticRemindersPaused: z.boolean(),
        clientMessagingPaused: z.boolean(),
        documentIntakeQuarantined: z.boolean(),
        liveCardPaymentsEnabled: z.boolean(),
        shadowChecksPassed: z.boolean(),
      })
      .strict(),
    firstFirm: z
      .strictObject({
        authorized: z.boolean(),
        nominatedFirmCount: nonnegative,
        manualWorkflowOnly: z.boolean(),
        approvedRecipientsOnly: z.boolean(),
        documentsReleased: z.boolean(),
        liveChargesEnabled: z.boolean(),
        pilotReleaseEvidence: z.unknown(),
      })
      .strict(),
    releaseIdentity: releaseIdentitySchema.optional(),
  })
  .strict();

export type ControlledPilotEvidence = z.infer<typeof controlledPilotEvidenceSchema>;

export type ControlledPilotGate = {
  id: ControlledPilotGateId;
  status: "passed" | "blocked";
  blockers: string[];
};

export type ControlledPilotAssessment = {
  readyForFirstFirm: boolean;
  nextGate: ControlledPilotGateId;
  gates: ControlledPilotGate[];
  blockers: string[];
  summary: string;
};

const GATE_TITLES: Record<ControlledPilotGateId, string> = {
  "candidate-frozen": "Freeze a reviewed candidate and capture the production baseline",
  "migration-rollback-rehearsed":
    "Rehearse the production-shaped migration train and compatible rollback",
  "compatible-shadow-deployment":
    "Deploy compatible code in shadow mode with external capabilities disabled",
  "shadow-opening-passed": "Pass the shadow-opening checks before any client action",
  "first-firm-authorized": "Authorize one narrow, manual design-partner exercise",
};

function gate(
  id: ControlledPilotGateId,
  blockers: string[],
): ControlledPilotGate & { title: string } {
  return {
    id,
    title: GATE_TITLES[id],
    status: blockers.length === 0 ? "passed" : "blocked",
    blockers,
  };
}

export function assessControlledPilotRelease(value: unknown): ControlledPilotAssessment {
  const parsed = controlledPilotEvidenceSchema.safeParse(value);
  if (!parsed.success) {
    const gates = CONTROLLED_PILOT_GATE_ORDER.map((id) => gate(id, ["evidence-invalid"]));
    return {
      readyForFirstFirm: false,
      nextGate: CONTROLLED_PILOT_GATE_ORDER[0],
      gates,
      blockers: ["evidence-invalid"],
      summary: "Release evidence is incomplete or malformed; no release decision is possible.",
    };
  }
  const evidence = parsed.data;
  const candidate: string[] = [];
  if (!evidence.candidate.frozen) candidate.push("candidate-not-frozen");
  if (evidence.candidate.ciConclusion !== "success") candidate.push("ci-not-successful");
  if (!evidence.baseline.captured) candidate.push("production-baseline-not-captured");

  const migration: string[] = [];
  if (!evidence.migrationPlan.productionShapeRehearsalPassed)
    migration.push("production-shape-rehearsal-missing");
  if (!evidence.migrationPlan.compatibleRollbackVerified)
    migration.push("compatible-rollback-not-verified");

  const deployment: string[] = [];
  const deploy = evidence.deployment;
  if (!deploy.approved) deployment.push("deployment-not-approved");
  const identity = evidence.releaseIdentity;
  if (identity) {
    if (identity.sourceSha !== evidence.candidate.sha) deployment.push("release-source-mismatch");
    if (
      identity.mergeCommit === identity.sourceSha ||
      identity.mergeCommit === identity.tagCommit ||
      identity.mergeParents[0] !== evidence.baseline.productionSha ||
      identity.mergeParents[1] !== identity.tagCommit
    )
      deployment.push("release-lineage-mismatch");
    if (identity.mergeTree !== identity.tagTree) deployment.push("release-tree-mismatch");
    if (
      identity.changedPathsSinceSource.some(
        (path) =>
          !allowedPostFreezePath.test(path) || path.split("/").some((part) => part === ".."),
      )
    )
      deployment.push("post-freeze-runtime-change");
    if (deploy.deployedSha !== identity.mergeCommit) deployment.push("deployed-sha-mismatch");
    if (identity.mergeCiConclusion !== "success") deployment.push("merge-ci-not-successful");
  } else if (deploy.deployedSha !== evidence.candidate.sha) {
    deployment.push("deployed-sha-mismatch");
  }
  if (!trustedAttestations.has(deploy.attestation)) deployment.push("attestation-untrusted");
  if (deploy.operatingProfileId !== "email-first-pilot")
    deployment.push("operating-profile-not-email-first-pilot");
  if (!deploy.automaticRemindersPaused) deployment.push("automatic-reminders-not-paused");
  if (!deploy.clientMessagingPaused) deployment.push("client-messaging-not-paused");
  if (!deploy.documentIntakeQuarantined) deployment.push("document-intake-not-quarantined");
  if (deploy.liveCardPaymentsEnabled) deployment.push("live-card-payments-enabled");

  const shadow: string[] = [];
  if (!deploy.shadowChecksPassed) shadow.push("shadow-checks-not-passed");
  if (identity && identity.postDeploySmokeConclusion !== "success")
    shadow.push("post-deploy-smoke-not-passed");
  if (deployment.length > 0) shadow.push("deployment-gate-blocked");

  const firm: string[] = [];
  const first = evidence.firstFirm;
  if (!first.authorized) firm.push("first-firm-not-authorized");
  if (first.nominatedFirmCount !== 1) firm.push("first-firm-count-must-be-one");
  if (!first.manualWorkflowOnly) firm.push("manual-workflow-only-required");
  if (!first.approvedRecipientsOnly) firm.push("approved-recipients-only-required");
  if (first.documentsReleased) firm.push("documents-released");
  if (first.liveChargesEnabled) firm.push("live-charges-enabled");
  const pilot = assessPilotRelease(first.pilotReleaseEvidence);
  if (!pilot.ready) firm.push(...pilot.blockers.map((item) => `pilot-release:${item.id}`));

  const gates = [
    gate("candidate-frozen", candidate),
    gate("migration-rollback-rehearsed", migration),
    gate("compatible-shadow-deployment", deployment),
    gate("shadow-opening-passed", shadow),
    gate("first-firm-authorized", firm),
  ];
  const blockers = gates.flatMap((item) => item.blockers);
  const nextGate = gates.find((item) => item.status === "blocked")?.id ?? "first-firm-authorized";
  const readyForFirstFirm = gates.every((item) => item.status === "passed");
  return {
    readyForFirstFirm,
    nextGate,
    gates,
    blockers,
    summary: readyForFirstFirm
      ? "Controlled pilot release is ready to authorize one narrow design-partner exercise."
      : `First firm remains blocked at ${nextGate}: ${GATE_TITLES[nextGate]}.`,
  };
}
