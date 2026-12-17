import { describe, expect, it } from "vitest";
import { EMAIL_FIRST_PILOT_PROFILE } from "@/features/runtime/operating-profile";
import { senderFingerprint } from "@/server/email-activation-runtime";
import {
  DISABLED_EMAIL_ACTIVATION,
  emailStageFromEnv,
  resolveEmailActivation,
  type EmailApproval,
} from "./email-activation";

const now = new Date("2026-12-16T03:00:00.000Z");
const workspace = "11111111-1111-4111-8111-111111111111";
const approval: EmailApproval = {
  id: "22222222-2222-4222-8222-222222222222",
  workspaceId: workspace,
  capability: "email_delivery",
  maxStage: "pilot_recipients",
  environment: "preview",
  providerFingerprint: "a".repeat(64),
  allowedRecipients: ["Approved@Example.invalid", "approved@example.invalid"],
  approvedAt: "2026-12-16T01:00:00.000Z",
  expiresAt: "2026-12-17T01:00:00.000Z",
  revokedAt: null,
};
function resolve(overrides: Partial<Parameters<typeof resolveEmailActivation>[0]> = {}) {
  return resolveEmailActivation({
    profile: EMAIL_FIRST_PILOT_PROFILE,
    requestedStage: "isolated_provider",
    environment: "preview",
    workspaceId: workspace,
    providerFingerprint: "a".repeat(64),
    approval,
    now,
    ...overrides,
  });
}

describe("email activation stages", () => {
  it("parses only explicit known stages and defaults to disabled", () => {
    expect(emailStageFromEnv({})).toBe("disabled");
    expect(emailStageFromEnv({ KOSSILON_EMAIL_STAGE: "simulated" })).toBe("simulated");
    expect(emailStageFromEnv({ KOSSILON_EMAIL_STAGE: " PILOT_RECIPIENTS " })).toBe(
      "pilot_recipients",
    );
    for (const invalid of ["live", "production", "simulate", "isolated_vendor"]) {
      expect(emailStageFromEnv({ KOSSILON_EMAIL_STAGE: invalid })).toBe("disabled");
    }
  });

  it("requires an active approval bound to the workspace and environment", () => {
    expect(resolve()).toMatchObject({
      stage: "isolated_provider",
      approvalId: approval.id,
      allowedRecipients: ["approved@example.invalid"],
      reason: "approved-isolated",
    });
    expect(resolve({ approval: null })).toEqual({
      stage: "disabled",
      approvalId: null,
      allowedRecipients: [],
      reason: "no-approval",
    });
    expect(resolve({ workspaceId: "33333333-3333-4333-8333-333333333333" }).reason).toBe(
      "approval-mismatch",
    );
    expect(resolve({ environment: "production" }).reason).toBe("approval-mismatch");
    expect(resolve({ approval: { ...approval, revokedAt: now.toISOString() } }).reason).toBe(
      "approval-revoked",
    );
    expect(resolve({ now: new Date("2026-12-15T00:00:00.000Z") }).reason).toBe(
      "approval-not-yet-valid",
    );
    expect(resolve({ now: new Date("2026-12-17T01:00:00.000Z") }).reason).toBe("approval-expired");
  });

  it("checks the mock sender fingerprint and never exceeds the approved stage", () => {
    expect(resolve({ requestedStage: "simulated" })).toMatchObject({
      stage: "simulated",
      allowedRecipients: [],
      reason: "approved-simulated",
    });
    expect(
      resolve({ approval: { ...approval, maxStage: "simulated", allowedRecipients: [] } }),
    ).toMatchObject({ stage: "simulated", reason: "approved-simulated" });
    expect(
      resolve({
        requestedStage: "pilot_recipients",
        approval: { ...approval, maxStage: "simulated", allowedRecipients: [] },
      }).stage,
    ).toBe("simulated");
    expect(resolve({ requestedStage: "pilot_recipients" }).reason).toBe("approved-pilot");
  });

  it("refuses simulated provider stages with a mismatched fingerprint, malformed scope or empty allowlist", () => {
    expect(resolve({ providerFingerprint: "b".repeat(64) }).reason).toBe("provider-mismatch");
    expect(resolve({ providerFingerprint: null }).reason).toBe("provider-mismatch");
    expect(resolve({ approval: { ...approval, allowedRecipients: [] } }).reason).toBe(
      "invalid-approval",
    );
    expect(resolve({ approval: { ...approval, allowedRecipients: ["not-an-email"] } }).reason).toBe(
      "invalid-approval",
    );
    expect(resolve({ requestedStage: "disabled" })).toEqual(DISABLED_EMAIL_ACTIVATION);
  });

  it("never grants a production, malformed, misbound or real-address rehearsal", () => {
    expect(
      resolve({ environment: "production", approval: { ...approval, environment: "production" } })
        .stage,
    ).toBe("disabled");
    for (const patch of [
      { maxStage: "other" },
      { maxStage: "disabled" },
      { allowedRecipients: ["someone@example.com"] },
      { id: "" },
      { allowedRecipients: null },
    ]) {
      expect(resolve({ approval: { ...approval, ...patch } as EmailApproval }).stage).toBe(
        "disabled",
      );
    }
    expect(resolve({ requestedStage: "simulated", providerFingerprint: null }).stage).toBe(
      "disabled",
    );
    expect(
      resolve({
        requestedStage: "simulated",
        profile: {
          ...EMAIL_FIRST_PILOT_PROFILE,
          allows: { ...EMAIL_FIRST_PILOT_PROFILE.allows, outboundClientChannels: [] },
        },
      }).stage,
    ).toBe("disabled");
  });
  it("derives the mock sender identity only from a reserved address, never from credentials", () => {
    expect(senderFingerprint(" NoReply@Example.invalid ")).toBe(
      "e91c003896cfdcffbb0a77772c815fdb3b96903b0c7bfe3fc6531f07daedfc15",
    );
    expect(senderFingerprint("someone@example.com")).toBeNull();
    expect(senderFingerprint("raw-private-value")).toBeNull();
  });
});
