import { useCallback, useEffect, useState } from "react";

import { currentDataMode, type DataMode } from "@/features/runtime/data-mode";

type Capabilities = Record<string, boolean>;

export type CapabilityRow = {
  id: string;
  configured: boolean;
  missing: readonly string[];
};

export type CapabilityAuthMethods = {
  password: boolean;
  magicLink: boolean;
  google: boolean;
};

export type CapabilitySecurity = {
  cspMode: "off" | "report-only" | "enforce";
  authMethods: CapabilityAuthMethods | null;
};

export type RuntimeOperatingProfile = {
  id: "standard" | "email-first-pilot" | "locked";
  valid: boolean;
  allows: {
    outboundClientChannels: readonly ("email" | "whatsapp" | "in_app")[];
    automaticReminderSweeps: boolean;
    documentUploadIntake: "allowed" | "quarantine-only" | "disabled";
    documentScanRelease: boolean;
  };
};

const KNOWN_OPERATING_PROFILES: readonly RuntimeOperatingProfile[] = [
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
    id: "email-first-pilot",
    valid: true,
    allows: {
      outboundClientChannels: ["email"],
      automaticReminderSweeps: false,
      documentUploadIntake: "quarantine-only",
      documentScanRelease: false,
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

/**
 * Parses only a complete report matching one of the server's known profiles.
 * A partial or drifted response is shown as unknown, never upgraded in the UI.
 */
export function parseOperatingProfile(value: unknown): RuntimeOperatingProfile | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const allows = raw.allows;
  if (!allows || typeof allows !== "object") return null;
  const a = allows as Record<string, unknown>;
  const rawChannels = a.outboundClientChannels;
  if (typeof raw.valid !== "boolean" || !Array.isArray(rawChannels)) return null;
  if (!rawChannels.every((channel): channel is string => typeof channel === "string")) {
    return null;
  }
  if (
    typeof a.automaticReminderSweeps !== "boolean" ||
    typeof a.documentScanRelease !== "boolean" ||
    typeof a.documentUploadIntake !== "string"
  ) {
    return null;
  }
  const candidate = KNOWN_OPERATING_PROFILES.find(
    (profile) =>
      profile.id === raw.id &&
      profile.valid === raw.valid &&
      (!a.automaticReminderSweeps || profile.allows.automaticReminderSweeps) &&
      (a.documentUploadIntake === "disabled" ||
        profile.allows.documentUploadIntake === a.documentUploadIntake) &&
      (!a.documentScanRelease || profile.allows.documentScanRelease) &&
      (rawChannels.length === 0 ||
        (rawChannels.length === profile.allows.outboundClientChannels.length &&
          rawChannels.every(
            (channel, index) => channel === profile.allows.outboundClientChannels[index],
          ))),
  );
  if (!candidate) return null;
  return {
    ...candidate,
    allows: {
      automaticReminderSweeps: a.automaticReminderSweeps,
      documentScanRelease: a.documentScanRelease,
      documentUploadIntake:
        a.documentUploadIntake === "disabled" ? "disabled" : candidate.allows.documentUploadIntake,
      outboundClientChannels: rawChannels.length
        ? [...candidate.allows.outboundClientChannels]
        : [],
    },
  };
}

export const WHATSAPP_NAV_PATHS = ["/whatsapp", "/whatsapp/automation"] as const;

/**
 * Sidebar/drawer items that must not look available. In production, WhatsApp is
 * hidden until `/api/capabilities` says its WOZTELL bindings exist; in the
 * fixture demo the feature is intentionally visible (read-only fixtures).
 */
export function hiddenNavPaths(input: {
  dataMode: DataMode;
  configured: Capabilities;
}): ReadonlySet<string> {
  if (input.dataMode !== "production") return new Set();
  if (input.configured.whatsapp === true) return new Set();
  return new Set(WHATSAPP_NAV_PATHS);
}

/** The route-level gate: only hide once the capability report has loaded. */
export function isWhatsAppCapabilityUnavailable(input: {
  dataMode: DataMode;
  loaded: boolean;
  configured: Capabilities;
}): boolean {
  return input.dataMode === "production" && input.loaded && input.configured.whatsapp !== true;
}

let capabilityPromise: Promise<{
  configured: Capabilities;
  rows: CapabilityRow[];
  security: CapabilitySecurity | null;
  operatingProfile: RuntimeOperatingProfile | null;
}> | null = null;

async function loadCapabilities(): Promise<{
  configured: Capabilities;
  rows: CapabilityRow[];
  security: CapabilitySecurity | null;
  operatingProfile: RuntimeOperatingProfile | null;
}> {
  const response = await fetch("/api/capabilities", {
    headers: { accept: "application/json" },
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`capabilities unavailable: ${response.status}`);
  const body = (await response.json()) as {
    capabilities?: { id?: string; configured?: boolean; missing?: unknown }[];
    security?: { cspMode?: unknown; authMethods?: unknown };
    operatingProfile?: unknown;
  };
  const rows = (body.capabilities ?? []).flatMap((capability) =>
    capability.id
      ? [
          {
            id: capability.id,
            configured: capability.configured === true,
            missing: Array.isArray(capability.missing)
              ? capability.missing.filter((item): item is string => typeof item === "string")
              : [],
          },
        ]
      : [],
  );
  const mode = body.security?.cspMode;
  const rawMethods = body.security?.authMethods;
  const authMethods: CapabilityAuthMethods | null =
    rawMethods && typeof rawMethods === "object"
      ? {
          password: (rawMethods as Record<string, unknown>).password === true,
          magicLink: (rawMethods as Record<string, unknown>).magicLink === true,
          google: (rawMethods as Record<string, unknown>).google === true,
        }
      : null;
  const security: CapabilitySecurity | null =
    mode === "enforce" || mode === "report-only" || mode === "off"
      ? { cspMode: mode, authMethods }
      : null;
  const operatingProfile = parseOperatingProfile(body.operatingProfile);
  const configured = Object.fromEntries(rows.map((row) => [row.id, row.configured]));
  // Navigation reports what this deployment may use, not merely which secret
  // exists. Rows above stay raw so the setup panel can still show bound names.
  if (!operatingProfile?.allows.outboundClientChannels.includes("whatsapp")) {
    configured.whatsapp = false;
  }
  return { configured, rows, security, operatingProfile };
}

/**
 * Read-only capability report for UI honesty. Cached for the session; a failed
 * fetch returns an empty report (callers treat unknown as not configured).
 */
export function useRuntimeCapabilities(): {
  loaded: boolean;
  configured: Capabilities;
  rows: CapabilityRow[];
  security: CapabilitySecurity | null;
  operatingProfile: RuntimeOperatingProfile | null;
  dataMode: DataMode;
  refresh: () => void;
} {
  const dataMode = currentDataMode();
  const [reloadToken, setReloadToken] = useState(0);
  const [state, setState] = useState<{
    loaded: boolean;
    configured: Capabilities;
    rows: CapabilityRow[];
    security: CapabilitySecurity | null;
    operatingProfile: RuntimeOperatingProfile | null;
  }>({
    loaded: dataMode !== "production",
    configured: {},
    rows: [],
    security: null,
    operatingProfile: null,
  });

  const refresh = useCallback(() => {
    capabilityPromise = null;
    setState({ loaded: false, configured: {}, rows: [], security: null, operatingProfile: null });
    setReloadToken((token) => token + 1);
  }, []);

  useEffect(() => {
    if (dataMode !== "production") {
      setState({ loaded: true, configured: {}, rows: [], security: null, operatingProfile: null });
      return;
    }
    let cancelled = false;
    capabilityPromise ??= loadCapabilities().catch(() => {
      // Allow a later mount to retry after a transient failure.
      capabilityPromise = null;
      return { configured: {}, rows: [], security: null, operatingProfile: null };
    });
    void capabilityPromise.then((report) => {
      if (!cancelled) setState({ loaded: true, ...report });
    });
    return () => {
      cancelled = true;
    };
  }, [dataMode, reloadToken]);

  return { ...state, dataMode, refresh };
}
