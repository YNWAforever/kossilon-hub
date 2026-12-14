import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { hostedBoundary, createPlan, validatePlan, planSchema } from "./guards.ts";
import {
  HostedRehearsal,
  RunExists,
  cleanupRehearsal,
  journalPath,
  validateEvidence,
  validateTarget,
  validateResource,
  type HostedProvider,
  type ProviderId,
  type TargetEvidence,
  type ProviderEvidence,
  type Resource,
} from "./orchestrator.ts";

const runId = "20261215-abcdef12";
const plan = createPlan("alpha", runId, new Date("2026-12-15T00:00:00Z"));
const ids: Record<ProviderId, string> = {
  vercel: "prj_E5eAlphaTrial123",
  neon: "patient-dawn-12345678",
  r2: "kossilon-e5e-20261215-abcdef12-alpha",
};
const targets: Record<ProviderId, TargetEvidence> = {
  vercel: {
    provider: "vercel",
    teamId: hostedBoundary.vercel.teamId,
    slug: hostedBoundary.vercel.teamSlug,
  },
  neon: { provider: "neon", orgId: hostedBoundary.neon.orgId, plan: "free" },
  r2: { provider: "r2", accountId: hostedBoundary.cloudflare.accountId },
};
function evidence(id: ProviderId, name: string): ProviderEvidence {
  if (id === "vercel")
    return {
      provider: "vercel",
      id: ids.vercel,
      name,
      teamId: hostedBoundary.vercel.teamId,
      protected: true,
      deployments: 0,
      aliases: 0,
      envs: 0,
    };
  if (id === "neon")
    return {
      provider: "neon",
      id: ids.neon,
      name,
      orgId: hostedBoundary.neon.orgId,
      plan: "free",
      region: hostedBoundary.neon.region,
      pgVersion: 18,
      branches: 1,
    };
  return {
    provider: "r2",
    name,
    accountId: hostedBoundary.cloudflare.accountId,
    publicAccess: false,
  };
}
type FakeOptions = {
  existing?: boolean;
  createFailsAfterCreate?: boolean;
  createFailsBefore?: boolean;
  inspectFails?: boolean;
  destroyFails?: number;
  createHang?: boolean;
};
function fake(id: ProviderId, log: string[], opts: FakeOptions = {}) {
  let exists = !!opts.existing;
  let destroyFailures = opts.destroyFails ?? 0;
  const provider: HostedProvider = {
    id,
    async checkTarget() {
      log.push(id + ":target");
      return targets[id];
    },
    async find(p: typeof plan) {
      log.push(id + ":find");
      return exists ? { id: ids[id], name: p.name } : null;
    },
    async create(p: typeof plan) {
      log.push(id + ":create");
      if (opts.createFailsBefore) throw Error("SECRET host response token=abc at /private/path");
      exists = true;
      if (opts.createFailsAfterCreate) throw Error("SECRET ambiguous create at /private/path");
      return { id: ids[id], name: p.name };
    },
    async inspect(_p: typeof plan, resource: Resource) {
      log.push(id + ":inspect");
      if (opts.inspectFails) throw Error("SECRET inspect failure token=abc");
      return evidence(id, resource.name);
    },
    async destroy(_p: typeof plan, resource: Resource) {
      log.push(id + ":destroy:" + resource.name);
      if (destroyFailures-- > 0) throw Error("SECRET cleanup failure");
      exists = false;
    },
  };
  return { provider, present: () => exists };
}
function providers(log: string[], overrides: Partial<Record<ProviderId, FakeOptions>> = {}) {
  return (["vercel", "neon", "r2"] as const).map((id) => fake(id, log, overrides[id]));
}
function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "hosted-rehearsal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const fixedNow = () => new Date("2026-12-15T01:00:00Z");

test("the closed sandbox policy derives unique names and accepts no arbitrary provider targets", () => {
  assert.equal(plan.name, "kossilon-e5e-20261215-abcdef12-alpha");
  assert.equal(plan.providers.vercel.team, "ynwaforevers-projects");
  assert.equal(plan.providers.neon.orgId, hostedBoundary.neon.orgId);
  assert.equal(plan.providers.r2.location, "apac");
  assert(hostedBoundary.neon.forbiddenPlans.includes("launch"));
  assert.equal(validatePlan(plan).name, plan.name);
  for (const bad of [
    null,
    { ...plan, name: "kossilon-hub" },
    { ...plan, name: plan.name.replace("alpha", "production") },
    { ...plan, runId: "20261215-ABCDEF12" },
    { ...plan, firm: "production" },
    { ...plan, providers: { ...plan.providers, vеrсel: {} } },
    { ...plan, domain: "example.com" },
  ])
    assert.throws(() => planSchema.parse(bad));
  assert.throws(() => createPlan("alpha", "latest", new Date()));
  assert.throws(() => createPlan("production" as "alpha", runId, new Date()));
});
test("identity and evidence guards reject live teams, paid Neon plans, public buckets and mismatched names", () => {
  for (const target of Object.values(targets)) assert.deepEqual(validateTarget(target), target);
  assert.throws(() =>
    validateTarget({ provider: "vercel", teamId: "team_fimmick", slug: "fimmick" }),
  );
  assert.throws(() =>
    validateTarget({ provider: "neon", orgId: hostedBoundary.neon.orgId, plan: "launch" }),
  );
  assert.throws(() => validateTarget({ provider: "neon", orgId: "org_withered", plan: "free" }));
  assert.throws(() => validateTarget({ provider: "r2", accountId: "other" }));
  for (const id of ["vercel", "neon", "r2"] as const) {
    const good = evidence(id, plan.name);
    assert.deepEqual(validateEvidence(good, plan), good);
    assert.throws(() => validateEvidence({ ...good, name: "kossilon-hub" }, plan));
    assert.throws(() => validateEvidence({ ...good, token: "private" }, plan));
  }
  const v = evidence("vercel", plan.name);
  assert.throws(() => validateEvidence({ ...v, protected: false }, plan));
  assert.throws(() =>
    validateEvidence({ ...v, provider: "vercel", name: plan.name, teamId: "team_fimmick" }, plan),
  );
  const n = evidence("neon", plan.name);
  assert.throws(() => validateEvidence({ ...n, plan: "launch" }, plan));
  assert.throws(() => validateEvidence({ ...n, pgVersion: 17 }, plan));
  assert.throws(() => validateEvidence({ ...n, branches: 2 }, plan));
  const r = evidence("r2", plan.name);
  assert.throws(() => validateEvidence({ ...r, publicAccess: true }, plan));
  assert.throws(() => validateResource("vercel", plan, { id: ids.vercel, name: "other" }));
  assert.throws(() => validateResource("neon", plan, { id: "wrong", name: plan.name }));
});
test("successful rehearsal validates all targets and absence before creating, verifies evidence, then cleans in reverse", async (t) => {
  const root = fixture(t);
  const log: string[] = [];
  const fakes = providers(log);
  const rehearsal = new HostedRehearsal(
    root,
    fakes.map((x) => x.provider),
    { now: fixedNow },
  );
  const record = await rehearsal.run("alpha", { runId });
  assert.equal(record.state, "cleaned");
  assert.equal(record.verified, true);
  assert.equal(record.failure, null);
  assert.equal(record.steps.length, 3);
  const firstCreate = log.findIndex((x) => x.endsWith(":create"));
  assert(firstCreate > 0);
  for (const id of ["vercel", "neon", "r2"]) {
    assert(log.indexOf(id + ":target") < firstCreate);
    assert(log.indexOf(id + ":find") < firstCreate);
  }
  assert.deepEqual(
    log.filter((x) => x.endsWith(":create") || x.endsWith(":destroy") || x.includes(":destroy:")),
    [
      "vercel:create",
      "neon:create",
      "r2:create",
      "r2:destroy:" + plan.name,
      "neon:destroy:" + plan.name,
      "vercel:destroy:" + plan.name,
    ],
  );
  assert(fakes.every((x) => !x.present()));
  assert(record.steps.every((x) => x.status === "deleted" && x.evidence));
  assert.deepEqual(
    record.steps.map((x) => x.evidence),
    [evidence("vercel", plan.name), evidence("neon", plan.name), evidence("r2", plan.name)],
  );
  assert.equal(journalPath(root, runId).endsWith(runId + ".json"), true);
  const saved = readFileSync(journalPath(root, runId), "utf8");
  assert(!saved.includes("SECRET") && !saved.includes("token"));
  assert.deepEqual(JSON.parse(saved), record);
  await assert.rejects(() => rehearsal.run("alpha", { runId }), RunExists);
  assert.equal(
    (
      await cleanupRehearsal(
        root,
        runId,
        fakes.map((x) => x.provider),
      )
    ).state,
    "cleaned",
  );
});
test("a preflight collision or wrong provider identity performs no creation and no deletion", async (t) => {
  for (const mode of ["existing", "identity"] as const) {
    const root = fixture(t);
    const log: string[] = [];
    const fakes = providers(log, { r2: { existing: true } });
    const chosen = fakes.map((x) =>
      mode === "identity" && x.provider.id === "neon"
        ? { ...x.provider, checkTarget: async () => targets.vercel }
        : x.provider,
    );
    const record = await new HostedRehearsal(root, chosen, { now: fixedNow }).run("alpha", {
      runId,
    });
    assert.equal(record.state, "rejected");
    assert.equal(record.verified, false);
    assert(record.steps.every((x) => x.status === "pending" && x.resource === null));
    assert(!log.some((x) => x.includes("create") || x.includes("destroy")));
    assert(!JSON.stringify(record).includes("SECRET"));
  }
});
test("failure during create rolls back known and ambiguously created resources without exposing raw errors", async (t) => {
  const root = fixture(t);
  const log: string[] = [];
  const fakes = providers(log, { neon: { createFailsAfterCreate: true } });
  const record = await new HostedRehearsal(
    root,
    fakes.map((x) => x.provider),
    { now: fixedNow },
  ).run("alpha", { runId });
  assert.equal(record.state, "rolled_back");
  assert.equal(record.verified, false);
  assert.deepEqual(record.failure, {
    provider: "neon",
    phase: "create",
    code: "sandbox_provider_operation_failed",
  });
  assert(fakes.every((x) => !x.present()));
  assert.equal(
    (
      await cleanupRehearsal(
        root,
        runId,
        fakes.map((x) => x.provider),
      )
    ).state,
    "rolled_back",
  );
  assert(
    !JSON.stringify(record).includes("SECRET") && !JSON.stringify(record).includes("/private/path"),
  );
  assert.equal(log.filter((x) => x.includes("create")).length, 2);
  assert.equal(log.filter((x) => x.includes("destroy:")).length, 2);
});
test("verification failures trigger complete cleanup and a blocked cleanup is explicit and retryable", async (t) => {
  const root = fixture(t);
  const log: string[] = [];
  const fakes = providers(log, { r2: { inspectFails: true } });
  let record = await new HostedRehearsal(
    root,
    fakes.map((x) => x.provider),
    { now: fixedNow },
  ).run("alpha", { runId });
  assert.equal(record.state, "rolled_back");
  assert.deepEqual(record.failure, {
    provider: "r2",
    phase: "inspect",
    code: "sandbox_provider_operation_failed",
  });
  assert.equal(log.filter((x) => x.includes("destroy:")).length, 3);
  assert(fakes.every((x) => !x.present()));

  const root2 = fixture(t);
  const log2: string[] = [];
  const flaky = providers(log2, { neon: { destroyFails: 1 } });
  record = await new HostedRehearsal(
    root2,
    flaky.map((x) => x.provider),
    { now: fixedNow },
  ).run("alpha", { runId });
  assert.equal(record.state, "rollback_blocked");
  assert.equal(record.verified, true);
  assert.equal(record.cleanupFailures.length, 1);
  assert.equal(record.cleanupFailures[0].provider, "neon");
  assert(flaky[1].present());
  assert(!JSON.stringify(record).includes("SECRET cleanup failure"));
  assert(!log2.includes("vercel:destroy:" + plan.name));
  const saved = readFileSync(journalPath(root2, runId), "utf8");
  assert(!saved.includes("cleanup failure") && !saved.includes("token"));
  record = await cleanupRehearsal(
    root2,
    runId,
    flaky.map((x) => x.provider),
  );
  assert.equal(record.state, "cleaned");
  assert.equal(record.cleanupFailures.length, 0);
  assert(flaky.every((x) => !x.present()));
});
test("persisted resources can be inspected and cleaned after process restart and expiry only blocks creation", async (t) => {
  const root = fixture(t);
  const log: string[] = [];
  const fakes = providers(log);
  const record = await new HostedRehearsal(
    root,
    fakes.map((x) => x.provider),
    { now: fixedNow },
  ).run("alpha", { runId, cleanup: false });
  assert.equal(record.state, "ready");
  assert.equal(record.verified, true);
  assert(fakes.every((x) => x.present()));
  let persisted = JSON.parse(readFileSync(journalPath(root, runId), "utf8"));
  assert.equal(persisted.state, "ready");
  assert.throws(() =>
    validatePlan({
      ...plan,
      providers: { ...plan.providers, r2: { ...plan.providers.r2, location: "wnam" } },
    }),
  );
  const later = () => new Date("2026-12-16T01:00:01Z");
  const expiredRoot = fixture(t);
  assert.equal(
    (
      await new HostedRehearsal(
        expiredRoot,
        fakes.map((x) => x.provider),
        { now: later },
      ).run("alpha", { runId })
    ).state,
    "rejected",
  );
  assert(
    !log
      .slice(-3)
      .some(
        (entry) => entry.startsWith("neon:") && entry !== "neon:find" && entry.includes("create"),
      ),
  );
  const cleaned = await cleanupRehearsal(
    root,
    runId,
    fakes.map((x) => x.provider),
  );
  assert.equal(cleaned.state, "cleaned");
  assert(fakes.every((x) => !x.present()));
  persisted = JSON.parse(readFileSync(journalPath(root, runId), "utf8"));
  assert.equal(persisted.state, "cleaned");
  assert.deepEqual(
    readdirSync(join(root, "runs")).filter((name) => name.endsWith(".json")),
    [runId + ".json"],
  );
  await assert.rejects(() => cleanupRehearsal(root, "../../other", []));
});
