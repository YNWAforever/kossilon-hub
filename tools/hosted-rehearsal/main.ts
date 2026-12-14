import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHostedProviders } from "./providers-cli.ts";
import { HostedRehearsal, RunExists, cleanupRehearsal, journalPath } from "./orchestrator.ts";

const root = fileURLToPath(new URL("../../logs/e5e-rehearsal/", import.meta.url));
function option(name: string) {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) return undefined;
  return process.argv[index + 1];
}
async function main() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const providers = createHostedProviders();
  if (process.argv[2] === "run") {
    const firm = option("--firm");
    if (firm !== "alpha" && firm !== "beta") throw Error("sandbox firm option required");
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Hong_Kong",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .format(new Date())
      .replaceAll("-", "");
    const runId = day + "-" + randomBytes(4).toString("hex");
    const record = await new HostedRehearsal(root, providers).run(firm, { runId });
    console.log(
      JSON.stringify(
        { runId: record.plan.runId, journal: journalPath(root, record.plan.runId), ...record },
        null,
        2,
      ),
    );
    if (record.state !== "cleaned") process.exitCode = 1;
    return;
  }
  if (process.argv[2] === "cleanup") {
    const runId = option("--run-id");
    if (!runId) throw Error("run id required");
    const record = await cleanupRehearsal(root, runId, providers);
    console.log(
      JSON.stringify(
        {
          runId: record.plan.runId,
          state: record.state,
          verified: record.verified,
          steps: record.steps.map((step) => ({ provider: step.provider, status: step.status })),
          cleanupFailures: record.cleanupFailures,
        },
        null,
        2,
      ),
    );
    if (record.state !== "cleaned" && record.state !== "rolled_back") process.exitCode = 1;
    return;
  }
  throw Error("unknown rehearsal command");
}
main().catch((error: unknown) => {
  const label =
    error instanceof RunExists
      ? "A rehearsal journal already exists for that run ID."
      : "Hosted rehearsal stopped without exposing provider diagnostics. Inspect the local journal before taking further action.";
  console.error(label);
  process.exitCode = 1;
});
