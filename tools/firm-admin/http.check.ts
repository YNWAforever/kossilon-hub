import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startConsole } from "./server.ts";
import { bindings } from "./model.ts";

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
