import type { R2Bucket } from "@cloudflare/workers-types";

// Explicit .ts extension: scripts/validate-firm-runtime.ts loads this module under raw
// Node ESM, which does not resolve extensionless relative specifiers.
import { createR2S3Bucket } from "./r2-s3-bucket.ts";
import { resolveDocumentScannerEndpoint } from "../features/documents/scanner-endpoint.ts";

export type R2BucketLike = Pick<R2Bucket, "delete" | "get" | "head" | "put">;

export type FirmRuntimeEnv = {
  firmId: string;
  neonAuthUrl: string;
  neonAuthCookieSecret: string;
  databaseUrl: string;
  documentsBucket: R2BucketLike;
  woztellApiBaseUrl: string;
  woztellAccessToken: string;
  woztellChannelId: string;
  woztellWebhookSecret: string;
  emailFrom: string;
};

export type RuntimeReadiness = {
  ready: boolean;
  missing: string[];
};

// Every entry here is required by getFirmRuntimeEnv() for EVERY caller, since it
// takes no arguments and throws all-or-nothing. Do not add RESEND_API_KEY/
// RESEND_FROM: they are read directly by server.ts for the magic-link webhook
// only, and adding them here once broke unrelated callers (WhatsApp dispatch,
// document storage) that need this same function for fields that have nothing
// to do with email. scripts/verify-firm-deployment.ts intentionally keeps its
// own, longer list — that one only feeds an audit report and gates nothing.
//
// DOCUMENTS_BUCKET stays listed here for getRuntimeReadiness()'s "is this firm
// fully provisioned" audit, but document storage itself no longer resolves its
// bucket through this all-or-nothing function — see getDocumentsBucketBinding
// below, added after this exact coupling broke real production document reads
// with FIRM_ID/WOZTELL_*/EMAIL_FROM unset but R2 fully configured.
const REQUIRED_BINDINGS = [
  "FIRM_ID",
  "NEON_AUTH_URL",
  "NEON_AUTH_COOKIE_SECRET",
  "DATABASE_URL",
  "DOCUMENTS_BUCKET",
  "WOZTELL_API_BASE_URL",
  "WOZTELL_ACCESS_TOKEN",
  "WOZTELL_CHANNEL_ID",
  "WOZTELL_WEBHOOK_SECRET",
  "EMAIL_FROM",
] as const;

function hasText(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function getDatabaseUrl(env: Record<string, unknown>): string | undefined {
  if (hasText(env.DATABASE_URL)) return env.DATABASE_URL;

  const hyperdrive = env.HYPERDRIVE;
  if (
    typeof hyperdrive === "object" &&
    hyperdrive !== null &&
    "connectionString" in hyperdrive &&
    hasText(hyperdrive.connectionString)
  ) {
    return hyperdrive.connectionString;
  }

  return undefined;
}

function isSecureUrl(value: unknown): boolean {
  if (!hasText(value)) return false;

  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function isEmail(value: unknown): boolean {
  return hasText(value) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

// Workers exposes R2 as a binding object. Every other runtime (Vercel, Node) reaches the
// same bucket over R2's S3-compatible API, so either form satisfies DOCUMENTS_BUCKET.
const R2_S3_CREDENTIAL_KEYS = [
  "R2_ACCOUNT_ID",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "R2_BUCKET_NAME",
] as const;

function r2S3Config(env: Record<string, unknown>) {
  if (!R2_S3_CREDENTIAL_KEYS.every((key) => hasText(env[key]))) return undefined;

  return {
    accountId: (env.R2_ACCOUNT_ID as string).trim(),
    accessKeyId: (env.R2_ACCESS_KEY_ID as string).trim(),
    secretAccessKey: (env.R2_SECRET_ACCESS_KEY as string).trim(),
    bucketName: (env.R2_BUCKET_NAME as string).trim(),
    endpoint: hasText(env.R2_ENDPOINT) ? env.R2_ENDPOINT.trim() : undefined,
  };
}

function resolveDocumentsBucket(env: Record<string, unknown>): R2BucketLike {
  if (isR2Bucket(env.DOCUMENTS_BUCKET)) return env.DOCUMENTS_BUCKET;

  const config = r2S3Config(env);
  if (!config) {
    throw new Error("DOCUMENTS_BUCKET requires a Workers R2 binding or R2 S3 credentials.");
  }

  return createR2S3Bucket(config);
}

function isR2Bucket(value: unknown): value is R2BucketLike {
  if (typeof value !== "object" || value === null) return false;

  const bucket = value as Record<string, unknown>;
  return ["delete", "get", "head", "put"].every((method) => typeof bucket[method] === "function");
}

function hasBinding(env: Record<string, unknown>, name: string): boolean {
  switch (name) {
    case "FIRM_ID":
      return hasText(env[name]) && /^[a-z0-9][a-z0-9-]{1,62}$/.test(env[name].trim());
    case "NEON_AUTH_URL":
    case "WOZTELL_API_BASE_URL":
      return isSecureUrl(env[name]);
    case "NEON_AUTH_COOKIE_SECRET":
      return hasText(env[name]) && env[name].trim().length >= 32;
    case "DATABASE_URL":
      return getDatabaseUrl(env) !== undefined;
    case "DOCUMENTS_BUCKET":
      return isR2Bucket(env[name]) || r2S3Config(env) !== undefined;
    case "WOZTELL_ACCESS_TOKEN":
      return hasText(env[name]) && env[name].trim().length >= 8;
    case "WOZTELL_WEBHOOK_SECRET":
      return hasText(env[name]) && env[name].trim().length >= 16;
    case "EMAIL_FROM":
      return isEmail(env[name]);
    default:
      return hasText(env[name]);
  }
}

function defaultRuntimeSource(): Record<string, unknown> {
  return (
    (
      globalThis as typeof globalThis & {
        process?: { env?: Record<string, string | undefined> };
      }
    ).process?.env ?? {}
  );
}

export function getRuntimeReadiness(env: Record<string, unknown>): RuntimeReadiness {
  const missing = REQUIRED_BINDINGS.filter((name) => !hasBinding(env, name));
  return { ready: missing.length === 0, missing };
}

export function getFirmRuntimeEnv(
  env: Record<string, unknown> = defaultRuntimeSource(),
): FirmRuntimeEnv {
  const readiness = getRuntimeReadiness(env);
  if (!readiness.ready) {
    throw new Error(`Missing required firm runtime bindings: ${readiness.missing.join(", ")}`);
  }

  return {
    firmId: (env.FIRM_ID as string).trim(),
    neonAuthUrl: (env.NEON_AUTH_URL as string).trim(),
    neonAuthCookieSecret: env.NEON_AUTH_COOKIE_SECRET as string,
    databaseUrl: getDatabaseUrl(env) as string,
    documentsBucket: resolveDocumentsBucket(env),
    woztellApiBaseUrl: (env.WOZTELL_API_BASE_URL as string).trim(),
    woztellAccessToken: env.WOZTELL_ACCESS_TOKEN as string,
    woztellChannelId: (env.WOZTELL_CHANNEL_ID as string).trim(),
    woztellWebhookSecret: env.WOZTELL_WEBHOOK_SECRET as string,
    emailFrom: (env.EMAIL_FROM as string).trim(),
  };
}

export type ResendConfig = { apiKey: string; from: string };

/**
 * A deliberate sibling to getFirmRuntimeEnv, not part of it. RESEND_API_KEY/
 * RESEND_FROM must never join REQUIRED_BINDINGS — see the comment above that
 * array. Returns null (never throws) so a caller can build a WhatsApp transport
 * regardless of whether Resend is configured; only the email channel should
 * fail when this is null.
 */
export function getResendConfig(
  env: Record<string, unknown> = defaultRuntimeSource(),
): ResendConfig | null {
  const apiKey = env.RESEND_API_KEY;
  // EMAIL_FROM is the binding the pilot provisions and the one the capability
  // report accepts, but this resolver read only RESEND_FROM. A deployment set up
  // exactly as the runbook says therefore reported email as configured while the
  // transport could not be built at all, and the scheduled dispatch failed every
  // tick with "no configured channel". Both names must resolve here, or the two
  // answers disagree again.
  const from = hasText(env.RESEND_FROM) ? env.RESEND_FROM : env.EMAIL_FROM;
  if (!hasText(apiKey) || !hasText(from)) return null;
  return { apiKey: apiKey.trim(), from: from.trim() };
}

/**
 * Signing secret of the Resend webhook that reports bounces and complaints.
 *
 * Another deliberate sibling to getFirmRuntimeEnv, not part of it, and separate
 * from getResendConfig too: email keeps sending without it. Null means only that
 * bounces are not reported back, and the route then answers 404.
 */
export function getResendWebhookSecret(
  env: Record<string, unknown> = defaultRuntimeSource(),
): string | null {
  const value = env.RESEND_WEBHOOK_SECRET;
  return hasText(value) ? value.trim() : null;
}

export type DocumentScannerConfig = { endpoint: string; apiKey: string };

/**
 * Optional bearer credential for the external uptime/on-call monitor that
 * reads GET /api/trust/alerts. Unset or too short disables the probe; presence
 * never claims an external monitor or paging policy has been configured.
 */
export function getTrustAlertProbeSecret(
  env: Record<string, unknown> = defaultRuntimeSource(),
): string | null {
  const value = env.TRUST_ALERT_PROBE_SECRET;
  if (!hasText(value)) return null;
  const secret = value.trim();
  return secret.length >= 32 ? secret : null;
}

/**
 * A third deliberate sibling to getFirmRuntimeEnv, not part of it. The same
 * reasoning as getResendConfig: DOCUMENT_SCANNER_* must never join
 * REQUIRED_BINDINGS, or one unrelated missing binding would take the scanner
 * down, and a scanner that cannot start is the one failure mode that must never
 * be silently absorbed — a missing scanner has to block release, not grant it.
 *
 * Returns null rather than throwing so the *selector* decides what an absent
 * scanner means per provider mode: nothing for local/simulated, a hard refusal
 * for live. Resolving it here would make that decision in the wrong place.
 *
 * No real provider is configured for this deployment yet
 * (BLOCKED_INTEGRATION: malware-scanner-provider), so in practice this returns
 * null in live and live document uploads stay disabled. That is the accurate
 * state and it is what the runbook documents.
 */
export function getDocumentScannerConfig(
  env: Record<string, unknown> = defaultRuntimeSource(),
): DocumentScannerConfig | null {
  const endpoint = resolveDocumentScannerEndpoint(env.DOCUMENT_SCANNER_URL);
  const apiKey = env.DOCUMENT_SCANNER_API_KEY;
  if (!endpoint || !hasText(apiKey)) return null;
  return { endpoint, apiKey: apiKey.trim() };
}

export type DocumentAiConfig = { endpoint: string; apiKey: string };

/**
 * A fourth deliberate sibling, and for the same reason as the three above:
 * DOCUMENT_AI_* must never join REQUIRED_BINDINGS. That list is all-or-nothing,
 * and coupling an optional capability to it has already taken down real
 * production document reads twice with R2 correctly configured.
 *
 * The stakes differ from the scanner's, and the difference is worth stating. A
 * missing scanner must block release; a missing model must not. Document
 * analysis is advisory, so its absence costs findings a reviewer would have
 * found useful and costs nothing a filing depends on. Returning null lets the
 * selector make that distinction rather than deciding it here.
 *
 * No provider is configured, and none has been chosen
 * (BLOCKED_INTEGRATION: ai-provider), so this returns null everywhere today and
 * the provider tier stays off. The adapter is still written and contract-tested
 * against a stub, because a capability that is switched off is not the same
 * thing as one that was never built.
 */
export function getDocumentAiConfig(
  env: Record<string, unknown> = defaultRuntimeSource(),
): DocumentAiConfig | null {
  const endpoint = env.DOCUMENT_AI_URL;
  const apiKey = env.DOCUMENT_AI_API_KEY;
  if (!hasText(endpoint) || !hasText(apiKey)) return null;
  return { endpoint: endpoint.trim(), apiKey: apiKey.trim() };
}

/** Presence only, no URLs/tokens or provider calls. Each adapter remains independent. */
export function getOperationsConfiguration(env: Record<string, unknown> = defaultRuntimeSource()) {
  const owner = env.MAINTENANCE_SCHEDULER_OWNER;
  return {
    database: hasBinding(env, "DATABASE_URL"),
    "auth-provider": hasBinding(env, "NEON_AUTH_URL") && hasBinding(env, "NEON_AUTH_COOKIE_SECRET"),
    "document-storage": hasBinding(env, "DOCUMENTS_BUCKET"),
    "malware-scanner-provider": getDocumentScannerConfig(env) !== null,
    "document-text-extraction":
      hasBinding(env, "DATABASE_URL") && hasBinding(env, "DOCUMENTS_BUCKET"),
    "ai-provider": getDocumentAiConfig(env) !== null,
    "whatsapp-transport": [
      "WOZTELL_API_BASE_URL",
      "WOZTELL_ACCESS_TOKEN",
      "WOZTELL_CHANNEL_ID",
      "WOZTELL_WEBHOOK_SECRET",
    ].every((name) => hasBinding(env, name)),
    "deployment-runtime":
      owner === "cloudflare" ||
      (owner === "vercel" && hasText(env.CRON_SECRET) && env.CRON_SECRET.length >= 16),
  };
}

/**
 * Another deliberate sibling to getFirmRuntimeEnv, not part of it — same
 * reasoning as getResendConfig above. Document storage only ever needs its own
 * R2 binding/credentials, not the other nine REQUIRED_BINDINGS entries; routing
 * it through getFirmRuntimeEnv() meant one unrelated missing binding (WOZTELL_*,
 * EMAIL_FROM, FIRM_ID — none of which document storage reads) took down every
 * document read even when R2 itself was fully configured. This is exactly the
 * failure this comment block already named "document storage" as a past victim
 * of, recurring: it broke kossilon-hub.vercel.app's real production /documents
 * page while DATABASE_URL and all four R2_* credentials were correctly set.
 * Unlike getResendConfig, this still throws — a genuinely unconfigured bucket
 * is a real error for document storage itself, just not a shared one.
 */
export function getDocumentsBucketBinding(
  env: Record<string, unknown> = defaultRuntimeSource(),
): R2BucketLike {
  return resolveDocumentsBucket(env);
}
