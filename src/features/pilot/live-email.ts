import { createHash } from "node:crypto";
import { z } from "zod";
import type { OperatingProfile } from "@/features/runtime/operating-profile";
import { PRODUCT_NAME } from "@/lib/brand";

export const LIVE_EMAIL_PROVIDER = "resend" as const;
export const LIVE_INTERNAL_STAGE = "internal" as const;
export const LIVE_INTERNAL_TEMPLATE = "internal_readiness_v1" as const;
export const LIVE_EMAIL_APPROVAL_MIGRATION = "0094_pilot_live_email_readiness.sql";

const liveAddressSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .refine((value) => !value.endsWith(".invalid"), "Live email requires a real mailbox");
export type LiveEmailAddress = z.infer<typeof liveAddressSchema>;

export const liveEmailApprovalInput = z.strictObject({
  ownerUserId: z.guid(),
  recipient: liveAddressSchema,
  expiresInHours: z.int().min(1).max(24),
});
export type RecordLiveEmailApprovalInput = z.input<typeof liveEmailApprovalInput>;

export type LiveEmailConfigBlocker =
  | "stage-disabled"
  | "api-key-missing"
  | "api-key-invalid"
  | "from-missing"
  | "from-invalid"
  | "recipients-missing"
  | "recipients-invalid"
  | "reply-to-missing"
  | "reply-to-invalid"
  | "reply-to-not-approved";

export type LiveEmailProfileBlocker =
  | "profile-invalid"
  | "profile-not-pilot"
  | "messaging-paused"
  | "automatic-sweeps-enabled"
  | "scan-release-enabled"
  | "channels-widened";

export type LiveEmailBlocker = LiveEmailConfigBlocker | LiveEmailProfileBlocker;

export type ParsedLiveEmailProvider =
  | {
      configured: false;
      reason: "disabled" | "invalid-config";
      blockers: readonly LiveEmailConfigBlocker[];
    }
  | {
      configured: true;
      blockers: readonly [];
      config: {
        provider: typeof LIVE_EMAIL_PROVIDER;
        apiKey: string;
        fromAddress: LiveEmailAddress;
        replyTo: LiveEmailAddress;
        recipients: readonly LiveEmailAddress[];
        fingerprint: string;
      };
    };

export type LiveEmailReadiness =
  | {
      configured: false;
      reason: "disabled" | "invalid-config" | "profile-locked";
      provider: typeof LIVE_EMAIL_PROVIDER;
      stage: "disabled" | typeof LIVE_INTERNAL_STAGE;
      fromAddress: string | null;
      replyTo: string | null;
      recipients: readonly string[];
      fingerprint: string | null;
      blockers: readonly LiveEmailBlocker[];
    }
  | {
      configured: true;
      reason: "approved-internal-only";
      provider: typeof LIVE_EMAIL_PROVIDER;
      stage: typeof LIVE_INTERNAL_STAGE;
      fromAddress: LiveEmailAddress;
      replyTo: LiveEmailAddress;
      recipients: readonly LiveEmailAddress[];
      fingerprint: string;
      blockers: readonly [];
    };

function parsedAddress(value: string | undefined): LiveEmailAddress | null {
  if (typeof value !== "string") return null;
  const parsed = liveAddressSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function liveEmailFingerprint(input: {
  apiKey: string;
  fromAddress: string;
  replyTo: string;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        "pilot-live-email:resend:v2",
        input.fromAddress.trim().toLowerCase(),
        input.replyTo.trim().toLowerCase(),
        input.apiKey,
      ]),
    )
    .digest("hex");
}

function configBlockers(env: Record<string, string | undefined>): LiveEmailConfigBlocker[] {
  const blockers: LiveEmailConfigBlocker[] = [];
  if (env.KOSSILON_LIVE_EMAIL_STAGE?.trim().toLowerCase() !== LIVE_INTERNAL_STAGE)
    blockers.push("stage-disabled");
  const apiKey = env.KOSSILON_LIVE_EMAIL_API_KEY?.trim() ?? "";
  if (!apiKey) blockers.push("api-key-missing");
  else if (apiKey.length < 16) blockers.push("api-key-invalid");
  const rawFrom = env.KOSSILON_LIVE_EMAIL_FROM?.trim() ?? "";
  if (!rawFrom) blockers.push("from-missing");
  else if (!parsedAddress(rawFrom)) blockers.push("from-invalid");
  const rawRecipients = (env.KOSSILON_LIVE_EMAIL_RECIPIENTS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const parsedRecipients = rawRecipients.map((item) => parsedAddress(item));
  if (rawRecipients.length === 0) blockers.push("recipients-missing");
  else if (rawRecipients.length > 5 || parsedRecipients.some((item) => item === null))
    blockers.push("recipients-invalid");
  const rawReplyTo = env.KOSSILON_LIVE_EMAIL_REPLY_TO?.trim() ?? "";
  const replyTo = parsedAddress(rawReplyTo);
  if (!rawReplyTo) blockers.push("reply-to-missing");
  else if (!replyTo) blockers.push("reply-to-invalid");
  else if (!parsedRecipients.includes(replyTo)) blockers.push("reply-to-not-approved");
  return blockers;
}

export function liveEmailProfileBlockers(profile: OperatingProfile): LiveEmailProfileBlocker[] {
  if (!profile.valid) return ["profile-invalid"];
  if (profile.id !== "email-first-pilot") return ["profile-not-pilot"];
  const blockers: LiveEmailProfileBlocker[] = [];
  if (!profile.allows.outboundClientChannels.includes("email")) blockers.push("messaging-paused");
  if (profile.allows.outboundClientChannels.some((channel) => channel !== "email"))
    blockers.push("channels-widened");
  if (profile.allows.automaticReminderSweeps) blockers.push("automatic-sweeps-enabled");
  if (profile.allows.documentScanRelease) blockers.push("scan-release-enabled");
  return blockers;
}

/**
 * An explicit separate lane for approved internal readiness mail. It deliberately
 * does not read RESEND_API_KEY/EMAIL_FROM used by customer notification paths.
 */
export function parseLiveEmailProvider(
  env: Record<string, string | undefined>,
): ParsedLiveEmailProvider {
  const blockers = configBlockers(env);
  if (blockers.length > 0)
    return {
      configured: false,
      reason: blockers.includes("stage-disabled") ? "disabled" : "invalid-config",
      blockers,
    };
  const apiKey = env.KOSSILON_LIVE_EMAIL_API_KEY?.trim() ?? "";
  const fromAddress = parsedAddress(env.KOSSILON_LIVE_EMAIL_FROM)!;
  const replyTo = parsedAddress(env.KOSSILON_LIVE_EMAIL_REPLY_TO)!;
  const recipients = [
    ...new Set(
      env
        .KOSSILON_LIVE_EMAIL_RECIPIENTS!.split(",")
        .map((item) => parsedAddress(item))
        .filter((item): item is LiveEmailAddress => item !== null),
    ),
  ];
  return {
    configured: true,
    blockers: [],
    config: {
      provider: LIVE_EMAIL_PROVIDER,
      apiKey,
      fromAddress,
      replyTo,
      recipients,
      fingerprint: liveEmailFingerprint({ apiKey, fromAddress, replyTo }),
    },
  };
}

export function publicLiveEmailReadiness(
  provider: ReturnType<typeof parseLiveEmailProvider>,
  profile: OperatingProfile,
): LiveEmailReadiness {
  if (!provider.configured) {
    return {
      configured: false,
      reason: provider.reason,
      provider: LIVE_EMAIL_PROVIDER,
      stage: "disabled",
      fromAddress: null,
      replyTo: null,
      recipients: [],
      fingerprint: null,
      blockers: [...provider.blockers, ...liveEmailProfileBlockers(profile)],
    };
  }
  const { config } = provider;
  const profileBlockers = liveEmailProfileBlockers(profile);
  if (profileBlockers.length > 0) {
    return {
      configured: false,
      reason: "profile-locked",
      provider: LIVE_EMAIL_PROVIDER,
      stage: "disabled",
      fromAddress: config.fromAddress,
      replyTo: config.replyTo,
      recipients: [...config.recipients],
      fingerprint: null,
      blockers: profileBlockers,
    };
  }
  return {
    configured: true,
    reason: "approved-internal-only",
    provider: LIVE_EMAIL_PROVIDER,
    stage: LIVE_INTERNAL_STAGE,
    fromAddress: config.fromAddress,
    replyTo: config.replyTo,
    recipients: [...config.recipients],
    fingerprint: config.fingerprint,
    blockers: [],
  };
}

export function buildInternalReadinessEmail(input: { reference: string }): {
  subject: string;
  text: string;
} {
  return {
    subject: `[${PRODUCT_NAME}] Internal live-email readiness check`,
    text: [
      `This is an internal live-email readiness check from the protected ${PRODUCT_NAME} staging environment.`,
      "It is not a client notice and not a filing reminder.",
      "No action is required.",
      "",
      `Reference: ${input.reference}`,
    ].join("\n"),
  };
}

export type LiveDeliveryStatus =
  | "accepted"
  | "delivered"
  | "bounced"
  | "complained"
  | "suppressed"
  | "failed";

export function mapResendDeliveryEvent(event: unknown): LiveDeliveryStatus | null {
  if (typeof event !== "string") return null;
  switch (event.trim().toLowerCase()) {
    case "sent":
    case "queued":
    case "scheduled":
    case "delivery_delayed":
      return "accepted";
    case "delivered":
      return "delivered";
    case "bounced":
      return "bounced";
    case "complained":
      return "complained";
    case "suppressed":
      return "suppressed";
    case "failed":
      return "failed";
    default:
      return null;
  }
}
