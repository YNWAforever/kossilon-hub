import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Registry, SubscriptionConflict } from "./registry.ts";
import { subscriptionStatus, subscriptionEntitlement } from "./subscriptions.ts";
import { demoPlans } from "../../src/features/saas-demo/plans.ts";
import { bindings, steps, type Provider } from "./model.ts";

const request = { action: "create", firm: "alpha", plan: "starter" };
const ok: Provider = async (step, firm) =>
  step === "verify"
    ? {
        ...bindings(firm),
        activeReminders: 0,
        contacts: 0,
        outbox: 0,
        companies: 1,
        protected: true,
        dispatch: false,
        cron: false,
      }
    : undefined;
function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "comsec-firms-"));
  const registry = new Registry(root);
  t.after(() => {
    registry.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { registry, root };
}

test("accepts only approved fictional templates and never accepts a target or messaging field", (t) => {
  const { registry: r } = fixture(t);
  for (const bad of [
    null,
    { ...request, firm: "production" },
    { ...request, firm: "constructor" },
    { ...request, plan: "unknown" },
    { ...request, dispatch: true },
    { ...request, email: "fake@example.invalid" },
    { ...request, project: "other" },
    { action: "retry", id: "alpha" },
  ])
    assert.throws(() => r.submit(bad));
  assert.equal(r.list().length, 0);
});
test("one durable job per firm, independent resource identities, duplicate requests do not rerun", async (t) => {
  const { registry: r } = fixture(t);
  const one = r.submit(request);
  assert.equal(r.submit(request).id, one.id);
  assert.throws(() => r.submit({ ...request, plan: "business" }));
  const two = r.submit({ ...request, firm: "beta" });
  assert.notEqual(two.id, one.id);
  const calls: string[] = [];
  await r.drain(async (step, f) => {
    calls.push(step);
    return ok(step, f);
  });
  assert.deepEqual(calls, [...steps, ...steps]);
  assert.equal(r.submit(request).status, "ready");
  const [a, b] = r.list();
  assert(a.receipt && b.receipt);
  for (const k of ["workspace", "database", "issuer", "storage"] as const)
    assert.notEqual(a.receipt[k], b.receipt[k]);
  assert.equal(a.receipt.activeReminders, 0);
  assert.equal(a.history.length, steps.length + 1);
  assert.equal(a.status, "ready");
});
test("resumes from failed stage, removes raw errors, prevents stale retries and invalidates old readiness", async (t) => {
  const { registry: r } = fixture(t);
  const job = r.submit(request);
  r.submit({ ...request, firm: "beta" });
  await r.drain(async (step, f) => {
    if (step === "storage" && f.firm === "alpha") throw Error("private details");
    return ok(step, f);
  });
  const blocked = r.list().find((f) => f.id === job.id)!;
  assert.equal(blocked.status, "blocked");
  assert.equal(blocked.step, "storage");
  assert(!JSON.stringify(r.list()).includes("private details"));
  assert(r.list().some((f) => f.status === "ready"));
  const retry = { action: "retry", id: job.id, attempt: blocked.attempt };
  r.submit(retry);
  assert.throws(() => r.submit(retry));
  const calls: string[] = [];
  await r.drain(async (step, f) => {
    calls.push(step);
    return ok(step, f);
  });
  assert.deepEqual(calls, ["storage", "verify"]);
  const fresh = r.submit({ action: "verify", id: job.id, attempt: 2 });
  assert.equal(fresh.receipt, null);
  await r.drain(async () => {
    throw Error("lost");
  });
  assert.throws(() => r.submit(retry));
  assert.equal(r.list().find((f) => f.id === job.id)?.status, "blocked");
});
test("rejects swapped, unprotected, incomplete or unsafe provider receipts", async (t) => {
  const { registry: r } = fixture(t);
  let job = r.submit(request);
  for (const mutation of [
    { issuer: "other" },
    { storage: "public" },
    { database: "shared" },
    { workspace: "live" },
    { activeReminders: 1 },
    { contacts: 1 },
    { outbox: 1 },
    { protected: false },
    { cron: true },
    { dispatch: true },
    { companies: -1 },
    { extra: "private" },
  ]) {
    await r.drain(async (step, f) =>
      step === "verify"
        ? ({ ...(await ok(step, f)), ...mutation } as Awaited<ReturnType<Provider>>)
        : undefined,
    );
    const [failed] = r.list();
    assert.equal(failed.status, "blocked");
    assert.equal(failed.receipt, null);
    job = r.submit({ action: "retry", id: job.id, attempt: job.attempt });
  }
});
test("reopens interrupted work and rejects a concurrent registry owner", async (t) => {
  const { registry: r, root } = fixture(t);
  assert.throws(() => new Registry(root));
  const f = r.submit(request);
  r.close();
  const next = new Registry(root);
  t.after(() => next.close());
  await next.drain(ok);
  assert.equal(next.list()[0].id, f.id);
  assert.equal(next.list()[0].status, "ready");
  next.close();
});

test("a restarted provider repeats only the interrupted step and later steps", async (t) => {
  const { registry: r, root } = fixture(t);
  r.submit(request);
  const reached = Promise.withResolvers<void>();
  void r.drain(async (step) => {
    if (step === "identity") {
      reached.resolve();
      return new Promise(() => {});
    }
  });
  await reached.promise;
  r.close();
  const next = new Registry(root);
  try {
    const calls: string[] = [];
    await next.drain(async (step, f) => {
      calls.push(step);
      return ok(step, f);
    });
    assert.deepEqual(calls, ["identity", "storage", "verify"]);
    assert.equal(next.list()[0].status, "ready");
  } finally {
    next.close();
  }
});
test("rechecks saved readiness on restart and supports re-provisioning after scoped disposal", async (t) => {
  const { registry: r } = fixture(t);
  const job = r.submit(request);
  await r.drain(ok);
  r.recheckReady();
  assert.equal(r.list()[0].receipt, null);
  await r.drain(ok);
  assert.equal(r.list()[0].status, "ready");
  r.markDisposed(job.id);
  const [disposed] = r.list();
  assert.equal(disposed.receipt, null);
  assert.equal(disposed.status, "blocked");
  assert.equal(disposed.step, "workspace");
  r.submit({ action: "retry", id: job.id, attempt: disposed.attempt });
  await r.drain(ok);
  assert.equal(r.list()[0].status, "ready");
});

test("trial expiry is derived from the clock, activation is audited and stale revisions are rejected", async () => {
  const root = mkdtempSync(join(tmpdir(), "comsec-sub-"));
  let now = new Date("2026-12-01T02:00:00Z");
  const r = new Registry(root, { now: () => now });
  try {
    r.submit(request);
    await r.drain(ok);
    const f = r.list()[0];
    assert.equal(f.subscription.status, "trialing");
    assert.equal(f.subscription.trialEndsAt, "2026-12-15T02:00:00.000Z");
    now = new Date("2026-12-15T02:00:00.000Z");
    assert.equal(subscriptionStatus(f.subscription, now), "trial_expired");
    assert.equal(
      subscriptionEntitlement(f.subscription, demoPlans[f.plan].limit, now, f.receipt!.companies)
        .reason,
      "trial_expired",
    );
    const activate = { action: "activate", id: f.id, revision: f.subscription.revision };
    const updated = r.submit(activate);
    assert.equal(updated.subscription.status, "active");
    assert.equal(updated.subscription.revision, 2);
    assert.deepEqual(updated.subscription.history.at(-1), {
      at: now.toISOString(),
      event: "activated",
      from: "trialing",
      to: "active",
      plan: "starter",
      previousPlan: null,
    });
    assert.throws(() => r.submit(activate), SubscriptionConflict);
    assert.equal(r.list()[0].subscription.revision, 2);
  } finally {
    r.close();
    rmSync(root, { recursive: true, force: true });
  }
});
test("suspension pauses capacity, resume restores the prior status, cancel is terminal", async (t) => {
  const { registry: r } = fixture(t);
  const f = r.submit(request);
  assert.throws(
    () => r.submit({ action: "activate", id: f.id, revision: 1 }),
    SubscriptionConflict,
  );
  await r.drain(ok);
  let job = r.list()[0];
  job = r.submit({ action: "activate", id: job.id, revision: job.subscription.revision });
  const usage = () =>
    subscriptionEntitlement(job.subscription, demoPlans[job.plan].limit, new Date(), 0);
  assert.equal(usage().canAdd, true);
  job = r.submit({ action: "suspend", id: job.id, revision: job.subscription.revision });
  assert.equal(job.subscription.status, "suspended");
  assert.equal(job.subscription.suspendedFrom, "active");
  assert.equal(usage().reason, "suspended");
  assert.throws(
    () => r.submit({ action: "suspend", id: job.id, revision: job.subscription.revision }),
    SubscriptionConflict,
  );
  job = r.submit({ action: "resume", id: job.id, revision: job.subscription.revision });
  assert.equal(job.subscription.status, "active");
  assert.equal(job.subscription.suspendedFrom, null);
  job = r.submit({ action: "cancel", id: job.id, revision: job.subscription.revision });
  assert.equal(job.subscription.status, "cancelled");
  assert.equal(usage().reason, "cancelled");
  for (const action of ["activate", "suspend", "resume", "cancel"] as const)
    assert.throws(
      () => r.submit({ action, id: job.id, revision: job.subscription.revision }),
      SubscriptionConflict,
    );
  assert.throws(
    () =>
      r.submit({
        action: "changePlan",
        id: job.id,
        revision: job.subscription.revision,
        plan: "business",
      }),
    SubscriptionConflict,
  );
  assert.equal(r.list()[0].receipt?.companies, 1);
  assert.equal(r.list()[0].subscription.history.length, 5);
});
test("upgrade and eligible downgrade are atomic and audited; changing below verified usage is denied", async () => {
  const root = mkdtempSync(join(tmpdir(), "comsec-plan-"));
  const r = new Registry(root);
  try {
    r.submit(request);
    await r.drain(async (step, f) => {
      const receipt = await ok(step, f);
      return receipt ? { ...receipt, companies: f.firm === "alpha" ? 120 : 1 } : undefined;
    });
    let job = r.list()[0];
    job = r.submit({
      action: "changePlan",
      id: job.id,
      revision: job.subscription.revision,
      plan: "business",
    });
    assert.equal(job.plan, "business");
    assert.equal(job.subscription.status, "trialing");
    assert.equal(job.subscription.history.at(-1)?.previousPlan, "starter");
    assert.throws(
      () =>
        r.submit({
          action: "changePlan",
          id: job.id,
          revision: job.subscription.revision,
          plan: "starter",
        }),
      SubscriptionConflict,
    );
    assert.equal(r.list()[0].plan, "business");
    assert.equal(r.list()[0].subscription.revision, 2);
    job = r.submit({
      action: "changePlan",
      id: job.id,
      revision: job.subscription.revision,
      plan: "professional",
    });
    assert.equal(job.plan, "professional");
    assert.equal(r.list()[0].receipt?.companies, 120);
    r.submit({ action: "create", firm: "beta", plan: "starter" });
    await r.drain(ok);
    job = r.list().find((j) => j.firm === "beta")!;
    job = r.submit({
      action: "changePlan",
      id: job.id,
      revision: job.subscription.revision,
      plan: "professional",
    });
    assert.equal(job.plan, "professional");
  } finally {
    r.close();
    rmSync(root, { recursive: true, force: true });
  }
});
