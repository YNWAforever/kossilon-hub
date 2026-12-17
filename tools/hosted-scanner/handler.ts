import {
  authorizedBearer,
  configuredSecret,
  jsonResponse,
  MAX_INPUT_BYTES,
  REFERENCE_PATTERN,
  sha256Hex,
  validChecksum,
} from "./policy.ts";

const INTERNAL_ORIGIN = "https://scanner.internal";

type Stub = { fetch(request: Request): Promise<Response> };
export type ScannerEnv = {
  SCANNER_API_KEY?: string;
  SCANNER: { getByName(name: string): Stub };
};

async function readBounded(
  body: ReadableStream<Uint8Array<ArrayBuffer>> | null,
): Promise<
  { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; status: number; error: string }
> {
  if (!body) return { ok: false, status: 400, error: "empty_body" };
  const reader = body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_INPUT_BYTES) {
        await reader.cancel();
        return { ok: false, status: 413, error: "payload_too_large" };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (length === 0) return { ok: false, status: 400, error: "empty_body" };
  const bytes: Uint8Array<ArrayBuffer> = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

export async function handleApi(request: Request, env: ScannerEnv): Promise<Response> {
  if (!configuredSecret(env.SCANNER_API_KEY)) {
    return jsonResponse({ error: "scanner_unconfigured" }, 503);
  }
  if (!(await authorizedBearer(request.headers.get("authorization"), env.SCANNER_API_KEY))) {
    return jsonResponse({ error: "unauthorized" }, 401);
  }
  const url = new URL(request.url);
  const stub = env.SCANNER.getByName("primary");

  if (url.pathname === "/health") {
    if (request.method !== "GET")
      return jsonResponse({ error: "method_not_allowed" }, 405, { allow: "GET" });
    return stub.fetch(new Request(`${INTERNAL_ORIGIN}/health`, { method: "GET" }));
  }

  if (url.pathname === "/scan") {
    if (request.method !== "POST")
      return jsonResponse({ error: "method_not_allowed" }, 405, { allow: "POST" });
    const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/octet-stream")
      return jsonResponse({ error: "invalid_content_type" }, 415);
    const declaredChecksum = request.headers.get("x-document-checksum-sha256");
    if (!validChecksum(declaredChecksum)) return jsonResponse({ error: "invalid_checksum" }, 400);
    const declaredLength = request.headers.get("content-length");
    if (declaredLength !== null) {
      if (!/^\d+$/.test(declaredLength.trim()))
        return jsonResponse({ error: "invalid_content_length" }, 400);
      if (Number(declaredLength) > MAX_INPUT_BYTES)
        return jsonResponse({ error: "payload_too_large" }, 413);
    }
    const bounded = await readBounded(request.body);
    if (!bounded.ok) return jsonResponse({ error: bounded.error }, bounded.status);
    const actualChecksum = await sha256Hex(bounded.bytes);
    if (actualChecksum !== declaredChecksum)
      return jsonResponse({ error: "checksum_mismatch" }, 400);
    return stub.fetch(
      new Request(`${INTERNAL_ORIGIN}/scan`, {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-document-checksum-sha256": actualChecksum,
        },
        body: bounded.bytes,
      }),
    );
  }

  if (url.pathname.startsWith("/receipt/")) {
    const reference = url.pathname.slice("/receipt/".length);
    if (reference.includes("/") || !REFERENCE_PATTERN.test(reference))
      return jsonResponse({ error: "not_found" }, 404);
    if (request.method !== "GET")
      return jsonResponse({ error: "method_not_allowed" }, 405, { allow: "GET" });
    return stub.fetch(new Request(`${INTERNAL_ORIGIN}/receipt/${reference}`, { method: "GET" }));
  }

  return jsonResponse({ error: "not_found" }, 404);
}
