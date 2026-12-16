import { describe, expect, it } from "vitest";
import { createStaffInvitationSchema, invitationStatus } from "./invitations";
import { approvalInput } from "@/features/pilot/email-activation";

describe("rehearsal inputs", () => {
  it("accepts existing team and staff identifiers from the seeded roster", () => {
    const teamId = "10000000-0000-0000-0000-000000000001";
    const ownerUserId = "20000000-0000-0000-0000-000000000002";
    expect(
      createStaffInvitationSchema.safeParse({
        email: "sample@example.invalid",
        displayName: "Sample",
        role: "Staff",
        teamId,
      }).success,
    ).toBe(true);
    expect(
      approvalInput.safeParse({
        ownerUserId,
        maxStage: "simulated",
        allowedRecipients: [],
        expiresInHours: 1,
      }).success,
    ).toBe(true);
  });
  it("refuses real addresses, client roles, stale scope overrides and unbounded approvals", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    const input = {
      email: "sample@example.invalid",
      displayName: "Paper Sample",
      role: "Manager",
      teamId: id,
    };
    expect(createStaffInvitationSchema.parse(input).expiresInHours).toBe(24);
    for (const changes of [
      { email: "person@example.org" },
      { teamId: null },
      { role: "Client" },
      { expiresInHours: 73 },
      { emailVerified: true },
      { token: "extra" },
    ]) {
      expect(createStaffInvitationSchema.safeParse({ ...input, ...changes }).success).toBe(false);
    }
    const grant = {
      ownerUserId: id,
      maxStage: "pilot_recipients",
      expiresInHours: 1,
      allowedRecipients: ["a@example.invalid"],
    };
    expect(approvalInput.safeParse(grant).success).toBe(true);
    for (const changes of [
      { workspaceId: id },
      { providerFingerprint: "a".repeat(64) },
      { environment: "production" },
      { allowedRecipients: [] },
      { allowedRecipients: Array(6).fill("a@example.invalid") },
      { expiresInHours: 25 },
    ]) {
      expect(approvalInput.safeParse({ ...grant, ...changes }).success).toBe(false);
    }
  });
  it("displays expiry at the exact millisecond and treats invalid expiry as closed", () => {
    const now = new Date("2026-12-16T12:00:00.500Z");
    const state = { acceptedAt: null, revokedAt: null, expiresAt: now };
    expect(invitationStatus(state, now)).toBe("expired");
    expect(invitationStatus({ ...state, expiresAt: new Date(now.getTime() + 1) }, now)).toBe(
      "open",
    );
    expect(invitationStatus({ ...state, expiresAt: "invalid" }, now)).toBe("expired");
  });
});
