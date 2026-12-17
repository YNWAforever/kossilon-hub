import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { validReceipt } from "../../src/features/trust/recovery-http.ts";
import {
  buildRecoveryReceipt,
  evidenceSchema,
  sendSignedReceipt,
  type RecoveryEvidence,
} from "./receipt.ts";

const now = new Date("2026-12-15T12:00:00.000Z");
const scope = "a".repeat(64);
const key = "k".repeat(32);
const capture: RecoveryEvidence = {
  kind: "capture",
  scope,
  observedAt: "2026-12-15T11:59:30.000Z",
  archiveSha256: "b".repeat(64),
  archiveBytes: 1200,
  databaseSha256: "c".repeat(64),
  storageSha256: "d".repeat(64),
  objects: 4,
};

test("builds strict capture, failed-capture and restore receipts with generated identity", () => {
  const receipt = buildRecoveryReceipt(capture, {
    now,
    id: "4a7f1863-c2e4-4eef-a2ca-fd75d267cd4e",
  });
  assert.deepEqual(receipt, {
    version: 1,
    id: "4a7f1863-c2e4-4eef-a2ca-fd75d267cd4e",
    submittedAt: "2026-12-15T12:00:00.000Z",
    ...capture,
  });
  const failed = buildRecoveryReceipt(
    { kind: "capture-failed", scope, observedAt: "2026-12-15T11:59:40.000Z" },
    { now, id: "85f21c8b-d592-48a1-845c-157b9fa2fc95" },
  );
  assert.equal(failed.kind, "capture-failed");
  const restore = buildRecoveryReceipt(
    {
      kind: "restore",
      isolated: true,
      scope,
      observedAt: "2026-12-15T11:59:50.000Z",
      captureId: receipt.id,
      archiveSha256: capture.archiveSha256,
      databaseSha256: capture.databaseSha256,
      storageSha256: capture.storageSha256,
      objects: capture.objects,
    },
    { now, id: "498f0154-a39a-43f8-91dd-258a2cba89a4" },
  );
  assert.equal(restore.kind, "restore");
  assert.deepEqual(validReceipt(restore, now.getTime()), restore);
});

test("requires explicit isolation even for a partially verified restore", () => {
  const evidence = {
    kind: "restore",
    scope,
    observedAt: now.toISOString(),
    captureId: "4a7f1863-c2e4-4eef-a2ca-fd75d267cd4e",
    archiveSha256: capture.archiveSha256,
    databaseSha256: capture.databaseSha256,
    storageSha256: null,
    objects: null,
  };
  assert.throws(() => buildRecoveryReceipt(evidence, { now }), /malformed/);
  assert.throws(() => buildRecoveryReceipt({ ...evidence, isolated: false }, { now }), /malformed/);
  const receipt = buildRecoveryReceipt({ ...evidence, isolated: true }, { now });
  assert.deepEqual(validReceipt(receipt, now.getTime()), receipt);
});

test("refuses unsafe, stale, future or ambiguous evidence", () => {
  const malformed = [
    { ...capture, scope: "short" },
    { ...capture, archiveBytes: 0 },
    { ...capture, secret: "forbidden" },
    { kind: "capture-failed", scope, observedAt: now.toISOString(), archiveBytes: 1 },
  ];
  for (const value of malformed) {
    assert.equal(evidenceSchema.safeParse(value).success, false);
    assert.throws(() => buildRecoveryReceipt(value, { now }));
  }
  for (const observedAt of ["2026-12-15T12:01:00.000Z", "2026-12-15T11:00:00.000Z"]) {
    assert.throws(() => buildRecoveryReceipt({ ...capture, observedAt }, { now }));
  }
});

test("signs the exact transmitted bytes and refuses redirects", async () => {
  const receipt = buildRecoveryReceipt(capture, {
    now,
    id: "c04c8494-d65d-4769-b128-a24a9af7e8d8",
  });
  let observed: Request | undefined;
  const result = await sendSignedReceipt({
    endpoint: "https://app.example.test/api/trust/recovery",
    secret: key,
    receipt,
    timeoutMs: 2000,
    fetcher: async (input, init) => {
      observed = new Request(input, init);
      return new Response('{"ok":true}', { status: 201 });
    },
  });
  assert.deepEqual(result, { ok: true, status: 201 });
  assert.equal(observed?.redirect, "manual");
  assert.equal(observed?.headers.get("content-type"), "application/json");
  const body = await observed!.text();
  assert.equal(
    observed?.headers.get("x-kossilon-signature"),
    createHmac("sha256", key).update(body).digest("hex"),
  );
});

test("reports a non-success response without claiming the receipt was recorded", async () => {
  const receipt = buildRecoveryReceipt(capture, {
    now,
    id: "f39cc277-1ea1-43a5-94c1-ae9cc6ce35af",
  });
  const result = await sendSignedReceipt({
    endpoint: "https://app.example.test/api/trust/recovery",
    secret: key,
    receipt,
    fetcher: async () => new Response("private-provider-detail", { status: 409 }),
  });
  assert.deepEqual(result, { ok: false, status: 409 });
  assert.equal(JSON.stringify(result).includes("private-provider-detail"), false);
});

test("refuses unsafe endpoints, short secrets and ambiguous receipt clocks", async () => {
  const receipt = buildRecoveryReceipt(capture, {
    now,
    id: "b32538a8-f40e-4b8c-8b70-85a7a9c67859",
  });
  for (const endpoint of [
    "http://app.example.test/api/trust/recovery",
    "https://app.example.test/api/trust/recovery?token=bad",
    "https://app.example.test/api/trust/recovery#fragment",
    "https://user:password@app.example.test/api/trust/recovery",
  ]) {
    await assert.rejects(
      sendSignedReceipt({ endpoint, secret: key, receipt, fetcher: async () => new Response() }),
      (error: Error) => !error.message.includes(endpoint) && !error.message.includes(key),
    );
  }
  await assert.rejects(
    sendSignedReceipt({
      endpoint: "https://app.example.test/api/trust/recovery",
      secret: "short",
      receipt,
      fetcher: async () => new Response(),
    }),
    /secret/i,
  );
});
