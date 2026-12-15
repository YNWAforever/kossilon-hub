export type OutboundClientChannel = "email" | "whatsapp" | "in_app";
export type DocumentUploadIntake = "allowed" | "quarantine-only" | "disabled";
export type OperatingProfileId = "standard" | "email-first-pilot" | "locked";

export type OperatingProfile = {
  id: OperatingProfileId;
  /** False means the configuration was invalid and every sensitive control is locked. */
  valid: boolean;
  allows: {
    /** Channels that may enter and leave the customer notification outbox. */
    outboundClientChannels: readonly OutboundClientChannel[];
    /** Whether scheduled reminder sweeps may enqueue new automatic reminders. */
    automaticReminderSweeps: boolean;
    /** Whether new document bytes may be received, and where they must stay. */
    documentUploadIntake: DocumentUploadIntake;
    /** Whether a scanner verdict may make a newly uploaded document available. */
    documentScanRelease: boolean;
  };
};

function defineProfile(profile: OperatingProfile): OperatingProfile {
  return Object.freeze({
    ...profile,
    allows: Object.freeze({
      ...profile.allows,
      outboundClientChannels: Object.freeze([...profile.allows.outboundClientChannels]),
    }),
  });
}

export const STANDARD_OPERATING_PROFILE = defineProfile({
  id: "standard",
  valid: true,
  allows: {
    outboundClientChannels: ["email", "whatsapp", "in_app"],
    automaticReminderSweeps: true,
    documentUploadIntake: "allowed",
    documentScanRelease: true,
  },
});

/**
 * Initial email-first pilot. Bindings may exist, but they do not expand this
 * allowlist: only email outbox rows may be queued or claimed, automatic
 * reminder sweeps stay paused, and uploaded bytes may enter quarantine only.
 */
export const EMAIL_FIRST_PILOT_PROFILE = defineProfile({
  id: "email-first-pilot",
  valid: true,
  allows: {
    outboundClientChannels: ["email"],
    automaticReminderSweeps: false,
    documentUploadIntake: "quarantine-only",
    documentScanRelease: false,
  },
});

/**
 * Present-but-unrecognised configuration is an operator error. Falling back to
 * the standard profile would silently enable channels the operator was trying
 * to constrain, so all sensitive actions lock instead. The raw value is never
 * retained or reflected in an error or API response.
 */
export const LOCKED_OPERATING_PROFILE = defineProfile({
  id: "locked",
  valid: false,
  allows: {
    outboundClientChannels: [],
    automaticReminderSweeps: false,
    documentUploadIntake: "disabled",
    documentScanRelease: false,
  },
});

/**
 * Absent or blank means the pre-existing standard behaviour. Any nonblank value
 * must match one of the two named profiles exactly after trimming and folding
 * case; there is deliberately no fuzzy or prefix matching.
 */
export function resolveOperatingProfile(configured: unknown): OperatingProfile {
  if (typeof configured !== "string" || configured.trim() === "") {
    return STANDARD_OPERATING_PROFILE;
  }
  const normalized = configured.trim().toLowerCase();
  if (normalized === "standard") return STANDARD_OPERATING_PROFILE;
  if (normalized === "email-first-pilot") return EMAIL_FIRST_PILOT_PROFILE;
  return LOCKED_OPERATING_PROFILE;
}

export function currentOperatingProfile(): OperatingProfile {
  return resolveOperatingProfile(
    typeof process === "undefined" ? undefined : process.env.KOSSILON_OPERATING_PROFILE,
  );
}

/**
 * Scheduled milestone reminders are automatic. The explicit manual follow-up
 * type is a person's action and is not classified as automatic here.
 */
export function isAutomaticReminderNotification(notificationType: string): boolean {
  return (
    (notificationType.startsWith("annual_return_reminder_") ||
      notificationType.startsWith("service_subscription_reminder_")) &&
    !notificationType.endsWith("_manual")
  );
}
