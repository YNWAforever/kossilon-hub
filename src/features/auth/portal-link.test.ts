import { describe, expect, it } from "vitest";

import {
  APP_BASE_URL_ENV,
  NO_PORTAL_ORIGIN_SKIP_REASON,
  VERCEL_ENV_ENV,
  VERCEL_PRODUCTION_HOST_ENV,
  appBaseUrl,
  clientPortalFilingPath,
  clientPortalFilingUrl,
  resolveClientPortalFilingUrl,
  resolvePortalOrigin,
} from "./portal-link";

const CASE_ID = "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0";
const APP = "https://app.kossilon.test";
const VERCEL_ORIGIN = "https://kossilon-hub.vercel.app";

describe("client portal link", () => {
  it("builds an absolute https portal filing link from APP_BASE_URL", () => {
    expect(clientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: APP })).toBe(
      `${APP}/portal?caseId=${CASE_ID}`,
    );
  });

  it("accepts a trailing slash but rejects a configured path, query, fragment or credentials", () => {
    expect(clientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: `${APP}/` })).toBe(
      `${APP}/portal?caseId=${CASE_ID}`,
    );
    for (const value of [
      `${APP}/some/path`,
      `${APP}?x=1`,
      `${APP}#fragment`,
      "https://user:secret@app.kossilon.test",
    ]) {
      expect(resolvePortalOrigin({ [APP_BASE_URL_ENV]: value })).toEqual({
        origin: null,
        reason: "invalid_origin",
      });
      expect(clientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: value })).toBeNull();
    }
  });

  it("falls back to Vercel's bare production hostname only on production", () => {
    const env = {
      [VERCEL_ENV_ENV]: "production",
      [VERCEL_PRODUCTION_HOST_ENV]: "kossilon-hub.vercel.app",
    };
    expect(resolvePortalOrigin(env)).toEqual({
      origin: VERCEL_ORIGIN,
      source: VERCEL_PRODUCTION_HOST_ENV,
    });
    expect(clientPortalFilingUrl(CASE_ID, env)).toBe(`${VERCEL_ORIGIN}/portal?caseId=${CASE_ID}`);

    const preview = { ...env, [VERCEL_ENV_ENV]: "preview" };
    expect(resolvePortalOrigin(preview)).toEqual({
      origin: null,
      reason: "missing_origin",
    });
    expect(clientPortalFilingUrl(CASE_ID, preview)).toBeNull();
  });

  it("refuses a URL-shaped Vercel value instead of guessing a hostname", () => {
    for (const value of [
      "https://kossilon-hub.vercel.app",
      "kossilon-hub.vercel.app/portal",
      "kossilon-hub.vercel.app?x=1",
      "not a host",
    ]) {
      expect(
        resolvePortalOrigin({
          [VERCEL_ENV_ENV]: "production",
          [VERCEL_PRODUCTION_HOST_ENV]: value,
        }),
      ).toEqual({ origin: null, reason: "invalid_origin" });
    }
  });

  it("prefers APP_BASE_URL over the Vercel fallback", () => {
    expect(
      resolvePortalOrigin({
        [APP_BASE_URL_ENV]: APP,
        [VERCEL_ENV_ENV]: "production",
        [VERCEL_PRODUCTION_HOST_ENV]: "kossilon-hub.vercel.app",
      }),
    ).toEqual({ origin: APP, source: APP_BASE_URL_ENV });
  });

  it("rejects insecure or malformed origins with a named reason", () => {
    for (const value of ["http://app.kossilon.test", "javascript:alert(1)", "not a url"]) {
      expect(resolvePortalOrigin({ [APP_BASE_URL_ENV]: value })).toEqual({
        origin: null,
        reason: "invalid_origin",
      });
      expect(clientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: value })).toBeNull();
    }
  });

  it("maps a missing or invalid origin to the previewable no_portal_origin skip", () => {
    expect(resolvePortalOrigin({})).toEqual({ origin: null, reason: "missing_origin" });
    expect(resolveClientPortalFilingUrl(CASE_ID, {})).toEqual({
      url: null,
      reason: "missing_origin",
      skipReason: NO_PORTAL_ORIGIN_SKIP_REASON,
    });
    expect(
      resolveClientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: "http://insecure.test" }),
    ).toEqual({
      url: null,
      reason: "invalid_origin",
      skipReason: "no_portal_origin",
    });
    expect(appBaseUrl({})).toBeNull();
  });

  it("url-encodes the case id exactly once", () => {
    expect(clientPortalFilingPath(CASE_ID)).toBe(`/portal?caseId=${CASE_ID}`);
    expect(clientPortalFilingPath("a b")).toBe("/portal?caseId=a%20b");

    const resolved = resolveClientPortalFilingUrl(CASE_ID, { [APP_BASE_URL_ENV]: APP });
    expect(resolved).toEqual({
      url: `${APP}/portal?caseId=${CASE_ID}`,
      origin: APP,
      source: APP_BASE_URL_ENV,
    });
  });
});
