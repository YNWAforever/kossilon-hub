// Pure scanner boundary rules. These run in the Worker and in offline tests.
// This module must not import Cloudflare runtime modules.

export const MAX_INPUT_BYTES = 10 * 1024 * 1024;
export const RECEIPT_TTL_MS = 24 * 60 * 60 * 1000;
export const MIN_SECRET_LENGTH = 32;
export const REFERENCE_PATTERN =
  /^e7-clamav-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const CHECKSUM_PATTERN = /^[a-f0-9]{64}$/;
const ENGINE_PATTERN = /^[\x20-\x7e]{1,120}$/;

export type ContainerScanResult =
  | { verdict: "clean"; engine: string; inputSha256: string }
  | { verdict: "infected"; engine: string; inputSha256: string; signature: string };

export type ProviderReceipt = {
  reference: string;
  provider: "ClamAV";
  engine: string;
  verdict: "clean" | "infected";
  signature: string | null;
  inputSha256: string;
  bytes: number;
  durationMs: number;
  createdAt: string;
};

export function configuredSecret(value: unknown): value is string {
  return typeof value === "string" && value.length >= MIN_SECRET_LENGTH;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const copy: Uint8Array<ArrayBuffer> = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy.buffer);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

export async function authorizedBearer(
  header: string | null,
  configured: string,
): Promise<boolean> {
  const prefix = "Bearer ";
  if (!configuredSecret(configured) || !header?.startsWith(prefix)) return false;
  const encoder = new TextEncoder();
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(header.slice(prefix.length))),
    crypto.subtle.digest("SHA-256", encoder.encode(configured)),
  ]);
  const a = new Uint8Array(actual);
  const b = new Uint8Array(expected);
  let difference = 0;
  for (let index = 0; index < a.length; index++) difference |= a[index] ^ b[index];
  return difference === 0;
}

export function validChecksum(value: string | null): value is string {
  return value !== null && CHECKSUM_PATTERN.test(value);
}

export function validReference(value: unknown): value is string {
  return typeof value === "string" && REFERENCE_PATTERN.test(value);
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "cache-control": "no-store",
      "content-type": "application/json; charset=utf-8",
      "x-content-type-options": "nosniff",
      ...headers,
    },
  });
}

/**
 * Accept only the small, exact JSON response emitted by the ClamAV sidecar.
 * The digest proves that the sidecar scanned the bytes forwarded for this job.
 */
export function parseContainerScanResult(
  value: unknown,
  expectedSha256: string,
): ContainerScanResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const result = value as Record<string, unknown>;
  if (
    typeof result.engine !== "string" ||
    !ENGINE_PATTERN.test(result.engine) ||
    result.engine !== result.engine.trim() ||
    typeof result.inputSha256 !== "string" ||
    result.inputSha256 !== expectedSha256
  )
    return null;
  if (result.verdict === "clean") {
    if (Object.keys(result).sort().join(",") !== "engine,inputSha256,verdict") return null;
    return {
      verdict: "clean",
      engine: result.engine,
      inputSha256: result.inputSha256,
    };
  }
  if (result.verdict === "infected") {
    if (Object.keys(result).sort().join(",") !== "engine,inputSha256,signature,verdict")
      return null;
    if (typeof result.signature !== "string") return null;
    const signature = result.signature.trim();
    if (signature.length < 1 || signature.length > 200) return null;
    for (const character of signature) {
      const code = character.codePointAt(0)!;
      if (code < 0x20 || code === 0x7f) return null;
    }
    return {
      verdict: "infected",
      engine: result.engine,
      inputSha256: result.inputSha256,
      signature,
    };
  }
  return null;
}

export function publicScanResult(receipt: ProviderReceipt) {
  return {
    verdict: receipt.verdict,
    reference: receipt.reference,
    ...(receipt.signature ? { signature: receipt.signature } : {}),
  };
}
