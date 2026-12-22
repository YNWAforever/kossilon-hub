import { plainAuthPath } from "./auth-path";

/**
 * Invite-only pilot guard.
 *
 * Neon Auth exposes Better Auth's public sign-up endpoints. The product contract is
 * request access -> admin invite, so an account must never be creatable by calling
 * the auth proxy directly. Sign-in, magic-link sign-in, password reset and admin
 * endpoints are deliberately not matched here.
 */
const AUTH_PREFIX = "/api/auth";
const PUBLIC_SIGNUP_PREFIX = "/api/auth/sign-up";

function isWithin(prefix: string, segments: readonly string[]): boolean {
  return `/${segments.join("/")}/`.startsWith(`${prefix}/`);
}

/**
 * True when the auth server could read this path as public sign-up.
 *
 * Compared in its plain form (`plainAuthPath`), and a path that has none is treated
 * as sign-up: refusing a malformed auth path costs nothing.
 */
export function isPublicSignupPath(pathname: string): boolean {
  const plain = plainAuthPath(pathname);
  if (plain === null) return true;

  const { segments, resolved } = plain;
  if (isWithin(PUBLIC_SIGNUP_PREFIX, segments) || isWithin(PUBLIC_SIGNUP_PREFIX, resolved)) {
    return true;
  }

  // The upstream auth server is not mounted at /api/auth, so a path that climbs
  // out of the prefix could reach its sign-up route under another name.
  return isWithin(AUTH_PREFIX, segments) && !isWithin(AUTH_PREFIX, resolved);
}

export function publicSignupDisabledResponse(): Response {
  return new Response(
    JSON.stringify({
      code: "SIGNUP_DISABLED",
      message: "This workspace is invite-only. Ask the firm to invite you.",
    }),
    {
      status: 403,
      headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
    },
  );
}
