import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  runSteps,
  previewSteps,
  assertDeployment,
  assertEndpoints,
  withJournalLock,
} from "./workflow.ts";

test("dry run lists steps without opening a journal or invoking providers", () => {
  const result = previewSteps([
    { name: "create", apply: async () => assert.fail(), check: async () => assert.fail() },
  ]);
  assert.deepEqual(result, ["create"]);
});
test("an ambiguous response resumes with readback and never duplicates the resource", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e6-test-"));
  const journal = join(dir, "run.json");
  let present = false;
  let writes = 0;
  const steps = [
    {
      name: "create",
      check: async () => (present ? ("verified" as const) : ("absent" as const)),
      apply: async () => {
        writes++;
        present = true;
        throw Error("credential-should-not-appear");
      },
    },
  ];
  try {
    await assert.rejects(runSteps(journal, "run", steps), /create/);
    assert(!readFileSync(journal, "utf8").includes("credential-should-not-appear"));
    await runSteps(journal, "run", steps);
    assert.equal(writes, 1);
    await assert.rejects(runSteps(journal, "different", steps));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("a collision or vanished verified resource cannot be adopted or recreated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e6-test-"));
  const journal = join(dir, "run.json");
  let present = true;
  let writes = 0;
  const steps = [
    {
      name: "create",
      check: async () => (present ? ("verified" as const) : ("absent" as const)),
      apply: async () => {
        writes++;
        present = true;
      },
    },
  ];
  try {
    await assert.rejects(runSteps(journal, "run", steps));
    assert(existsSync(journal));
    assert.equal(writes, 0);
    present = false;
    await runSteps(journal, "run", steps);
    present = false;
    await assert.rejects(runSteps(journal, "run", steps));
    assert.equal(writes, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("an unconfirmed submission cannot be replayed and concurrent work cannot acquire the lock", async () => {
  const dir = mkdtempSync(join(tmpdir(), "e6-test-"));
  const journal = join(dir, "run.json");
  let writes = 0;
  const steps = [
    {
      name: "submit",
      check: async () => "absent" as const,
      apply: async () => {
        writes++;
        throw Error("Ambiguous");
      },
    },
  ];
  try {
    await withJournalLock(journal, async () => {
      await assert.rejects(runSteps(journal, "run", steps), { code: "EEXIST" });
    });
    await assert.rejects(runSteps(journal, "run", steps));
    await assert.rejects(runSteps(journal, "run", steps));
    assert.equal(writes, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("rejects production labels, mismatched exact deployments, and borrowed credentials", () => {
  const target = {
    projectId: "prj_beta",
    name: "fictional-beta",
    environment: "env_beta",
    origin: "https://beta.vercel.app",
  };
  const deployment = {
    projectId: target.projectId,
    name: target.name,
    customEnvironment: { id: target.environment },
    url: "beta.vercel.app",
    target: null,
    readyState: "READY",
    crons: null,
    alias: [],
  };
  assertDeployment(target, deployment);
  assertDeployment(target, { ...deployment, crons: [] });
  for (const change of [
    { target: "production" },
    { projectId: "prj_other" },
    { url: "other.vercel.app" },
    { crons: [{}] },
    { alias: ["beta.vercel.app"] },
  ])
    assert.throws(() => assertDeployment(target, { ...deployment, ...change }));
  const bound = {
    databaseHost: "ep-beta.c-5.ap-southeast-1.aws.neon.tech",
    branch: "br-beta",
    authIssuer: "https://ep-beta.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth",
  };
  const urls = {
    database: `postgresql://test@${bound.databaseHost}/neondb?sslmode=require`,
    authUrl: bound.authIssuer,
    storage: "https://br-beta.storage.c-5.ap-southeast-1.aws.neon.tech",
  };
  assertEndpoints(bound, urls);
  assert.throws(() =>
    assertEndpoints(bound, { ...urls, storage: urls.storage.replace("br-beta", "br-alpha") }),
  );
  assert.throws(() =>
    assertEndpoints(bound, { ...urls, authUrl: urls.authUrl.replace("https:", "http:") }),
  );
});
