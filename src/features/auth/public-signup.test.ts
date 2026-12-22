import { describe, expect, it } from "vitest";
import { isPublicSignupPath, publicSignupDisabledResponse } from "./public-signup";

describe("invite-only signup guard", () => {
  it("blocks every public sign-up variant", () => {
    for (const path of [
      "/api/auth/sign-up",
      "/api/auth/sign-up/",
      "/api/auth/sign-up/email",
      "/api/auth/sign-up/social",
    ]) {
      expect(isPublicSignupPath(path), path).toBe(true);
    }
  });

  it("does not touch sign-in, magic link, reset or admin paths", () => {
    for (const path of [
      "/api/auth/sign-in/email",
      "/api/auth/sign-in/magic-link",
      "/api/auth/sign-in/social",
      "/api/auth/forget-password",
      "/api/auth/admin/create-user",
      "/api/auth/get-session",
      "/api/capabilities",
    ]) {
      expect(isPublicSignupPath(path), path).toBe(false);
    }
  });

  // The proxy forwards the path as it arrived, so whatever the auth server would
  // decode has to be decoded here first.
  it.each([
    "/api/auth/sign-up%2Femail",
    "/api/auth/sign-up%2femail",
    "/api/auth/%73ign-up/email",
    "/api/auth/sign%2Dup/email",
    "/api/auth//sign-up/email",
    "/api/auth/sign-up//email",
    "/api/auth/x/../sign-up/email",
    "/api/auth/x/%2e%2e/sign-up/email",
    "/api/auth/x%2F..%2Fsign-up/email",
    "/api/auth/./sign-up/email",
    "/api/auth/Sign-Up/Email",
    "/API/auth/SIGN-UP/email",
    "/api/auth/sign-up%252Femail",
    "/api/auth/%2573ign-up/email",
    "/api/auth\\sign-up\\email",
    "/api/auth/%5Csign-up%5Cemail",
    "/api/auth/sign-up/email/",
    "/api/auth/sign-up/x/..",
    // Refused before normalisation existed, so resolving it must not release it.
    "/api/auth/sign-up/../get-session",
  ])("blocks the encoded or dressed-up sign-up path %s", (path) => {
    expect(isPublicSignupPath(path)).toBe(true);
  });

  it("blocks a path it cannot decode, or that is still encoded at the bound", () => {
    expect(isPublicSignupPath("/api/auth/%E0%A4%A/x")).toBe(true);
    expect(isPublicSignupPath("/api/auth/%zz")).toBe(true);
    let nested = "/api/auth/get-session%2Fx";
    for (let depth = 0; depth < 12; depth += 1) nested = nested.replaceAll("%", "%25");
    expect(isPublicSignupPath(nested)).toBe(true);
  });

  // The upstream base path is not /api/auth, so a path that climbs out of the
  // proxy prefix can name the sign-up route without ever spelling the prefix.
  it("blocks an encoded path that climbs out of the auth prefix", () => {
    expect(isPublicSignupPath("/api/auth/..%2f..%2fneondb/auth/sign-up/email")).toBe(true);
    expect(isPublicSignupPath("/api/auth/%252e%252e/auth2/session")).toBe(true);
  });

  it("does not confuse a longer name or a harmless encoding with sign-up", () => {
    for (const path of [
      "/api/auth/sign-up-status",
      "/api/auth/sign-upper/email",
      "/api/auth/sign-in%2Femail",
      "/api/auth/callback/google%20workspace",
    ]) {
      expect(isPublicSignupPath(path), path).toBe(false);
    }
  });

  it("returns a non-cacheable 403 with an actionable code", async () => {
    const response = publicSignupDisabledResponse();
    expect(response.status).toBe(403);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(response.json()).resolves.toMatchObject({ code: "SIGNUP_DISABLED" });
  });
});
