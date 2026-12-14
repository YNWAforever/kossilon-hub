import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HostedRehearsal, journalPath } from "./orchestrator.ts";
import { createPlan } from "./guards.ts";
import type { HostedProvider } from "./orchestrator.ts";

test("new run identifiers cannot collide with an existing journal and journals are isolated by derivation", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "hosted-id-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const providers = ["vercel", "neon", "r2"].map(
    (id, i) =>
      ({
        id: id as "vercel" | "neon" | "r2",
        checkTarget: async () => {
          throw Error("unused");
        },
        find: async () => null,
        create: async () => ({
          id: ["prj_E5e", "patient-dawn-12345678", plan.name][i],
          name: plan.name,
        }),
        inspect: async () => {
          throw Error("unused");
        },
        destroy: async () => {},
      }) satisfies HostedProvider,
  );
  const plan = createPlan("alpha", "20261215-1234abcd", new Date("2026-12-15T00:00:00Z"));
  let clockCalls = 0;
  const record = await new HostedRehearsal(root, providers, {
    now: () =>
      ++clockCalls === 1 ? new Date("2026-12-15T00:59:59Z") : new Date("2026-12-16T01:00:01Z"),
  }).run("alpha", { runId: "20261215-1234abcd" });
  assert.equal(record.state, "rejected");
  assert.equal(
    journalPath(root, "20261215-1234abcd").endsWith("runs\\20261215-1234abcd.json") ||
      journalPath(root, "20261215-1234abcd").endsWith("runs/20261215-1234abcd.json"),
    true,
  );
  assert.deepEqual(readdirSync(join(root, "runs")), ["20261215-1234abcd.json"]);
  assert.equal(
    JSON.parse(readFileSync(journalPath(root, plan.runId), "utf8")).failure.phase,
    "lease",
  );
});
