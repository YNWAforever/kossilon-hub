import type { R2Bucket } from "@cloudflare/workers-types";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, expectTypeOf, it } from "vitest";

import type { R2BucketLike } from "./runtime-env";
import {
  getDocumentScannerConfig,
  getTrustAlertProbeSecret,
  getDocumentsBucketBinding,
  getFirmRuntimeEnv,
  getResendConfig,
  getResendWebhookSecret,
  getRuntimeReadiness,
  getOperationsConfiguration,
} from "./runtime-env";
import { MIN_TRUST_ALERT_PROBE_SECRET } from "../features/trust/probe-http";

describe("external trust alert probe secret", () => {
  it("stays disabled without an explicit long secret", () => {
    for (const value of [undefined, null, "", "   ", "x".repeat(31), 42])
      expect(getTrustAlertProbeSecret({ TRUST_ALERT_PROBE_SECRET: value })).toBeNull();
    expect(MIN_TRUST_ALERT_PROBE_SECRET).toBe(32);
  });

  it("accepts a trimmed secret of the minimum length without changing it", () => {
    const value = "a".repeat(32);
    expect(getTrustAlertProbeSecret({ TRUST_ALERT_PROBE_SECRET: ` ${value} ` })).toBe(value);
  });
});

describe("live scanner endpoint", () => {
  it.each([
    "http://scanner.example.test/scan",
    "http://127.0.0.1:8080/scan",
    "https://account@scanner.example.test/scan",
    "https://scanner.example.test:bad/scan",
    "https:///scan",
    "https://scanner.example.test/scan#unused",
    "scanner.example.test/scan",
  ])("disables scanning for %s", (endpoint) => {
    const env = { DOCUMENT_SCANNER_URL: endpoint, DOCUMENT_SCANNER_API_KEY: "fictional" };
    expect(getDocumentScannerConfig(env)).toBeNull();
    expect(getOperationsConfiguration(env)["malware-scanner-provider"]).toBe(false);
  });

  it("accepts a secure scanner path and trims environment whitespace", () => {
    const endpoint = "https://scanner.example.test:8443/v1/scan";
    const env = { DOCUMENT_SCANNER_URL: ` ${endpoint} `, DOCUMENT_SCANNER_API_KEY: " fictional " };
    expect(getDocumentScannerConfig(env)).toEqual({ endpoint, apiKey: "fictional" });
    expect(getOperationsConfiguration(env)["malware-scanner-provider"]).toBe(true);
  });
});

describe("resend sender resolution", () => {
  it("accepts EMAIL_FROM, the binding the pilot provisions", () => {
    const config = getResendConfig({
      RESEND_API_KEY: "re_key",
      EMAIL_FROM: "noreply@example.test",
    });
    expect(config).toEqual({ apiKey: "re_key", from: "noreply@example.test" });
  });

  it("prefers RESEND_FROM when both are present", () => {
    const config = getResendConfig({
      RESEND_API_KEY: "re_key",
      RESEND_FROM: "auth@example.test",
      EMAIL_FROM: "noreply@example.test",
    });
    expect(config?.from).toBe("auth@example.test");
  });

  it("still returns null with no sender at all", () => {
    expect(getResendConfig({ RESEND_API_KEY: "re_key" })).toBeNull();
    expect(getResendConfig({ EMAIL_FROM: "noreply@example.test" })).toBeNull();
  });
});

describe("getResendWebhookSecret", () => {
  it("resolves on its own, with no other binding present", () => {
    const value = `whsec_${"a".repeat(32)}`;
    expect(getResendWebhookSecret({ RESEND_WEBHOOK_SECRET: ` ${value} ` })).toBe(value);
    for (const missing of [undefined, null, "", "   ", 42])
      expect(getResendWebhookSecret({ RESEND_WEBHOOK_SECRET: missing })).toBeNull();
  });

  it("leaves email sending and the firm runtime unaffected when it is absent", () => {
    const env = { RESEND_API_KEY: "re_key", EMAIL_FROM: "noreply@example.test" };
    expect(getResendWebhookSecret(env)).toBeNull();
    expect(getResendConfig(env)).not.toBeNull();
    expect(getRuntimeReadiness(env).missing).not.toContain("RESEND_WEBHOOK_SECRET");
  });
});

describe("firm runtime", () => {
  it("reports independent binding presence without returning secrets or claiming a probe", () => {
    const configuration = getOperationsConfiguration({
      DOCUMENT_AI_URL: "https://approved.example/analysis",
      DOCUMENT_AI_API_KEY: "private-test-key",
      R2_ACCOUNT_ID: "test-account",
      R2_ACCESS_KEY_ID: "test-key",
      R2_SECRET_ACCESS_KEY: "private-storage-secret",
      R2_BUCKET_NAME: "private-bucket",
    });
    expect(configuration["ai-provider"]).toBe(true);
    expect(configuration["document-storage"]).toBe(true);
    expect(configuration["whatsapp-transport"]).toBe(false);
    expect(JSON.stringify(configuration)).not.toContain("private");
    expect(JSON.stringify(configuration)).not.toContain("approved.example");
  });
  const fakeR2Bucket = {
    delete: async () => undefined,
    get: async () => null,
    head: async () => null,
    put: async () => null,
  } as unknown as R2BucketLike;
  const validEnv = {
    FIRM_ID: "firm-a",
    NEON_AUTH_URL: "https://firm-a.example.neon.tech/auth",
    NEON_AUTH_COOKIE_SECRET: "test-cookie-secret-at-least-32-characters",
    DATABASE_URL: "postgres://test:test@localhost:5432/test",
    DOCUMENTS_BUCKET: fakeR2Bucket,
    WOZTELL_API_BASE_URL: "https://api.example.test",
    WOZTELL_ACCESS_TOKEN: "test-token",
    WOZTELL_CHANNEL_ID: "test-channel",
    WOZTELL_WEBHOOK_SECRET: "test-webhook-secret",
    EMAIL_FROM: "operations@example.test",
  };

  it("requires one fixed firm id and every production binding", () => {
    expect(() => getFirmRuntimeEnv({ FIRM_ID: "" })).toThrow(/FIRM_ID/);
    expect(getRuntimeReadiness({ FIRM_ID: "firm-a" })).toEqual({
      ready: false,
      missing: [
        "NEON_AUTH_URL",
        "NEON_AUTH_COOKIE_SECRET",
        "DATABASE_URL",
        "DOCUMENTS_BUCKET",
        "WOZTELL_API_BASE_URL",
        "WOZTELL_ACCESS_TOKEN",
        "WOZTELL_CHANNEL_ID",
        "WOZTELL_WEBHOOK_SECRET",
        "EMAIL_FROM",
      ],
    });
  });

  it("returns a ready, normalized per-firm runtime", () => {
    expect(getRuntimeReadiness(validEnv)).toEqual({ ready: true, missing: [] });
    expect(getFirmRuntimeEnv(validEnv)).toMatchObject({
      firmId: "firm-a",
      documentsBucket: fakeR2Bucket,
      emailFrom: "operations@example.test",
    });
  });

  it("uses the official Cloudflare R2 method contract", () => {
    expectTypeOf<R2BucketLike>().toEqualTypeOf<Pick<R2Bucket, "delete" | "get" | "head" | "put">>();
  });

  it("declares the R2 boundary as an exact Cloudflare method pick", () => {
    const source = readFileSync(
      fileURLToPath(new URL("./runtime-env.ts", import.meta.url)),
      "utf8",
    );
    expect(source).toContain('Pick<R2Bucket, "delete" | "get" | "head" | "put">');
  });

  it("rejects malformed production bindings", () => {
    expect(
      getRuntimeReadiness({
        ...validEnv,
        FIRM_ID: "Firm A!",
        NEON_AUTH_URL: "not-a-url",
        NEON_AUTH_COOKIE_SECRET: "short",
        DOCUMENTS_BUCKET: {},
        EMAIL_FROM: "not-an-email",
      }).missing,
    ).toEqual([
      "FIRM_ID",
      "NEON_AUTH_URL",
      "NEON_AUTH_COOKIE_SECRET",
      "DOCUMENTS_BUCKET",
      "EMAIL_FROM",
    ]);
  });

  it("preserves opaque credential values byte-for-byte", () => {
    const secret = "  opaque-secret-value-at-least-32-characters  ";
    expect(getFirmRuntimeEnv({ ...validEnv, NEON_AUTH_COOKIE_SECRET: secret })).toMatchObject({
      neonAuthCookieSecret: secret,
    });
  });

  it("normalizes a Cloudflare Hyperdrive binding", () => {
    const { DATABASE_URL: _databaseUrl, ...workerEnv } = validEnv;
    const env = {
      ...workerEnv,
      HYPERDRIVE: {
        connectionString: "postgres://hyperdrive.example.test/database",
      },
    };

    expect(getRuntimeReadiness(env)).toEqual({ ready: true, missing: [] });
    expect(getFirmRuntimeEnv(env).databaseUrl).toBe("postgres://hyperdrive.example.test/database");
  });

  it("accepts R2 S3 credentials when no Workers binding is available", () => {
    const { DOCUMENTS_BUCKET: _binding, ...env } = validEnv;
    const withCredentials = {
      ...env,
      R2_ACCOUNT_ID: "acct123",
      R2_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      R2_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      R2_BUCKET_NAME: "firm-documents",
    };

    expect(getRuntimeReadiness(withCredentials)).toEqual({ ready: true, missing: [] });

    const bucket = getFirmRuntimeEnv(withCredentials).documentsBucket;
    for (const method of ["get", "put", "head", "delete"] as const) {
      expect(typeof bucket[method]).toBe("function");
    }
  });

  it("reports the documents bucket missing when R2 credentials are incomplete", () => {
    const { DOCUMENTS_BUCKET: _binding, ...env } = validEnv;

    expect(
      getRuntimeReadiness({ ...env, R2_ACCOUNT_ID: "acct123", R2_BUCKET_NAME: "firm-documents" }),
    ).toEqual({ ready: false, missing: ["DOCUMENTS_BUCKET"] });
  });

  it("prefers the Workers binding when both a binding and credentials are present", () => {
    const bucket = getFirmRuntimeEnv({
      ...validEnv,
      R2_ACCOUNT_ID: "acct123",
      R2_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
      R2_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      R2_BUCKET_NAME: "firm-documents",
    }).documentsBucket;

    expect(bucket).toBe(fakeR2Bucket);
  });

  it("does not expose a request-controlled tenant field", () => {
    expect(Object.keys(getFirmRuntimeEnv(validEnv))).not.toContain("tenantId");
  });
});

describe("getResendConfig", () => {
  it("returns null when either RESEND_API_KEY or RESEND_FROM is missing", () => {
    expect(getResendConfig({})).toBeNull();
    expect(getResendConfig({ RESEND_API_KEY: "re_test_key" })).toBeNull();
    expect(getResendConfig({ RESEND_FROM: "auth@example.test" })).toBeNull();
  });

  it("returns null when either value is blank", () => {
    expect(getResendConfig({ RESEND_API_KEY: "   ", RESEND_FROM: "auth@example.test" })).toBeNull();
    expect(getResendConfig({ RESEND_API_KEY: "re_test_key", RESEND_FROM: "   " })).toBeNull();
  });

  it("returns a trimmed config when both are present", () => {
    expect(
      getResendConfig({
        RESEND_API_KEY: "  re_test_key  ",
        RESEND_FROM: "  Kossilon Hub <auth@example.test>  ",
      }),
    ).toEqual({ apiKey: "re_test_key", from: "Kossilon Hub <auth@example.test>" });
  });

  it("is independent of every other runtime binding", () => {
    // A firm with no WOZTELL/Neon Auth config at all can still have a valid
    // Resend config — this must never route through getRuntimeReadiness/
    // getFirmRuntimeEnv's REQUIRED_BINDINGS check.
    expect(
      getResendConfig({ RESEND_API_KEY: "re_test_key", RESEND_FROM: "auth@example.test" }),
    ).toEqual({ apiKey: "re_test_key", from: "auth@example.test" });
  });
});

describe("getDocumentsBucketBinding", () => {
  const fakeR2Bucket = {
    delete: async () => undefined,
    get: async () => null,
    head: async () => null,
    put: async () => null,
  } as unknown as R2BucketLike;
  const r2Credentials = {
    R2_ACCOUNT_ID: "acct123",
    R2_ACCESS_KEY_ID: "AKIAIOSFODNN7EXAMPLE",
    R2_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    R2_BUCKET_NAME: "firm-documents",
  };

  it("resolves a Workers R2 binding with no other firm binding configured", () => {
    expect(getDocumentsBucketBinding({ DOCUMENTS_BUCKET: fakeR2Bucket })).toBe(fakeR2Bucket);
  });

  it("resolves R2 S3 credentials with no other firm binding configured", () => {
    const bucket = getDocumentsBucketBinding(r2Credentials);
    for (const method of ["get", "put", "head", "delete"] as const) {
      expect(typeof bucket[method]).toBe("function");
    }
  });

  it("is independent of every other runtime binding", () => {
    // This is the exact incident this test guards against: a real production
    // deployment (kossilon-hub.vercel.app) had DATABASE_URL and all four R2_*
    // credentials configured, but no FIRM_ID/WOZTELL_*/EMAIL_FROM — and every
    // document read failed anyway, because the old code path resolved the R2
    // bucket via getFirmRuntimeEnv().documentsBucket, which throws all-or-
    // nothing across every REQUIRED_BINDINGS entry regardless of whether the
    // caller needs them. Confirm the readiness gate is still "not ready" here
    // (proving this env genuinely lacks WOZTELL/EMAIL_FROM/FIRM_ID), while the
    // bucket itself still resolves.
    expect(getRuntimeReadiness(r2Credentials).ready).toBe(false);
    const bucket = getDocumentsBucketBinding(r2Credentials);
    for (const method of ["get", "put", "head", "delete"] as const) {
      expect(typeof bucket[method]).toBe("function");
    }
  });

  it("still throws when its own R2 configuration is genuinely incomplete", () => {
    expect(() =>
      getDocumentsBucketBinding({ R2_ACCOUNT_ID: "acct123", R2_BUCKET_NAME: "firm-documents" }),
    ).toThrow(/DOCUMENTS_BUCKET requires a Workers R2 binding or R2 S3 credentials/);
  });
});
