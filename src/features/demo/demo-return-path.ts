import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { getSafeRedirectPath } from "@/features/auth/route-guard";

const DEMO_CLIENT_PATH = /^\/clients\/c-[a-z0-9-]{1,64}$/i;

/**
 * Demo-only companion to `caseReturnPath`. Fixture client records use readable
 * `c-*` identifiers instead of UUIDs, so the demo workspace accepts those exact
 * client paths. Production screens always revalidate with strict
 * `caseReturnPath`, so this never widens a production return target.
 */
export function demoCaseReturnPath(input: unknown, fallback = "/annual-returns"): string {
  if (typeof input === "string") {
    const strict = caseReturnPath(input);
    if (strict === input) return input;
    if (getSafeRedirectPath(input) === input) {
      const pathname = input.split(/[?#]/, 1)[0];
      if (DEMO_CLIENT_PATH.test(pathname)) return input;
    }
  }
  return fallback;
}

/** Build the nested return path from a fictional case back to its client workspace. */
export function demoClientCaseReturnPath(clientId: string, clientReturnTo?: unknown): string {
  if (!/^c-[a-z0-9-]{1,64}$/i.test(clientId)) return "/clients";
  const safe = demoCaseReturnPath(clientReturnTo, "/clients");
  if (safe === "/clients") return `/clients/${clientId}`;
  return `/clients/${clientId}?returnTo=${encodeURIComponent(safe)}`;
}
