import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { rehearsalAddress } from "@/features/pilot/email-activation";

export const INVITATION_TTL_HOURS = 72;
export const INVITATION_ROLES = ["Admin", "Manager", "Staff"] as const;

export const createStaffInvitationSchema = z
  .strictObject({
    email: rehearsalAddress,
    displayName: z.string().trim().min(1).max(120),
    role: z.enum(INVITATION_ROLES),
    teamId: z.guid().nullable().optional(),
    expiresInHours: z.int().min(1).max(INVITATION_TTL_HOURS).default(24),
  })
  .superRefine((value, context) => {
    if (value.role !== "Admin" && !value.teamId) {
      context.addIssue({
        code: "custom",
        path: ["teamId"],
        message: "Team is required for this role.",
      });
    }
  });

export type CreateStaffInvitation = z.input<typeof createStaffInvitationSchema>;
export type InvitationDisplayStatus = "open" | "expired" | "accepted" | "revoked";

export function invitationStatus(
  input: {
    expiresAt: string | Date;
    acceptedAt: string | Date | null;
    revokedAt: string | Date | null;
  },
  now: Date,
): InvitationDisplayStatus {
  if (input.acceptedAt) return "accepted";
  if (input.revokedAt) return "revoked";
  return new Date(input.expiresAt).getTime() > now.getTime() ? "open" : "expired";
}

export function createInvitationToken(): string {
  return randomBytes(32).toString("base64url");
}

export function invitationTokenHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function validInvitationToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(token);
}
