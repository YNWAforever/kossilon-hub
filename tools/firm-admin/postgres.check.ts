import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Registry } from "./registry.ts";
import { localProvider } from "./local-provider.ts";
import { bindings, steps } from "./model.ts";

test("two actual offline Postgres workspaces survive step replay and verify independent records", async () => {
  const root = mkdtempSync(join(tmpdir(), "comsec-pg-"));
  const r = new Registry(root);
  const provider = await localProvider();
  try {
    for (const firm of ["alpha", "beta"]) r.submit({ action: "create", firm, plan: "starter" });
    await r.drain(provider.run);
    for (const f of r.list()) {
      assert.equal(f.status, "ready", `${f.firm} stopped at ${f.step}`);
      assert.deepEqual(f.receipt, {
        ...bindings(f),
        activeReminders: 0,
        contacts: 0,
        outbox: 0,
        companies: 1,
        protected: true,
        cron: false,
        dispatch: false,
      });
      for (const step of steps) {
        const result = await provider.run(step, f);
        if (step === "verify") assert.deepEqual(result, f.receipt);
      }
    }
    const [a, b] = r.list();
    await provider.dispose(a);
    await assert.rejects(provider.run("verify", a));
    r.submit({ action: "verify", id: a.id, attempt: a.attempt });
    await r.drain(provider.run);
    const [lost] = r.list();
    assert.equal(lost.status, "blocked");
    assert.equal(lost.step, "workspace");
    assert.equal(lost.receipt, null);
    r.submit({ action: "retry", id: a.id, attempt: lost.attempt });
    await r.drain(provider.run);
    assert.equal(r.list()[0].status, "ready");
    assert.deepEqual(await provider.run("verify", b), b.receipt);
  } finally {
    for (const f of r.list()) await provider.dispose(f);
    r.close();
    rmSync(root, { recursive: true, force: true });
  }
});
