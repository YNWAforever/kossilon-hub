import assert from "node:assert/strict";
import { test } from "node:test";
import { createPlan, hostedBoundary } from "./guards.ts";
import {
  createHostedProviders,
  CommandFailure,
  type CommandRunner,
  type CommandResult,
} from "./providers-cli.ts";
const plan = createPlan("alpha", "20261215-abcdef12", new Date("2026-12-15T00:00:00Z"));
type Call = { command: string; args: string[]; input?: string };
const result = (stdout: unknown): CommandResult => ({
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});
test("Vercel adapter pins team, creates an empty protected project, verifies empty state and deletes only the owned project", async () => {
  const calls: Call[] = [];
  let exists = false;
  const runner: CommandRunner = async (command, args, opts) => {
    calls.push({ command, args, input: opts?.input });
    if (command === "vercel" && args[0] === "teams")
      return result({
        teams: [{ id: hostedBoundary.vercel.teamId, slug: hostedBoundary.vercel.teamSlug }],
      });
    const endpoint = args[1] ?? "";
    if (endpoint.startsWith("/v9/projects/kossilon-e5e-") && args.includes("--raw")) {
      if (args.includes("DELETE")) {
        exists = false;
        return result({});
      }
      if (!exists) throw new CommandFailure(1, "", "404 not_found");
      return result({
        id: "prj_E5eAlphaTrial123",
        name: plan.name,
        accountId: hostedBoundary.vercel.teamId,
        ssoProtection: { deploymentType: "all" },
      });
    }
    if (endpoint.startsWith("/v11/projects")) {
      exists = true;
      return result({ id: "prj_E5eAlphaTrial123", name: plan.name });
    }
    if (endpoint.startsWith("/v9/projects/prj_")) {
      if (args.includes("DELETE")) {
        exists = false;
        return result({});
      }
      return result({
        id: "prj_E5eAlphaTrial123",
        name: plan.name,
        accountId: hostedBoundary.vercel.teamId,
        ssoProtection: { deploymentType: "all" },
      });
    }
    if (endpoint.startsWith("/v6/deployments")) return result({ deployments: [] });
    if (endpoint.startsWith("/v10/projects")) return result({ envs: [] });
    throw Error("unexpected Vercel invocation");
  };
  const v = createHostedProviders(runner).find((p) => p.id === "vercel")!;
  const target = await v.checkTarget();
  assert.equal(target.provider === "vercel" && target.teamId, hostedBoundary.vercel.teamId);
  assert.equal(await v.find(plan), null);
  const res = await v.create(plan);
  assert.equal(res.id, "prj_E5eAlphaTrial123");
  assert(res.id.startsWith("prj_"));
  const create = calls.find((c) =>
    c.args.includes("/v11/projects?teamId=" + hostedBoundary.vercel.teamId),
  );
  assert.deepEqual(JSON.parse(create!.input!), { name: plan.name, framework: null });
  const inspected = await v.inspect(plan, res);
  assert.equal(inspected.provider === "vercel" && inspected.deployments, 0);
  await v.destroy(plan, res);
  assert.equal(exists, false);
  assert.equal(await v.find(plan), null);
  assert(!calls.some((c) => c.args.some((a) => /token|secret/i.test(a))));
  assert(calls.some((c) => c.args.includes("--dangerously-skip-permissions")));
});
test("Neon adapter chooses only the free organization, avoids output secrets and validates observed database metadata", async () => {
  const calls: Call[] = [];
  let exists = false;
  const id = "patient-dawn-12345678";
  const runner: CommandRunner = async (command, args, opts) => {
    calls.push({ command, args, input: opts?.input });
    assert.equal(command, "neonctl");
    if (args[0] === "orgs") return result([{ id: hostedBoundary.neon.orgId, plan: "free" }]);
    if (args[0] === "projects" && args[1] === "list")
      return result(exists ? [{ id, name: plan.name }] : []);
    if (args[0] === "projects" && args[1] === "create") {
      exists = true;
      return result({
        project: { id, name: plan.name, org_id: hostedBoundary.neon.orgId },
        connection_uris: [{ uri: "not-returned-in-metadata" }],
      });
    }
    if (args[0] === "projects" && args[1] === "get")
      return result({
        id,
        name: plan.name,
        org_id: hostedBoundary.neon.orgId,
        region_id: hostedBoundary.neon.region,
        pg_version: 18,
      });
    if (args[0] === "branches") return result([{ id: "br-one", default: true }]);
    if (args[0] === "projects" && args[1] === "delete") {
      exists = false;
      return result({});
    }
    throw Error("unexpected Neon invocation");
  };
  const n = createHostedProviders(runner).find((p) => p.id === "neon")!;
  assert.equal(await n.find(plan), null);
  const res = await n.create(plan);
  assert.deepEqual(res, { id, name: plan.name });
  assert(
    calls.some(
      (c) =>
        c.args.includes("--no-secrets") &&
        c.args.includes("--org-id") &&
        c.args.includes(hostedBoundary.neon.orgId),
    ),
  );
  assert(calls.some((c) => c.args.includes("--pg-version") && c.args.includes("18")));
  const ev = await n.inspect(plan, res);
  assert.equal(ev.provider === "neon" && ev.pgVersion, 18);
  assert.equal(ev.provider === "neon" && ev.branches, 1);
  await n.destroy(plan, res);
  assert.equal(exists, false);
  assert(
    !calls.some((c) => c.args.some((a) => JSON.stringify(res) === a || a.includes("not-returned"))),
  );
});
test("R2 adapter checks account and private accessibility, creates only the deterministic bucket and deletes it", async () => {
  const calls: Call[] = [];
  let exists = false;
  let enabled = false;
  const runner: CommandRunner = async (command, args) => {
    calls.push({ command, args });
    assert.equal(command, "npx");
    const w = args.slice(2);
    if (w[0] === "whoami")
      return { stdout: "", stderr: "Account ID " + hostedBoundary.cloudflare.accountId };
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "list")
      return result(
        exists
          ? "Listing buckets...\nname:           " + plan.name + "\ncreation_date:  today\n"
          : "Listing buckets...\n",
      );
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "create") {
      exists = true;
      return result("Created");
    }
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "info")
      return result("name: " + plan.name + "\nlocation: APAC\n");
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "dev-url")
      return result(
        enabled
          ? "Public access via r2.dev is enabled."
          : "Public access via the r2.dev URL is disabled.",
      );
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "domain")
      return result("There are no custom domains connected to this bucket.");
    if (w[0] === "r2" && w[1] === "bucket" && w[2] === "delete") {
      exists = false;
      return result("Deleted");
    }
    throw Error("unexpected R2 invocation");
  };
  const r = createHostedProviders(runner).find((p) => p.id === "r2")!;
  assert.equal(await r.find(plan), null);
  const res = await r.create(plan);
  assert.deepEqual(res, { id: plan.name, name: plan.name });
  const ev = await r.inspect(plan, res);
  assert.equal(ev.provider === "r2" && ev.publicAccess, false);
  enabled = true;
  const publicEvidence = await r.inspect(plan, res);
  assert.equal(publicEvidence.provider === "r2" && publicEvidence.publicAccess, true);
  enabled = false;
  await r.destroy(plan, res);
  assert.equal(exists, false);
  assert(calls.some((c) => c.args.join(" ").includes("r2 bucket create " + plan.name)));
  assert(calls.every((c) => c.args[0] === "--yes" && c.args[1] === "wrangler"));
});
