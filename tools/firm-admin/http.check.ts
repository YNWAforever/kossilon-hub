import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startConsole } from "./server.ts";
import { bindings } from "./model.ts";
import { createHash } from "node:crypto";
import { recoveryWorkspaceFor } from "./backup-monitor.ts";

test("generic firm roles, stale links, cross-origin and malformed requests have no authority", async () => {
  const dir = mkdtempSync(join(tmpdir(), "admin-http-"));
  let calls = 0;
  const app = await startConsole(
    dir,
    async () => {
      calls++;
      throw Error("unavailable");
    },
    new Map(),
  );
  try {
    const [origin, code] = app.url.split("/#");
    const headers = { "Content-Type": "application/json", origin };
    const session = () =>
      fetch(origin + "/session", { method: "POST", headers, body: JSON.stringify({ code }) });
    const res = await session();
    assert.equal(res.status, 200);
    const { token } = await res.json();
    assert.equal((await session()).status, 403);
    const url = origin + "/firms";
    assert.equal((await fetch(url)).status, 403);
    const payload = JSON.stringify({ action: "create", firm: "alpha", plan: "starter" });
    const auth = { ...headers, authorization: "Bearer " + token };
    for (const h of [
      headers,
      { ...headers, authorization: "Bearer Admin" },
      { ...auth, origin: "https://other.example.invalid" },
    ])
      assert.equal((await fetch(url, { method: "POST", headers: h, body: payload })).status, 403);
    for (const body of [
      "{",
      "x".repeat(4097),
      JSON.stringify({ ...JSON.parse(payload), cron: true }),
    ])
      assert.equal((await fetch(url, { method: "POST", headers: auth, body })).status, 400);
    assert.equal(calls, 0);
    assert.deepEqual(await (await fetch(url, { headers: auth })).json(), []);
    const results = await Promise.all(
      [1, 2].map(() =>
        fetch(url, { method: "POST", headers: auth, body: payload }).then((x) => x.json()),
      ),
    );
    assert.equal(results[0].id, results[1].id);
    assert.equal(calls, 1);
    const list = await (await fetch(url, { headers: auth })).text();
    assert(!list.includes("unavailable") && !list.includes(token));
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("subscription actions require a current ready revision and conflicts return 409", async () => {
  const dir = mkdtempSync(join(tmpdir(), "admin-sub-http-"));
  const app = await startConsole(
    dir,
    async (step, f) =>
      step === "verify"
        ? {
            ...bindings(f),
            activeReminders: 0,
            contacts: 0,
            outbox: 0,
            companies: 1,
            protected: true,
            dispatch: false,
            cron: false,
          }
        : undefined,
    new Map(),
  );
  try {
    const [origin, code] = app.url.split("/#");
    const headers = { "Content-Type": "application/json", origin };
    const { token } = await (
      await fetch(origin + "/session", { method: "POST", headers, body: JSON.stringify({ code }) })
    ).json();
    const auth = { ...headers, authorization: "Bearer " + token };
    const send = async (data: unknown) =>
      fetch(origin + "/firms", { method: "POST", headers: auth, body: JSON.stringify(data) });
    const { id } = await (await send({ action: "create", firm: "gamma", plan: "starter" })).json();
    let firm;
    for (let i = 0; i < 50; i++) {
      [firm] = await (await fetch(origin + "/firms", { headers: auth })).json();
      if (firm.status === "ready") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(firm.status, "ready");
    assert.equal(firm.subscription.status, "trialing");
    const cmd = { action: "activate", id, revision: firm.subscription.revision };
    assert.equal(
      (await fetch(origin + "/firms", { method: "POST", headers, body: JSON.stringify(cmd) }))
        .status,
      403,
    );
    assert.equal((await send({ ...cmd, unexpected: true })).status, 400);
    assert.equal((await send({ ...cmd, revision: 99 })).status, 409);
    assert.equal((await send(cmd)).status, 202);
    assert.equal((await send(cmd)).status, 409);
    [firm] = await (await fetch(origin + "/firms", { headers: auth })).json();
    assert.equal(firm.subscription.status, "active");
    assert.equal(firm.subscription.revision, 2);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("backup operations require operator authority, exact revisions and provider-verified restore receipts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "admin-backup-http-"));
  const capture = {
    archive: new Uint8Array([80, 71, 68, 77, 80, 1]),
    storage: new TextEncoder().encode(
      JSON.stringify({
        objects: [{ path: "owner", content: "fictional", sha256: "c".repeat(64) }],
      }),
    ),
    database: {
      tables: 71,
      migrations: 56,
      ledgerSha256: "b".repeat(64),
      companies: 1,
      annualReturns: 1,
      contacts: 0 as const,
      activeReminders: 0 as const,
      outbox: 0 as const,
    },
  };
  const sha = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
  let verifyCalls = 0;
  const app = await startConsole(
    dir,
    async (step, f) =>
      step === "verify"
        ? {
            ...bindings(f),
            activeReminders: 0,
            contacts: 0,
            outbox: 0,
            companies: 1,
            protected: true,
            dispatch: false,
            cron: false,
          }
        : undefined,
    new Map(),
    {
      createBackup: async () => capture,
      verifyBackup: async (_firm, snapshot, archive, storage) => {
        verifyCalls++;
        return {
          archiveSha256: sha(archive),
          storageSha256: sha(storage),
          database: snapshot.database!,
          recoveryWorkspace: recoveryWorkspaceFor(snapshot.id),
        };
      },
    },
  );
  const waitFor = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (done(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    throw Error("Timed out");
  };
  try {
    const [origin, code] = app.url.split("/#");
    const headers = { "Content-Type": "application/json", origin };
    const { token } = await (
      await fetch(origin + "/session", { method: "POST", headers, body: JSON.stringify({ code }) })
    ).json();
    const auth = { ...headers, authorization: "Bearer " + token };
    assert.equal((await fetch(origin + "/backups")).status, 403);
    assert.equal(
      (await fetch(origin + "/backups", { method: "POST", headers, body: "{}" })).status,
      403,
    );
    const post = (path: string, body: unknown) =>
      fetch(origin + path, { method: "POST", headers: auth, body: JSON.stringify(body) });
    const { id } = await (
      await post("/firms", { action: "create", firm: "foxtrot", plan: "starter" })
    ).json();
    const list = async () => (await fetch(origin + "/backups", { headers: auth })).json();
    const firm = await waitFor(
      async () => (await (await fetch(origin + "/firms", { headers: auth })).json())[0],
      (value) => value.status === "ready",
    );
    let [state] = await list();
    assert.equal(state.firmId, id);
    assert.equal(state.revision, 1);
    assert.deepEqual(state.snapshots, []);
    assert(state.revision && firm.receipt);
    const backup = { action: "backup", firmId: id, revision: 1 };
    for (const bad of [
      { ...backup, revision: 9 },
      { ...backup, revision: 1, path: "arbitrary" },
    ])
      assert([400, 409].includes((await post("/backups", bad)).status));
    assert.equal((await post("/backups", backup)).status, 202);
    assert.equal((await post("/backups", backup)).status, 409);
    [state] = await waitFor(
      list,
      (value) => value[0].snapshots[0] && value[0].snapshots[0].job === null,
    );
    const snapshot = state.snapshots[0];
    assert.equal(snapshot.status, "unverified");
    assert.equal(snapshot.storage.objects, 1);
    const verify = {
      action: "verifyBackup",
      firmId: id,
      revision: state.revision,
      backupId: snapshot.id,
    };
    assert.equal(
      (await post("/backups", { ...verify, backupId: "11111111-1111-4111-8111-111111111111" }))
        .status,
      409,
    );
    assert.equal((await post("/backups", { ...verify, revision: state.revision + 1 })).status, 409);
    assert.equal((await post("/backups", verify)).status, 202);
    assert.equal((await post("/backups", verify)).status, 409);
    [state] = await waitFor(list, (value) => value[0].snapshots[0].status === "verified");
    assert.equal(state.snapshots[0].verificationAttempts, 1);
    assert.equal(verifyCalls, 1);
    assert.equal(state.snapshots[0].archive.bytes, capture.archive.byteLength);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
