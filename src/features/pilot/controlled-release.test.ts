import { describe, expect, it } from "vitest";
import {
  assessControlledPilotRelease,
  CONTROLLED_PILOT_GATE_ORDER,
  CONTROLLED_PILOT_MANIFEST,
  type ControlledPilotEvidence,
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
