import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { handleApi } from "./handler.ts";
import { MAX_INPUT_BYTES, parseContainerScanResult } from "./policy.ts";

const secret = "unit-test-only-bearer-value-not-for-deployment";
const cleanDigest = createHash("sha256").update("fictional bytes").digest("hex");
const reference = "e7-clamav-00000000-0000-4000-8000-000000000001";

function digest(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fakeEnv(
  reply: (request: Request) => Promise<Response> | Response = () => json({ ok: true }),
) {
  const calls: { name: string; request: Request }[] = [];
  return {
    calls,
    env: {
      SCANNER_API_KEY: secret,
      SCANNER: {
        getByName(name: string) {
          return {
            async fetch(request: Request) {
              calls.push({ name, request });
              return reply(request);
            },
          };
        },
      },
    },
  };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function authorized(path: string, init: RequestInit = {}) {
  return new Request(`https://scanner.example.invalid${path}`, {
    ...init,
    headers: { authorization: `Bearer ${secret}`, ...(init.headers ?? {}) },
  });
}

test("requires a configured secret and a matching bearer on every public route", async () => {
  const cases: Request[] = [
    new Request("https://scanner.example.invalid/scan", { method: "POST" }),
    authorized("/scan", { method: "POST", headers: { authorization: "Bearer wrong" } }),
    new Request(`https://scanner.example.invalid/receipt/${reference}`),
    new Request("https://scanner.example.invalid/health"),
    new Request("https://scanner.example.invalid/health", {
      headers: { authorization: `Bearer ${secret}x` },
    }),
  ];
  for (const request of cases) {
    const { env, calls } = fakeEnv();
    const response = await handleApi(request, env);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: "unauthorized" });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 0);
  }
  for (const key of ["", "short", undefined]) {
    const response = await handleApi(authorized("/health"), {
      ...fakeEnv().env,
      SCANNER_API_KEY: key as string,
    });
    assert.equal(response.status, 503);
    assert.equal(await response.text().then((text) => text.includes(secret)), false);
  }
});

test("rejects wrong methods, media types, digest headers and excessive bodies before forwarding", async () => {
  const { env, calls } = fakeEnv();
  const invalid: [Request, number][] = [
    [authorized("/scan"), 405],
    [
      authorized("/scan", {
        method: "POST",
        body: new Uint8Array([1]),
        headers: { "content-type": "text/plain" },
      }),
      415,
    ],
    [
      authorized("/scan", {
        method: "POST",
        body: new Uint8Array([1]),
        headers: {
          "content-type": "application/octet-stream",
          "x-document-checksum-sha256": "not-a-digest",
        },
      }),
      400,
    ],
    [
      authorized("/scan", {
        method: "POST",
        body: new Uint8Array([1]),
        headers: {
          "content-type": "application/octet-stream",
          "x-document-checksum-sha256": "a".repeat(64),
          "content-length": String(MAX_INPUT_BYTES + 1),
        },
      }),
      413,
    ],
    [
      authorized("/scan", {
        method: "POST",
        headers: {
          "content-type": "application/octet-stream",
          "x-document-checksum-sha256":
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
        },
      }),
      400,
    ],
    [
      authorized("/scan", {
        method: "POST",
        body: new Uint8Array(MAX_INPUT_BYTES + 1),
        headers: {
          "content-type": "application/octet-stream",
          "x-document-checksum-sha256": "a".repeat(64),
          "content-length": "1",
        },
      }),
      413,
    ],
  ];
  for (const [request, status] of invalid) {
    const response = await handleApi(request, env);
    assert.equal(response.status, status);
    assert.equal((await response.json()).error.length > 0, true);
  }
  assert.equal(calls.length, 0);
});

test("forwards only bounded bytes and the verified digest to the primary Durable Object", async () => {
  const bytes = new TextEncoder().encode("fictional-generated-sample");
  const { env, calls } = fakeEnv(() => json({ verdict: "clean", reference, provider: "ClamAV" }));
  const response = await handleApi(
    authorized("/scan", {
      method: "POST",
      body: bytes,
      headers: {
        "content-type": "application/octet-stream; charset=binary",
        "x-document-checksum-sha256": digest(bytes),
        "x-document-file-name": "e7-fiction.bin",
        "x-document-content-type": "image/png",
      },
    }),
    env,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { verdict: "clean", reference, provider: "ClamAV" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, "primary");
  const forwarded = calls[0].request;
  assert.equal(forwarded.url, "https://scanner.internal/scan");
  assert.equal(forwarded.method, "POST");
  assert.equal(forwarded.headers.get("authorization"), null);
  assert.equal(forwarded.headers.get("x-document-file-name"), null);
  assert.equal(forwarded.headers.get("x-document-content-type"), null);
  assert.equal(forwarded.headers.get("x-document-checksum-sha256"), digest(bytes));
  assert.deepEqual(new Uint8Array(await forwarded.arrayBuffer()), bytes);
});

test("authenticated health and exact receipt lookups use the Durable Object without forwarding credentials", async () => {
  const receipt = {
    reference,
    provider: "ClamAV",
    engine: "ClamAV 1.4.7/28210",
    verdict: "clean",
    bytes: 15,
    inputSha256: cleanDigest,
  };
  const { env, calls } = fakeEnv((request) => {
    const path = new URL(request.url).pathname;
    if (path === "/health") return json({ status: "ready", engine: receipt.engine });
    if (path === `/receipt/${reference}`) return json(receipt);
    return json({ error: "not_found" }, 404);
  });
  const health = await handleApi(authorized("/health"), env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, "ready");
  const found = await handleApi(authorized(`/receipt/${reference}`), env);
  assert.equal(found.status, 200);
  assert.deepEqual(await found.json(), receipt);
  assert.equal(calls.length, 2);
  assert(
    calls.every(({ name, request }) => name === "primary" && !request.headers.has("authorization")),
  );
  for (const [path, method, expected] of [
    ["/receipt/not-a-reference", "GET", 404],
    [`/receipt/${reference}`, "POST", 405],
    ["/health", "POST", 405],
    ["/", "GET", 404],
  ] as const) {
    const response = await handleApi(authorized(path, { method }), env);
    assert.equal(response.status, expected);
  }
  assert.equal(calls.length, 2);
});

test("strictly translates the internal ClamAV result and rejects unexpected provider fields", () => {
  assert.deepEqual(
    parseContainerScanResult(
      { verdict: "clean", engine: "ClamAV 1.4.7/28210", inputSha256: cleanDigest },
      cleanDigest,
    ),
    { verdict: "clean", engine: "ClamAV 1.4.7/28210", inputSha256: cleanDigest },
  );
  assert.deepEqual(
    parseContainerScanResult(
      {
        verdict: "infected",
        signature: "E7.Fictional.Scanner.Test",
        engine: "ClamAV 1.4.7/28210",
        inputSha256: cleanDigest,
      },
      cleanDigest,
    ),
    {
      verdict: "infected",
      signature: "E7.Fictional.Scanner.Test",
      engine: "ClamAV 1.4.7/28210",
      inputSha256: cleanDigest,
    },
  );
  for (const value of [
    null,
    "clean",
    { verdict: "clean" },
    { verdict: "clean", engine: "", inputSha256: cleanDigest },
    { verdict: "clean", engine: "ClamAV", inputSha256: "0".repeat(64) },
    { verdict: "infected", engine: "ClamAV", inputSha256: cleanDigest },
    { verdict: "clean", engine: "ClamAV", inputSha256: cleanDigest, reference: "unexpected" },
    { verdict: "clean", engine: "ClamAV 1.4.7\n", inputSha256: cleanDigest },
  ])
    assert.equal(parseContainerScanResult(value, cleanDigest), null);
});
