import assert from "node:assert/strict";
import { readFileSync, writeFileSync, closeSync, openSync, unlinkSync, existsSync } from "node:fs";
import { resolve, join } from "node:path";
import { createPlan } from "../guards.ts";
import { createHostedProviders } from "../providers-cli.ts";
import { e5fPolicy } from "../e5f/contracts.ts";
import {
  api,
  betaHost,
  deployments,
  inspectNeon,
  inspectProject,
  revokeAccess,
  run,
  type AccessIntent,
  type Deployment,
} from "./providers.ts";

async function main(runId: string) {
  const plan = createPlan("beta", runId, new Date()),
    dir = resolve("logs/e6", runId);
  const receipt = JSON.parse(readFileSync(join(dir, "beta.json"), "utf8"));
  assert(
    receipt.runId === runId &&
      receipt.stage === "env_HZtIchmo7p1ykDeDZMuAipEiNBb5" &&
      /^dpl_[a-zA-Z0-9]+$/.test(receipt.deployment),
  );
  const file = join(dir, "journal.json.lock"),
    lock = openSync(file, "wx", 0o600);
  try {
    const accessJournal = join(dir, "access-intent.json");
    if (existsSync(accessJournal)) {
      const entries: AccessIntent[] = JSON.parse(readFileSync(accessJournal, "utf8"));
      assert(
        Array.isArray(entries) &&
          entries.every((entry) => entry.note.startsWith(`E6 ${runId} `) && !entry.key),
      );
      await revokeAccess(entries);
      unlinkSync(accessJournal);
    }
    const host = await inspectProject(betaHost);
    assert(!Object.keys(host.protectionBypass ?? {}).length);
    const neon = createHostedProviders().find((p) => p.id === "neon")!;
    await neon.checkTarget();
    const project = await neon.find(plan);
    if (project) {
      assert(project.id === receipt.project);
      await inspectNeon(project.id, plan.name);
    }
    const before = await deployments(betaHost.id),
      e6 = before.filter((d) => d.meta?.e6Run === runId);
    assert(e6.length <= 1 && e6.every((x) => x.uid === receipt.deployment));
    const prior = before
      .filter((d) => d.meta?.e6Run !== runId)
      .map((d) => d.uid)
      .sort();
    if (e6.length) {
      const d = await api<Deployment>(`/v13/deployments/${receipt.deployment}`);
      assert(
        d.id === receipt.deployment &&
          d.meta?.e6Run === runId &&
          d.projectId === betaHost.id &&
          d.customEnvironment?.id === receipt.stage &&
          !d.alias?.length &&
          d.target !== "production",
      );
      await run("vercel", ["rm", d.id, "--scope", "ynwaforevers-projects", "--yes"]);
    }
    assert.deepEqual((await deployments(betaHost.id)).map((d) => d.uid).sort(), prior);
    const path = `/v10/projects/${betaHost.id}/env`;
    const { envs } = await api<{
      envs: {
        id: string;
        key: string;
        type: string;
        customEnvironmentIds: string[];
        target: string[];
      }[];
    }>(path);
    assert(
      envs.every(
        (e) =>
          /^\w+$/.test(e.id) &&
          e5fPolicy.runtimeKeys.some((k) => e.key === k) &&
          e.type === "sensitive" &&
          !e.target?.length &&
          e.customEnvironmentIds?.length === 1 &&
          e.customEnvironmentIds[0] === receipt.stage,
      ),
    );
    for (const e of envs) await api(`/v9/projects/${betaHost.id}/env/${e.id}`, "DELETE");
    assert.equal((await api<{ envs: unknown[] }>(path)).envs.length, 0);
    if (project) await neon.destroy(plan, project);
    assert.equal(await neon.find(plan), null);
    const secretFile = join(dir, "fictional.dpapi");
    if (existsSync(secretFile)) unlinkSync(secretFile);
    writeFileSync(
      join(dir, "cleanup.json"),
      JSON.stringify({
        runId,
        betaPreviewRemoved: true,
        previewVariablesRemoved: true,
        neonProjectRemoved: true,
        existingHostShellPreserved: true,
      }) + "\n",
      { mode: 0o600 },
    );
    console.log(
      "Verified Beta preview, variables and Neon project removed. Existing shell preserved.",
    );
  } finally {
    closeSync(lock);
    unlinkSync(file);
  }
}
if ((import.meta as ImportMeta & { main?: boolean }).main)
  main(process.argv[2]).catch((error) => {
    console.error(
      "E6 cleanup halted",
      error instanceof Error
        ? (error.stack?.match(/cleanup\.ts:\d+/)?.[0] ?? "provider operation")
        : "unknown",
    );
    process.exitCode = 1;
  });
