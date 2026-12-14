import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPlan, type HostedFirm } from "../guards.ts";
import { validateEvidence, validateResource } from "../orchestrator.ts";
import { createHostedProviders } from "../providers-cli.ts";
import { parseProvisionedTenant } from "./contracts.ts";

// Live step 1 of E5F: create only the new empty Vercel and Neon sandbox
// projects. Neon Auth, its bucket, application migrations, fixture seeding,
// stage-scoped Vercel bindings and deployment are separate operator steps
// documented in README.md. This command never adopts an existing resource.
function option(flag: string, fallback?: string) {
  const index = process.argv.indexOf(flag);
  return index >= 0 && index + 1 < process.argv.length ? process.argv[index + 1] : fallback;
}
async function main() {
  const firm = option("--firm", "alpha") as HostedFirm;
  if (firm !== "alpha" && firm !== "beta") throw Error("Sandbox firm must be alpha or beta");
  const directory = option("--state-dir", "logs/e5f")!;
  const now = new Date();
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  })
    .format(now)
    .replaceAll("-", "");
  const runId = option("--run-id", day + "-" + randomBytes(4).toString("hex"))!;
  const plan = createPlan(firm, runId, now);
  const providers = createHostedProviders();
  const vercel = providers.find((provider) => provider.id === "vercel");
  const neon = providers.find((provider) => provider.id === "neon");
  if (!vercel || !neon) throw Error("Required sandbox adapters are unavailable");
  const targets = [await vercel.checkTarget(), await neon.checkTarget()];
  if (targets.some((target, index) => target.provider !== providers[index].id))
    throw Error("Sandbox identity mismatch");
  if ((await vercel.find(plan)) || (await neon.find(plan)))
    throw Error("Planned sandbox resource already exists");
  const resources = {
    vercel: validateResource("vercel", plan, await vercel.create(plan)),
    neon: validateResource("neon", plan, await neon.create(plan)),
  };
  const evidence = {
    vercel: validateEvidence(await vercel.inspect(plan, resources.vercel), plan),
    neon: validateEvidence(await neon.inspect(plan, resources.neon), plan),
  };
  const tenant = parseProvisionedTenant({
    runId: plan.runId,
    plan,
    createdAt: now.toISOString(),
    status: "ready",
    resources,
    evidence,
    targets,
  });
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(join(directory, "provisioned.json"), JSON.stringify(tenant, null, 2) + "\n", {
    mode: 0o600,
  });
  console.log(
    JSON.stringify({
      runId: tenant.runId,
      name: plan.name,
      vercel: evidence.vercel,
      neon: evidence.neon,
      next: "Complete Neon bucket/Auth/schema then deploy with scoped credentials; see README.md",
    }),
  );
}
main().catch(() => {
  console.error(
    "Sandbox base provisioning stopped; inspect provider state for the deterministic run name.",
  );
  process.exitCode = 1;
});
