import { z } from "zod";
import type { OperatingProfile } from "@/features/runtime/operating-profile";

export const REHEARSAL_STAGES = ["simulated", "isolated_provider", "pilot_recipients"] as const;
export type RehearsalStage = (typeof REHEARSAL_STAGES)[number];
export type EmailDeliveryStage = "disabled" | RehearsalStage;
export const rehearsalAddress = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .endsWith(".invalid");
const stageSchema = z.enum(REHEARSAL_STAGES);
const recipientList = z
  .array(rehearsalAddress)
  .max(5)
  .transform((items) => [...new Set(items)]);
export const approvalInput = z
  .strictObject({
    ownerUserId: z.guid(),
    maxStage: stageSchema,
    allowedRecipients: recipientList,
    expiresInHours: z.int().min(1).max(24),
  })
  .refine((data) => (data.maxStage === "simulated") === (data.allowedRecipients.length === 0));
export type RecordEmailApprovalInput = z.input<typeof approvalInput>;

export type EmailApproval = {
  id: string;
  workspaceId: string;
  capability: "email_delivery";
  maxStage: RehearsalStage;
  environment: "preview" | "production";
  providerFingerprint: string;
  allowedRecipients: readonly string[];
  approvedAt: string;
  expiresAt: string;
  revokedAt: string | null;
};
export type EmailActivation = {
  stage: EmailDeliveryStage;
  approvalId: string | null;
  allowedRecipients: readonly string[];
  reason:
    | "requested-disabled"
    | "invalid-request"
    | "limit-reached"
    | "no-approval"
    | "approval-revoked"
    | "approval-not-yet-valid"
    | "approval-expired"
    | "approval-mismatch"
    | "invalid-approval"
    | "provider-mismatch"
    | "approved-simulated"
    | "approved-isolated"
    | "approved-pilot";
};
function disabled(reason: EmailActivation["reason"]): EmailActivation {
  return { stage: "disabled", approvalId: null, allowedRecipients: [], reason };
}
export const DISABLED_EMAIL_ACTIVATION = disabled("requested-disabled");
export function emailStageFromEnv(env: Record<string, string | undefined>): EmailDeliveryStage {
  const raw = env.KOSSILON_EMAIL_STAGE?.trim().toLowerCase();
  return REHEARSAL_STAGES.find((stage) => stage === raw) ?? "disabled";
}

// This only narrows the set of synthetic scenarios. No result permits real delivery.
export function resolveEmailActivation(input: {
  profile: OperatingProfile;
  requestedStage: EmailDeliveryStage;
  environment: EmailApproval["environment"];
  workspaceId: string | null;
  providerFingerprint: string | null;
  approval: EmailApproval | null;
  now: Date;
}): EmailActivation {
  const { profile, requestedStage, approval } = input;
  if (
    input.environment !== "preview" ||
    !profile.valid ||
    profile.id !== "email-first-pilot" ||
    profile.allows.automaticReminderSweeps ||
    profile.allows.documentScanRelease
  )
    return disabled("approval-mismatch");
  if (!profile.allows.outboundClientChannels.includes("email") || requestedStage === "disabled")
    return disabled("requested-disabled");
  if (!stageSchema.safeParse(requestedStage).success) return disabled("invalid-request");
  if (!approval) return disabled("no-approval");
  if (
    approval.capability !== "email_delivery" ||
    !z.uuid().safeParse(approval.workspaceId).success ||
    approval.workspaceId !== input.workspaceId ||
    approval.environment !== input.environment
  )
    return disabled("approval-mismatch");
  if (approval.revokedAt !== null) return disabled("approval-revoked");
  if (!z.uuid().safeParse(approval.id).success || !stageSchema.safeParse(approval.maxStage).success)
    return disabled("invalid-approval");
  const approved = Date.parse(approval.approvedAt),
    expires = Date.parse(approval.expiresAt),
    now = input.now.getTime();
  if (
    ![approved, expires, now].every(Number.isFinite) ||
    expires <= approved ||
    expires - approved > 86400000
  )
    return disabled("invalid-approval");
  if (now < approved) return disabled("approval-not-yet-valid");
  if (now >= expires) return disabled("approval-expired");
  if (
    !input.providerFingerprint ||
    !/^[a-f0-9]{64}$/.test(input.providerFingerprint) ||
    input.providerFingerprint !== approval.providerFingerprint
  )
    return disabled("provider-mismatch");
  const allowed = recipientList.safeParse(approval.allowedRecipients);
  if (!allowed.success || (approval.maxStage === "simulated") !== (allowed.data.length === 0))
    return disabled("invalid-approval");
  const stage =
    REHEARSAL_STAGES[
      Math.min(
        REHEARSAL_STAGES.indexOf(requestedStage),
        REHEARSAL_STAGES.indexOf(approval.maxStage),
      )
    ];
  return {
    stage,
    approvalId: approval.id,
    allowedRecipients: stage === "simulated" ? [] : allowed.data,
    reason:
      stage === "simulated"
        ? "approved-simulated"
        : stage === "isolated_provider"
          ? "approved-isolated"
          : "approved-pilot",
  };
}
