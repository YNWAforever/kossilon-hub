import { describe, expect, it } from "vitest";
import {
  assessControlledPilotRelease,
  CONTROLLED_PILOT_GATE_ORDER,
  CONTROLLED_PILOT_MANIFEST,
  type ControlledPilotEvidence,
  type ControlledPilotReleaseIdentity,
} from "./controlled-release.ts";
import type { PilotReleaseEvidence } from "./release-readiness.ts";

const CANDIDATE = "a".repeat(40);
const PRODUCTION = "b".repeat(40);

function pilotEvidence(overrides: Partial<PilotReleaseEvidence> = {}): PilotReleaseEvidence {
  return {
    commit: {
      expectedSha: CANDIDATE,
      deployedSha: CANDIDATE,
      deployedAttestation: "build-embedded",
      ciHeadSha: CANDIDATE,
      ciConclusion: "success",
    },
    schema: {
      requiredMigration: "0089_tenant_trust.sql",
      applied: true,
      isolatedRehearsalPassed: true,
    },
    recovery: {
      captureFresh: true,
      capturePassed: true,
      databaseRestoreFresh: true,
      databaseRestorePassed: true,
      storageRestoreFresh: true,
      storageRestorePassed: true,
    },
    providers: {
      emailApproved: true,
      emailVerified: true,
      pagerDestinationApproved: true,
      pagerCredentialApproved: true,
      pagerRotaApproved: true,
      documentUploadsEnabled: false,
      scannerApproved: false,
      scannerVerified: false,
      quarantinedUntilScannerApproved: true,
    },
    policy: {
      retentionApproved: true,
      recoveryTargetsApproved: true,
      dataProcessingApproved: true,
      incidentOwnerNamed: true,
    },
    operations: { activeCompanyReminders: 0, scheduledCustomerReminders: 0 },
    operatingProfile: {
      id: "email-first-pilot",
      valid: true,
      allows: {
        outboundClientChannels: ["email"],
        automaticReminderSweeps: false,
        documentUploadIntake: "quarantine-only",
        documentScanRelease: false,
      },
    },
    ...overrides,
  };
}

function evidence(overrides: Partial<ControlledPilotEvidence> = {}): ControlledPilotEvidence {
  return {
    candidate: { sha: CANDIDATE, frozen: true, ciConclusion: "success" },
    baseline: { productionSha: PRODUCTION, captured: true },
    migrationPlan: {
      productionShapeRehearsalPassed: true,
      compatibleRollbackVerified: true,
    },
    deployment: {
      approved: true,
      deployedSha: CANDIDATE,
      attestation: "build-embedded",
      operatingProfileId: "email-first-pilot",
      automaticRemindersPaused: true,
      clientMessagingPaused: true,
      documentIntakeQuarantined: true,
      liveCardPaymentsEnabled: false,
      shadowChecksPassed: true,
    },
    firstFirm: {
      authorized: true,
      nominatedFirmCount: 1,
      manualWorkflowOnly: true,
      approvedRecipientsOnly: true,
      documentsReleased: false,
      liveChargesEnabled: false,
      pilotReleaseEvidence: pilotEvidence(),
    },
    ...overrides,
  };
}

describe("controlled pilot release plan", () => {
  it("accounts for every new migration exactly once in order", () => {
    const listed = CONTROLLED_PILOT_MANIFEST.slices.flatMap((slice) => slice.migrations);
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...CONTROLLED_PILOT_MANIFEST.migrations].sort());
    expect(CONTROLLED_PILOT_MANIFEST.migrations.at(0)).toBe("0089_tenant_trust.sql");
    expect(CONTROLLED_PILOT_MANIFEST.migrations.at(-1)).toBe("0097_provider_checkout.sql");
  });

  it("keeps live payments and document release out of the first pilot scope", () => {
    const checkout = CONTROLLED_PILOT_MANIFEST.slices.find(
      (slice) => slice.id === "provider-checkout-foundation",
    );
    expect(checkout?.pilotUse).toBe("deferred");
    expect(CONTROLLED_PILOT_MANIFEST.firstPilotLimits).toMatchObject({
      operatingProfile: "email-first-pilot",
      nominatedFirmLimit: 1,
      automaticReminderSweeps: false,
      liveCardPayments: false,
      documentScanRelease: false,
      automaticTenantDeletion: false,
      manualWorkflowOnly: true,
    });
    for (const slice of CONTROLLED_PILOT_MANIFEST.slices) {
      expect(slice.rollback.length).toBeGreaterThan(30);
      expect(slice.activation.length).toBeGreaterThan(30);
    }
  });

  it("passes only after all five ordered gates and the existing F1 evidence agree", () => {
    const result = assessControlledPilotRelease(evidence());
    expect(result).toMatchObject({ readyForFirstFirm: true, blockers: [] });
    expect(result.gates.map((item) => item.id)).toEqual([...CONTROLLED_PILOT_GATE_ORDER]);
    expect(result.gates.every((item) => item.status === "passed")).toBe(true);
  });

  it("stops at an unfrozen candidate or missing CI", () => {
    const result = assessControlledPilotRelease(
      evidence({
        candidate: { sha: CANDIDATE, frozen: false, ciConclusion: "pending" },
      }),
    );
    expect(result.readyForFirstFirm).toBe(false);
    expect(result.nextGate).toBe("candidate-frozen");
    expect(result.blockers).toEqual(
      expect.arrayContaining(["candidate-not-frozen", "ci-not-successful"]),
    );
  });

  it("requires both production-shaped migration rehearsal and compatible rollback", () => {
    const result = assessControlledPilotRelease(
      evidence({
        migrationPlan: {
          productionShapeRehearsalPassed: false,
          compatibleRollbackVerified: false,
        },
      }),
    );
    expect(result.nextGate).toBe("migration-rollback-rehearsed");
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        "production-shape-rehearsal-missing",
        "compatible-rollback-not-verified",
      ]),
    );
  });

  it("refuses mismatched deployment identity, unsafe profile or enabled live payments", () => {
    const result = assessControlledPilotRelease(
      evidence({
        deployment: {
          ...evidence().deployment,
          approved: false,
          deployedSha: PRODUCTION,
          attestation: "conflict",
          operatingProfileId: "standard",
          automaticRemindersPaused: false,
          clientMessagingPaused: false,
          documentIntakeQuarantined: false,
          liveCardPaymentsEnabled: true,
          shadowChecksPassed: false,
        },
      }),
    );
    expect(result.nextGate).toBe("compatible-shadow-deployment");
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        "deployment-not-approved",
        "deployed-sha-mismatch",
        "attestation-untrusted",
        "operating-profile-not-email-first-pilot",
        "automatic-reminders-not-paused",
        "client-messaging-not-paused",
        "document-intake-not-quarantined",
        "live-card-payments-enabled",
        "shadow-checks-not-passed",
      ]),
    );
  });

  it("requires one manual firm, approved recipients, quarantined documents and no live charges", () => {
    const result = assessControlledPilotRelease(
      evidence({
        firstFirm: {
          authorized: false,
          nominatedFirmCount: 2,
          manualWorkflowOnly: false,
          approvedRecipientsOnly: false,
          documentsReleased: true,
          liveChargesEnabled: true,
          pilotReleaseEvidence: pilotEvidence(),
        },
      }),
    );
    expect(result.nextGate).toBe("first-firm-authorized");
    expect(result.blockers).toEqual(
      expect.arrayContaining([
        "first-firm-not-authorized",
        "first-firm-count-must-be-one",
        "manual-workflow-only-required",
        "approved-recipients-only-required",
        "documents-released",
        "live-charges-enabled",
      ]),
    );
  });

  it("reuses F1 release blockers instead of declaring an independent pilot go", () => {
    const result = assessControlledPilotRelease(
      evidence({
        firstFirm: {
          ...evidence().firstFirm,
          pilotReleaseEvidence: pilotEvidence({
            operations: { activeCompanyReminders: 1, scheduledCustomerReminders: 0 },
          }),
        },
      }),
    );
    expect(result.readyForFirstFirm).toBe(false);
    expect(result.blockers).toContain("pilot-release:company-reminders");
  });

  it("fails closed on malformed evidence without reflecting input", () => {
    const result = assessControlledPilotRelease({ privateValue: "must-not-echo" });
    expect(result.readyForFirstFirm).toBe(false);
    expect(result.blockers).toEqual(["evidence-invalid"]);
    expect(result.gates.map((item) => item.blockers)).toEqual(
      CONTROLLED_PILOT_GATE_ORDER.map(() => ["evidence-invalid"]),
    );
    expect(JSON.stringify(result)).not.toContain("must-not-echo");
  });
});

const MERGE = "d".repeat(40);
const TAG_COMMIT = "c".repeat(40);
const TAG = "pilot-rc-2026-12-18";
const releaseIdentity = {
  sourceSha: CANDIDATE,
  sourceTree: "1".repeat(40),
  tag: TAG,
  tagCommit: TAG_COMMIT,
  tagTree: "2".repeat(40),
  mergeCommit: MERGE,
  mergeTree: "2".repeat(40),
  mergeParents: [PRODUCTION, TAG_COMMIT],
  changedPathsSinceSource: ["docs/releases/2026-12-18-h4e-release-candidate.json"],
  mergeCiConclusion: "success",
  postDeploySmokeConclusion: "success",
} as const satisfies ControlledPilotReleaseIdentity;

function mergedEvidence(
  identity: Partial<ControlledPilotReleaseIdentity> = {},
  deployment: Partial<ControlledPilotEvidence["deployment"]> = {},
): ControlledPilotEvidence {
  const base = evidence();
  return {
    ...base,
    deployment: { ...base.deployment, deployedSha: MERGE, ...deployment },
    releaseIdentity: { ...releaseIdentity, ...identity },
  };
}

describe("merged release identity", () => {
  it("checks the approved tag tree and merge parents instead of requiring two different commit IDs to be equal", () => {
    const result = assessControlledPilotRelease(mergedEvidence());
    expect(result.readyForFirstFirm).toBe(true);
    expect(result.gates.find((item) => item.id === "compatible-shadow-deployment")?.status).toBe(
      "passed",
    );
    expect(result.gates.find((item) => item.id === "shadow-opening-passed")?.status).toBe("passed");
  });

  it("keeps a direct source deployment valid without an optional merge identity", () => {
    expect(assessControlledPilotRelease(evidence()).readyForFirstFirm).toBe(true);
  });

  it("does not exempt a mismatched deployment SHA merely because identity data is attached", () => {
    const result = assessControlledPilotRelease(
      mergedEvidence({}, { deployedSha: "e".repeat(40) }),
    );
    expect(result.nextGate).toBe("compatible-shadow-deployment");
    expect(result.blockers).toContain("deployed-sha-mismatch");
  });

  it("requires the exact baseline and tag parents and a distinct merge commit", () => {
    const wrongParent = assessControlledPilotRelease(
      mergedEvidence({ mergeParents: [PRODUCTION, "e".repeat(40)] }),
    );
    expect(wrongParent.nextGate).toBe("compatible-shadow-deployment");
    expect(wrongParent.blockers).toContain("release-lineage-mismatch");

    const swallowedTag = assessControlledPilotRelease(
      mergedEvidence({ mergeCommit: TAG_COMMIT }, { deployedSha: TAG_COMMIT }),
    );
    expect(swallowedTag.blockers).toContain("release-lineage-mismatch");
  });

  it("rejects a different merged tree and any runtime, package, migration or other post-freeze change", () => {
    const tree = assessControlledPilotRelease(mergedEvidence({ mergeTree: "3".repeat(40) }));
    expect(tree.blockers).toContain("release-tree-mismatch");

    for (const path of [
      "src/features/pilot/controlled-release.ts",
      "db/migrations/0098_unreviewed.sql",
      "package.json",
      "docs/releases/../src/unexpected.ts",
      "docs/releases/../../secrets.txt",
    ]) {
      const changed = assessControlledPilotRelease(
        mergedEvidence({ changedPathsSinceSource: [path] }),
      );
      expect(changed.blockers, path).toContain("post-freeze-runtime-change");
    }
  });

  it("requires successful merge CI and production smoke in addition to source CI", () => {
    const ci = assessControlledPilotRelease(mergedEvidence({ mergeCiConclusion: "failure" }));
    expect(ci.nextGate).toBe("compatible-shadow-deployment");
    expect(ci.blockers).toContain("merge-ci-not-successful");

    const smoke = assessControlledPilotRelease(
      mergedEvidence({ postDeploySmokeConclusion: "pending" }),
    );
    expect(smoke.nextGate).toBe("shadow-opening-passed");
    expect(smoke.blockers).toContain("post-deploy-smoke-not-passed");
  });

  it("still refuses the first firm without separate authorization and complete F1 evidence", () => {
    const base = mergedEvidence();
    const result = assessControlledPilotRelease({
      ...base,
      firstFirm: {
        ...base.firstFirm,
        authorized: false,
        nominatedFirmCount: 0,
        pilotReleaseEvidence: {},
      },
    });
    expect(result.readyForFirstFirm).toBe(false);
    expect(result.nextGate).toBe("first-firm-authorized");
    expect(result.gates.find((item) => item.id === "compatible-shadow-deployment")?.status).toBe(
      "passed",
    );
    expect(result.blockers).toEqual(
      expect.arrayContaining(["first-firm-not-authorized", "pilot-release:evidence-invalid"]),
    );
  });

  it("fails closed if an attached identity belongs to another source commit", () => {
    const result = assessControlledPilotRelease(mergedEvidence({ sourceSha: "f".repeat(40) }));
    expect(result.readyForFirstFirm).toBe(false);
    expect(result.blockers).toContain("release-source-mismatch");
  });
});
