export type OutboundClientChannel = "email" | "whatsapp" | "in_app";
export type DocumentUploadIntake = "allowed" | "quarantine-only" | "disabled";
export type OperatingProfileId = "standard" | "email-first-pilot" | "locked";
export type EmergencyPauseId =
  | "client_messaging"
  | "client_links"
  | "automatic_reminders"
  | "document_intake"
  | "staff_invitations"
  | "document_scan_release";
export type EmergencyPauses = Record<EmergencyPauseId, boolean>;

export type OperatingProfile = {
  id: OperatingProfileId;
  /** False means the configuration was invalid and every sensitive control is locked. */
  valid: boolean;
  allows: {
    /** Maximum channel scope. The pilot permits only isolated simulations. */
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
 * allowlist: only the separate email simulator is in scope, automatic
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

const EMERGENCY_ENV: Record<EmergencyPauseId, string> = {
  client_links: "KOSSILON_PAUSE_CLIENT_LINKS",
  staff_invitations: "KOSSILON_PAUSE_STAFF_INVITATIONS",
  client_messaging: "KOSSILON_PAUSE_CLIENT_MESSAGING",
  automatic_reminders: "KOSSILON_PAUSE_AUTOMATIC_REMINDERS",
  document_intake: "KOSSILON_PAUSE_DOCUMENT_INTAKE",
  document_scan_release: "KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE",
};

/** Independent fail-closed emergency switches. Explicit true-like values pause. */
export function resolveEmergencyPauses(env: Record<string, string | undefined>): EmergencyPauses {
  const read = (id: EmergencyPauseId) => {
    const raw = env[EMERGENCY_ENV[id]]?.trim().toLowerCase();
    if (!raw || raw === "0" || raw === "false" || raw === "off" || raw === "no") return false;
    return true;
  };
  return {
    client_links: read("client_links"),
    staff_invitations: read("staff_invitations"),
    client_messaging: read("client_messaging"),
    automatic_reminders: read("automatic_reminders"),
    document_intake: read("document_intake"),
    document_scan_release: read("document_scan_release"),
  };
}

function applyEmergencyPauses(
  profile: OperatingProfile,
  env: Record<string, string | undefined>,
): OperatingProfile {
  const pauses = resolveEmergencyPauses(env);
  if (!Object.values(pauses).some(Boolean)) return profile;
  return defineProfile({
    ...profile,
    allows: {
      ...profile.allows,
      outboundClientChannels: pauses.client_messaging ? [] : profile.allows.outboundClientChannels,
      automaticReminderSweeps: pauses.automatic_reminders
        ? false
        : profile.allows.automaticReminderSweeps,
      documentUploadIntake: pauses.document_intake
        ? "disabled"
        : profile.allows.documentUploadIntake,
      documentScanRelease: pauses.document_scan_release
        ? false
        : profile.allows.documentScanRelease,
    },
  });
}

/**
 * Absent or blank means the pre-existing standard behaviour. Any nonblank value
 * must match one of the two named profiles exactly after trimming and folding
 * case; there is deliberately no fuzzy or prefix matching.
 */
export function resolveOperatingProfile(
  configured: unknown,
  env: Record<string, string | undefined> = {},
): OperatingProfile {
  let profile: OperatingProfile;
  if (typeof configured !== "string" || configured.trim() === "") {
    profile = STANDARD_OPERATING_PROFILE;
  } else {
    const normalized = configured.trim().toLowerCase();
    profile =
      normalized === "standard"
        ? STANDARD_OPERATING_PROFILE
        : normalized === "email-first-pilot"
          ? EMAIL_FIRST_PILOT_PROFILE
          : LOCKED_OPERATING_PROFILE;
  }
  // A misplaced rehearsal stage must never inherit standard live delivery.
  if (env.KOSSILON_EMAIL_STAGE?.trim() && profile.id !== "email-first-pilot")
    return LOCKED_OPERATING_PROFILE;
  return applyEmergencyPauses(profile, env);
}

export function currentOperatingProfile(): OperatingProfile {
  return resolveOperatingProfile(
    typeof process === "undefined" ? undefined : process.env.KOSSILON_OPERATING_PROFILE,
    typeof process === "undefined" ? {} : process.env,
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
