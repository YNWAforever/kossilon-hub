import { describe, expect, it } from "vitest";
import { assessPilotRelease, type PilotReleaseEvidence } from "./release-readiness";

const SHA = "a".repeat(40);
function evidence(overrides: Partial<PilotReleaseEvidence> = {}): PilotReleaseEvidence {
  return {
    commit: {
      expectedSha: SHA,
      deployedSha: SHA,
      deployedAttestation: "build-embedded",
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
            deployedAttestation: "vercel-git",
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
            deployedAttestation: "vercel-git-and-build",
            ciHeadSha: "b".repeat(40),
            ciConclusion: "pending",
          },
        }),
      ).blockers.map((item) => item.id),
    ).toEqual(expect.arrayContaining(["ci-conclusion", "ci-head"]));
  });

  it("requires a trusted runtime attestation even when the reported SHA matches", () => {
    for (const deployedAttestation of ["missing", "conflict"] as const) {
      expect(
        assessPilotRelease(
          evidence({
            commit: {
              ...evidence().commit,
              deployedAttestation,
            },
          }),
        ).blockers.map((item) => item.id),
      ).toContain("deployment-commit");
    }
    for (const deployedAttestation of [
      "vercel-git",
      "build-embedded",
      "vercel-git-and-build",
    ] as const) {
      expect(
        assessPilotRelease(
          evidence({
            commit: {
              ...evidence().commit,
              deployedAttestation,
            },
          }),
        ).ready,
      ).toBe(true);
    }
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

  it("requires the explicit email-first pilot profile and rejects broader runtime permissions", () => {
    const invalidProfiles: PilotReleaseEvidence["operatingProfile"][] = [
      {
        id: "standard",
        valid: true,
        allows: {
          outboundClientChannels: ["email", "whatsapp", "in_app"],
          automaticReminderSweeps: true,
          documentUploadIntake: "allowed",
          documentScanRelease: true,
        },
      },
      {
        id: "locked",
        valid: false,
        allows: {
          outboundClientChannels: [],
          automaticReminderSweeps: false,
          documentUploadIntake: "disabled",
          documentScanRelease: false,
        },
      },
    ];
    for (const operatingProfile of invalidProfiles) {
      expect(
        assessPilotRelease(evidence({ operatingProfile })).blockers.map((item) => item.id),
      ).toContain("operating-profile");
    }
    const widened = evidence({
      providers: { ...evidence().providers, documentUploadsEnabled: true },
      operatingProfile: {
        ...evidence().operatingProfile,
        allows: {
          ...evidence().operatingProfile.allows,
          outboundClientChannels: ["email", "whatsapp"],
          automaticReminderSweeps: true,
          documentUploadIntake: "allowed",
          documentScanRelease: true,
        },
      },
    });
    expect(assessPilotRelease(widened).blockers.map((item) => item.id)).toEqual(
      expect.arrayContaining([
        "operating-profile-controls",
        "scanner-approved",
        "scanner-verified",
      ]),
    );
    const conflictingProfile = evidence({
      operatingProfile: {
        ...evidence().operatingProfile,
        allows: { ...evidence().operatingProfile.allows, documentScanRelease: true },
      },
    });
    expect(assessPilotRelease(conflictingProfile).blockers.map((item) => item.id)).toEqual(
      expect.arrayContaining(["operating-profile-controls", "profile-document-conflict"]),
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
