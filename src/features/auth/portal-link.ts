/**
 * The protected link a client receives in an automated reminder email.
 *
 * The link points at the CLIENT PORTAL FILING, not at a token that bypasses
 * authentication. Clicking it while signed out runs the normal route guard,
 * which redirects to `/login?redirect=<portal filing>`; the destination is then
 * carried through the magic-link callback (see `magicLinkCallback` and
 * `peekRedirectPath` in `route-guard.ts`) and restored after sign-in. The
 * filing itself is authorised against `client_company_memberships` inside
 * `getClientPortalCase`, so possession of the URL is not authorisation.
 *
 * The scheduler builds this URL outside a request, so it cannot read
 * `window.location.origin`. Origin is resolved from two bindings, in order:
 *
 *   1. `APP_BASE_URL` — the explicit deployment origin. It must be an https
 *      origin and nothing else: credentials, a path, a query string or a
 *      fragment are rejected rather than silently trimmed. A trailing `/` is
 *      accepted because `URL.origin` normalises it away.
 *   2. `VERCEL_PROJECT_PRODUCTION_URL` — Vercel's STABLE project domain, used
 *      only when `VERCEL_ENV === "production"`. Vercel system variables are
 *      bare hostnames, so only that shape is accepted here; a scheme, path or
 *      query in the value is rejected. Preview deployments get a per-deployment
 *      hostname that must never reach a client email, so the preview arm is
 *      refused even though the variable exists there too.
 *
 * A missing or invalid origin is surfaced as a named reason and mapped to the
 * previewable skip reason `no_portal_origin`: the pilot holds the reminder
 * (rather than sending one the client cannot act on) and the read-only preview
 * shows why it was held.
 */

export const APP_BASE_URL_ENV = "APP_BASE_URL";
export const VERCEL_PRODUCTION_HOST_ENV = "VERCEL_PROJECT_PRODUCTION_URL";
export const VERCEL_ENV_ENV = "VERCEL_ENV";

/** The route a client opens to read their filing and submit documents. */
export const CLIENT_PORTAL_PATH = "/portal";

/** Preview/receipt skip reason when no usable portal origin exists. */
export const NO_PORTAL_ORIGIN_SKIP_REASON = "no_portal_origin" as const;

type Env = Record<string, string | undefined>;

function serverEnv(): Env {
  return typeof process === "undefined" ? {} : process.env;
}

/** Named reasons a reminder can be held back because it has no usable link. */
export type PortalOriginFailure = "missing_origin" | "invalid_origin";

export type PortalOriginSource = typeof APP_BASE_URL_ENV | typeof VERCEL_PRODUCTION_HOST_ENV;

export type PortalOriginResolution =
  | { origin: string; source: PortalOriginSource }
  | { origin: null; reason: PortalOriginFailure };

export type PortalLinkResolution =
  | { url: string; origin: string; source: PortalOriginSource }
  | { url: null; reason: PortalOriginFailure; skipReason: typeof NO_PORTAL_ORIGIN_SKIP_REASON };

/** Explicit origin: scheme + host (+ optional port) only. */
function parseExplicitHttpsOrigin(value: string): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  // Any path other than the root, or a query/fragment, means the operator
  // configured a URL, not an origin. Refuse rather than trim silently.
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (url.search || url.hash) return null;
  return url.origin;
}

/** Vercel system variables are bare project hostnames, never URLs. */
function parseVercelHostname(value: string): string | null {
  const trimmed = value.trim();
  if (!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d+)?$/i.test(trimmed)) return null;
  try {
    const url = new URL(`https://${trimmed}`);
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * Resolve the configured app origin, or say why it cannot be used.
 *
 * https-only on purpose: a reminder email leaves the building, and an http
 * link would train clients to ignore the scheme of a sign-in surface.
 */
export function resolvePortalOrigin(env: Env = serverEnv()): PortalOriginResolution {
  const explicit = env[APP_BASE_URL_ENV];
  if (explicit?.trim()) {
    const origin = parseExplicitHttpsOrigin(explicit);
    return origin
      ? { origin, source: APP_BASE_URL_ENV }
      : { origin: null, reason: "invalid_origin" };
  }

  if (env[VERCEL_ENV_ENV] === "production") {
    const host = env[VERCEL_PRODUCTION_HOST_ENV];
    if (host?.trim()) {
      const origin = parseVercelHostname(host);
      return origin
        ? { origin, source: VERCEL_PRODUCTION_HOST_ENV }
        : { origin: null, reason: "invalid_origin" };
    }
  }

  return { origin: null, reason: "missing_origin" };
}

/** Back-compat convenience: the origin alone, or `null`. */
export function appBaseUrl(env: Env = serverEnv()): string | null {
  const resolved = resolvePortalOrigin(env);
  return resolved.origin;
}

/** Same-origin path for one filing in the client portal. */
export function clientPortalFilingPath(caseId: string): string {
  return `${CLIENT_PORTAL_PATH}?caseId=${encodeURIComponent(caseId)}`;
}

/**
 * Absolute, sign-in-gated link for an automated reminder email, with the reason
 * when it cannot be built. Callers should hold the send and surface
 * `NO_PORTAL_ORIGIN_SKIP_REASON` in the preview rather than substitute a
 * localhost, preview or relative URL.
 */
export function resolveClientPortalFilingUrl(
  caseId: string,
  env: Env = serverEnv(),
): PortalLinkResolution {
  const resolved = resolvePortalOrigin(env);
  if ("reason" in resolved) {
    return { url: null, reason: resolved.reason, skipReason: NO_PORTAL_ORIGIN_SKIP_REASON };
  }
  return {
    url: `${resolved.origin}${clientPortalFilingPath(caseId)}`,
    origin: resolved.origin,
    source: resolved.source,
  };
}

/** Convenience wrapper for callers that treat a missing origin as "no line". */
export function clientPortalFilingUrl(caseId: string, env: Env = serverEnv()): string | null {
  return resolveClientPortalFilingUrl(caseId, env).url;
}
