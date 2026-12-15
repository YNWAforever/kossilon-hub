import { describe, expect, it } from "vitest";
import { assessPilotRelease, type PilotReleaseEvidence } from "./release-readiness";

const SHA = "a".repeat(40);
function evidence(overrides: Partial<PilotReleaseEvidence> = {}): PilotReleaseEvidence {
  return {
    commit: {
      expectedSha: SHA,
      deployedSha: SHA,
      ciHeadSha: SHA,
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
    operations: {
      activeCompanyReminders: 0,
      scheduledCustomerReminders: 0,
    },
    ...overrides,
  };
}

describe("pilot release readiness", () => {
  it("passes only when commit, schema, recovery, providers, policy and reminders agree", () => {
    const result = assessPilotRelease(evidence());
    expect(result).toMatchObject({ ready: true, level: "ready", blockers: [] });
  });

  it("blocks a mismatched or unsuccessful release commit", () => {
    expect(
      assessPilotRelease(
        evidence({
          commit: {
            expectedSha: SHA,
            deployedSha: "b".repeat(40),
            ciHeadSha: SHA,
            ciConclusion: "success",
          },
        }),
      ).blockers.map((item) => item.id),
    ).toContain("deployment-commit");
    expect(
      assessPilotRelease(
        evidence({
          commit: {
            expectedSha: SHA,
            deployedSha: SHA,
            ciHeadSha: "b".repeat(40),
            ciConclusion: "pending",
          },
        }),
      ).blockers.map((item) => item.id),
    ).toEqual(expect.arrayContaining(["ci-conclusion", "ci-head"]));
  });

  it("does not accept a migration digest or local fixture as the isolated rehearsal", () => {
    const ids = assessPilotRelease(
      evidence({
        schema: {
          requiredMigration: "0089_tenant_trust.sql",
          applied: false,
          isolatedRehearsalPassed: false,
        },
      }),
    ).blockers.map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining(["schema-migration", "schema-rehearsal"]));
  });

  it("keeps capture, database restore and storage restore independent", () => {
    const ids = assessPilotRelease(
      evidence({
        recovery: {
          captureFresh: true,
          capturePassed: true,
          databaseRestoreFresh: false,
          databaseRestorePassed: true,
          storageRestoreFresh: true,
          storageRestorePassed: false,
        },
      }),
    ).blockers.map((item) => item.id);
    expect(ids).toEqual(
      expect.arrayContaining(["database-restore-fresh", "storage-restore-passed"]),
    );
    expect(ids).not.toContain("capture-passed");
  });

  it("requires the operator-owned provider and policy decisions", () => {
    const ids = assessPilotRelease(
      evidence({
        providers: {
          emailApproved: false,
          emailVerified: false,
          pagerDestinationApproved: false,
          pagerCredentialApproved: false,
          pagerRotaApproved: false,
          documentUploadsEnabled: false,
          scannerApproved: false,
          scannerVerified: false,
          quarantinedUntilScannerApproved: false,
        },
        policy: {
          retentionApproved: false,
          recoveryTargetsApproved: false,
          dataProcessingApproved: false,
          incidentOwnerNamed: false,
        },
      }),
    ).blockers;
    expect(ids.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "email-approved",
        "email-verified",
        "pager-destination",
        "pager-credential",
        "pager-rota",
        "scanner-quarantine",
        "retention-policy",
        "recovery-targets",
        "data-processing",
        "incident-owner",
      ]),
    );
    expect(ids.every((item) => item.severity === "critical")).toBe(true);
  });

  it("permits an email-first pilot only while uploads remain quarantined", () => {
    const disabled = assessPilotRelease(evidence());
    expect(disabled.ready).toBe(true);
    const unsafe = assessPilotRelease(
      evidence({
        providers: {
          ...evidence().providers,
          documentUploadsEnabled: true,
        },
      }),
    );
    expect(unsafe.blockers.map((item) => item.id)).toEqual(
      expect.arrayContaining(["scanner-approved", "scanner-verified"]),
    );
  });

  it("blocks any active or queued customer reminder", () => {
    const ids = assessPilotRelease(
      evidence({
        operations: {
          activeCompanyReminders: 1,
          scheduledCustomerReminders: 2,
        },
      }),
    ).blockers.map((item) => item.id);
    expect(ids).toEqual(["company-reminders", "customer-reminder-queue"]);
  });

  it("fails closed on malformed evidence without returning exception details", () => {
    const result = assessPilotRelease({ secret: "not-valid" });
    expect(result.ready).toBe(false);
    expect(result.level).toBe("blocked");
    expect(result.blockers).toEqual([
      expect.objectContaining({ id: "evidence-invalid", severity: "critical" }),
    ]);
    expect(JSON.stringify(result)).not.toContain("not-valid");
  });
});
