import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  LOCAL_WORKFLOW_POSTGRES_IMAGE,
  LOCAL_WORKFLOW_TEST_FILES,
  PAUSED_PILOT_ENVIRONMENT,
  buildValidationEnvironment,
  createLocalWorkflowPlan,
  databaseUrlFor,
  dockerRunArguments,
  parseLoopbackPort,
  redactLocalValidationText,
  renderPostgresEnvFile,
} from "./plan.ts";
import { runLocalWorkflowValidation, type ExecOptions, type ExecResult } from "./runner.ts";

const fixedNow = new Date("2026-12-18T12:34:56.000Z");
const fixedSuffix = "a1b2c3d4";
const imageId = `sha256:${"1".repeat(64)}`;
const defaultCounts = {
  companies: 3,
  annualReturnCases: 3,
  workItems: 3,
  companyContacts: 0,
  notificationOutbox: 0,
  activeReminders: 0,
  annualReturnReminderEvents: 0,
  whatsappMessages: 0,
  annualReturnAuditEvents: 0,
  assignmentEvents: 0,
  timelineEvents: 19,
  caseNotes: 0,
  payments: 3,
  checklistItems: 22,
  teams: 2,
  users: 4,
  staffProfiles: 4,
  staffSkills: 3,
  migrations: 97,
  documents: 0,
  documentUploadIntents: 0,
  documentVersions: 0,
  documentScanJobs: 0,
  paymentEvidenceEntries: 0,
  caseRequirementInstances: 0,
  requirementEvidenceLinks: 0,
  checklistTemplates: 5,
  incorporationCases: 0,
  incorporationChecklistItems: 0,
  corporateChangeRequests: 0,
  corporateChangeChecklistItems: 0,
};

function temporaryRoot(t: { after: (callback: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), "kossilon-local-workflow-check-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("the plan creates a unique loopback-only PostgreSQL 18 target without putting credentials in command arguments", () => {
  const plan = createLocalWorkflowPlan({ now: fixedNow, suffix: fixedSuffix });
  assert.equal(plan.runId, "20261218T123456Z-a1b2c3d4");
  assert.equal(plan.containerName, "kossilon-local-workflow-20261218T123456Z-a1b2c3d4");
  assert.equal(plan.databaseName, "kossilon_workflow_a1b2c3d4");
  assert.equal(plan.databaseUser, "kossilon_workflow");
  assert.match(plan.databasePassword, /^[A-Za-z0-9_-]{28,}$/);
  assert.equal(plan.postgresImage, LOCAL_WORKFLOW_POSTGRES_IMAGE);
  assert.match(plan.postgresImage, /:18-alpine$/);
  assert.throws(() => createLocalWorkflowPlan({ suffix: "not-hex!" }), /suffix/i);

  const envFile = renderPostgresEnvFile(plan);
  assert.match(envFile, new RegExp(`POSTGRES_PASSWORD=${plan.databasePassword}`));
  const args = dockerRunArguments(plan, "C:\\temp\\local-workflow.env");
  assert.equal(args[0], "run");
  assert.ok(args.includes("--rm"));
  assert.ok(args.includes("--pull=never"));
  assert.ok(args.includes("127.0.0.1::5432"));
  assert.equal(args.at(-1), LOCAL_WORKFLOW_POSTGRES_IMAGE);
  assert.equal(args.includes(plan.databasePassword), false);
  assert.equal(JSON.stringify(args).includes(plan.databasePassword), false);

  const url = databaseUrlFor(plan, 55432);
  const parsed = new URL(url);
  assert.equal(parsed.hostname, "127.0.0.1");
  assert.equal(parsed.port, "55432");
  assert.equal(parsed.pathname, "/" + plan.databaseName);
  assert.equal(parsed.username, plan.databaseUser);
  assert.equal(parsed.password, plan.databasePassword);
});

test("port parsing accepts one loopback mapping and rejects wildcard, IPv6 and ambiguous bindings", () => {
  assert.equal(parseLoopbackPort("127.0.0.1:55432\n"), 55432);
  assert.equal(parseLoopbackPort("127.0.0.1:54321\r\n"), 54321);
  for (const output of [
    "",
    "0.0.0.0:55432",
    "127.0.0.1:55432\n127.0.0.1:55433",
    "[::]:55432",
    "localhost:55432",
    "127.0.0.1:0",
    "127.0.0.1:70000",
  ]) {
    assert.throws(() => parseLoopbackPort(output), /loopback/i, output);
  }
});

test("child environments strip hosted credentials and force every reminder pause", () => {
  const plan = createLocalWorkflowPlan({ now: fixedNow, suffix: fixedSuffix });
  const url = databaseUrlFor(plan, 55432);
  const sourceEnv: NodeJS.ProcessEnv = {
    Path: "C:\\tools",
    SystemRoot: "C:\\Windows",
    TEMP: "C:\\Temp",
    NEON_API_KEY: "hosted-neon-key",
    VERCEL_TOKEN: "hosted-vercel-token",
    STRIPE_SECRET_KEY: "sk_test_hosted",
    RESEND_API_KEY: "re_hosted",
    AWS_SECRET_ACCESS_KEY: "hosted-storage-key",
    DATABASE_URL: "postgres://hosted:secret@db.example.com/production",
    KOSSILON_OPERATING_PROFILE: "standard",
    KOSSILON_PAUSE_AUTOMATIC_REMINDERS: "0",
  };
  const env = buildValidationEnvironment({
    sourceEnv,
    databaseUrl: url,
    dotenvPath: "C:\\temp\\empty.env",
    plan,
  });
  assert.equal(env.Path, "C:\\tools");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.TEMP, "C:\\Temp");
  for (const forbidden of [
    "NEON_API_KEY",
    "VERCEL_TOKEN",
    "STRIPE_SECRET_KEY",
    "RESEND_API_KEY",
    "AWS_SECRET_ACCESS_KEY",
  ]) {
    assert.equal(env[forbidden], undefined);
  }
  assert.equal(env.DATABASE_URL, url);
  assert.equal(env.TEST_DATABASE_URL, url);
  assert.equal(env.DATABASE_SSL, "disable");
  assert.equal(env.PGSSLMODE, "disable");
  assert.equal(env.DOTENV_CONFIG_PATH, "C:\\temp\\empty.env");
  assert.equal(env.DOTENV_CONFIG_QUIET, "true");
  assert.equal(env.KOSSILON_LOCAL_WORKFLOW_RUN_ID, plan.runId);
  for (const [key, value] of Object.entries(PAUSED_PILOT_ENVIRONMENT)) {
    assert.equal(env[key], value);
  }
  assert.equal(JSON.stringify(env).includes("hosted"), false);
  assert.throws(
    () =>
      buildValidationEnvironment({
        sourceEnv,
        databaseUrl: "postgres://user:pass@db.example.com/production",
        dotenvPath: "C:\\temp\\empty.env",
        plan,
      }),
    /loopback/i,
  );
});

test("diagnostic text redacts generated passwords and database URLs", () => {
  const plan = createLocalWorkflowPlan({ now: fixedNow, suffix: fixedSuffix });
  const url = databaseUrlFor(plan, 55432);
  const input = `failed ${url} password=${plan.databasePassword} other=postgres://u:p@host/db`;
  const output = redactLocalValidationText(input, plan, url);
  assert.equal(output.includes(plan.databasePassword), false);
  assert.equal(output.includes("postgres://"), false);
  assert.match(output, /\[redacted-database-url\]/);
  assert.match(output, /\[redacted-password\]/);
});

type FakeOptions = {
  portOutput?: string;
  serverVersion?: string;
  serverVersionNumber?: number;
  labels?: Record<string, string>;
  testExitCode?: number;
  postCounts?: typeof defaultCounts;
};

function fakeExecutor(options: FakeOptions = {}) {
  const calls: { command: string; args: string[]; options?: ExecOptions }[] = [];
  const plan = createLocalWorkflowPlan({ now: fixedNow, suffix: fixedSuffix });
  let containerPresent = false;
  let envFileText = "";
  let countsCalls = 0;
  let capturedDatabaseUrl = "";
  let capturedPassword = "";
  let migrationRan = false;
  let seedRan = false;

  const exec = async (
    command: string,
    args: string[],
    callOptions?: ExecOptions,
  ): Promise<ExecResult> => {
    calls.push({ command, args: [...args], options: callOptions });
    if (command === "git") {
      if (args[0] === "rev-parse")
        return { exitCode: 0, stdout: "b".repeat(40) + "\n", stderr: "" };
      if (args[0] === "status") return { exitCode: 0, stdout: "", stderr: "" };
    }
    if (command === "bun") {
      if (args[0] === "--version") return { exitCode: 0, stdout: "1.4.2\n", stderr: "" };
      if (args[0] === "--no-env-file" && args.at(-1) === "scripts/db-migrate.ts") {
        migrationRan = true;
        return { exitCode: 0, stdout: "Migration transaction committed.\n", stderr: "" };
      }
      if (args[0] === "--no-env-file" && args.at(-1) === "scripts/db-seed-annual-return.ts") {
        seedRan = true;
        return { exitCode: 0, stdout: "Seeded 3 companies and annual return cases.\n", stderr: "" };
      }
    }
    if (command === "node-for-test") {
      capturedDatabaseUrl = callOptions?.env?.TEST_DATABASE_URL ?? "";
      capturedPassword = new URL(capturedDatabaseUrl).password;
      const exitCode = options.testExitCode ?? 0;
      return exitCode === 0
        ? { exitCode, stdout: "workflow observations passed\n", stderr: "" }
        : {
            exitCode,
            stdout: "",
            stderr: `failed with ${capturedDatabaseUrl} password ${capturedPassword}\n`,
          };
    }
    if (command === "docker") {
      if (args[0] === "image" && args[1] === "inspect") {
        return { exitCode: 0, stdout: imageId + "\n", stderr: "" };
      }
      if (args[0] === "run") {
        containerPresent = true;
        const envFileIndex = args.indexOf("--env-file");
        assert.ok(envFileIndex > 0);
        envFileText = readFileSync(args[envFileIndex + 1]!, "utf8");
        return { exitCode: 0, stdout: "container-local-123\n", stderr: "" };
      }
      if (args[0] === "inspect" && args[1] === "--format") {
        const format = args[2] ?? "";
        if (format.includes(".Config.Labels")) {
          return {
            exitCode: 0,
            stdout:
              JSON.stringify(
                options.labels ?? {
                  "kossilon.local-workflow.run": plan.runId,
                  "kossilon.local-workflow.role": "database",
                },
              ) + "\n",
            stderr: "",
          };
        }
        if (format === "{{.Image}}") return { exitCode: 0, stdout: imageId + "\n", stderr: "" };
        if (format === "{{.State.Running}}") return { exitCode: 0, stdout: "true\n", stderr: "" };
      }
      if (args[0] === "port") {
        return {
          exitCode: 0,
          stdout: (options.portOutput ?? "127.0.0.1:55432\n") + "",
          stderr: "",
        };
      }
      if (args[0] === "exec" && args.includes("pg_isready")) {
        return { exitCode: 0, stdout: "accepting connections\n", stderr: "" };
      }
      if (args[0] === "exec" && args.includes("psql")) {
        const sql = args.at(-1) ?? "";
        if (sql.includes("server_version_num")) {
          return {
            exitCode: 0,
            stdout: `${plan.databaseName}|${plan.databaseUser}|${options.serverVersionNumber ?? 180004}|${options.serverVersion ?? "18.4"}\n`,
            stderr: "",
          };
        }
        if (sql.includes("to_regclass")) return { exitCode: 0, stdout: "t\n", stderr: "" };
        if (sql.includes("json_build_object")) {
          countsCalls += 1;
          return {
            exitCode: 0,
            stdout:
              JSON.stringify(
                countsCalls === 1 ? defaultCounts : (options.postCounts ?? defaultCounts),
              ) + "\n",
            stderr: "",
          };
        }
      }
      if (args[0] === "rm") {
        containerPresent = false;
        return { exitCode: 0, stdout: plan.containerName + "\n", stderr: "" };
      }
      if (args[0] === "ps") {
        return {
          exitCode: 0,
          stdout: containerPresent ? plan.containerName + "\n" : "",
          stderr: "",
        };
      }
    }
    throw new Error(`Unexpected command in fake: ${command} ${args.join(" ")}`);
  };

  return {
    exec,
    calls,
    inspect: () => ({
      containerPresent,
      envFileText,
      migrationRan,
      seedRan,
      capturedDatabaseUrl,
      capturedPassword,
    }),
  };
}

test("the runner verifies identity, runs migrations, seed and the real workflow test, checks cleanup and records redacted evidence", async (t) => {
  const root = temporaryRoot(t);
  const evidenceRoot = join(root, "evidence");
  const fake = fakeExecutor();
  const result = await runLocalWorkflowValidation({
    cwd: root,
    tempRoot: root,
    evidenceRoot,
    now: fixedNow,
    suffix: fixedSuffix,
    exec: fake.exec,
    commands: { docker: "docker", bun: "bun", node: "node-for-test", git: "git" },
    sourceEnv: { Path: "C:\\tools", NEON_API_KEY: "hosted-neon" },
    wait: async () => undefined,
    log: () => undefined,
  });
  assert.equal(result.status, "passed");
  assert.equal(result.source.commit, "b".repeat(40));
  assert.equal(result.source.dirty, false);
  assert.equal(result.runtime.bun, "1.4.2");
  assert.equal(result.database.version, "18.4");
  assert.equal(result.database.versionNumber, 180004);
  assert.equal(result.database.loopbackPort, 55432);
  assert.equal(result.database.imageId, imageId);
  assert.deepEqual(result.baselineCounts, defaultCounts);
  assert.deepEqual(result.postTestCounts, defaultCounts);
  assert.deepEqual(result.checks, {
    containerIdentityVerified: true,
    freshDatabaseVerified: true,
    migrationsApplied: true,
    seedApplied: true,
    workflowTestPassed: true,
    fixtureRowsRestored: true,
    cleanupVerified: true,
  });
  const state = fake.inspect();
  assert.equal(state.containerPresent, false);
  assert.equal(state.migrationRan, true);
  assert.equal(state.seedRan, true);
  assert.match(state.envFileText, /POSTGRES_PASSWORD=/);
  assert.match(state.capturedDatabaseUrl, /^postgres:\/\/.+@127\.0\.0\.1:55432\//);
  assert.ok(state.capturedPassword.length >= 28);
  const migrationCall = fake.calls.find(
    (call) => call.command === "bun" && call.args.at(-1) === "scripts/db-migrate.ts",
  );
  assert.equal(migrationCall?.options?.env?.NEON_API_KEY, undefined);
  assert.equal(migrationCall?.options?.env?.DATABASE_URL, state.capturedDatabaseUrl);
  const testCall = fake.calls.find((call) => call.command === "node-for-test");
  assert.deepEqual(testCall?.args, [
    "node_modules/vitest/vitest.mjs",
    "run",
    "--project",
    "db",
    ...LOCAL_WORKFLOW_TEST_FILES,
  ]);
  assert.equal(testCall?.options?.env?.STRIPE_SECRET_KEY, undefined);
  assert.ok(fake.calls.some((call) => call.command === "docker" && call.args[0] === "rm"));
  assert.ok(fake.calls.some((call) => call.command === "docker" && call.args[0] === "ps"));

  const evidencePath = join(evidenceRoot, `${result.runId}.json`);
  assert.equal(existsSync(evidencePath), true);
  const saved = readFileSync(evidencePath, "utf8");
  assert.equal(saved.includes(state.capturedPassword), false);
  assert.equal(saved.includes(state.capturedDatabaseUrl), false);
  assert.deepEqual(
    readdirSync(root).filter((name) => name.startsWith("kossilon-local-workflow-")),
    [],
  );
});

test("a failing workflow test still cleans the container and records a redacted failed result", async (t) => {
  const root = temporaryRoot(t);
  const evidenceRoot = join(root, "evidence");
  const fake = fakeExecutor({ testExitCode: 1 });
  await assert.rejects(
    () =>
      runLocalWorkflowValidation({
        cwd: root,
        tempRoot: root,
        evidenceRoot,
        now: fixedNow,
        suffix: fixedSuffix,
        exec: fake.exec,
        commands: { docker: "docker", bun: "bun", node: "node-for-test", git: "git" },
        sourceEnv: { Path: "C:\\tools" },
        wait: async () => undefined,
        log: () => undefined,
      }),
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      const state = fake.inspect();
      assert.match(message, /workflow test|vitest/i);
      assert.equal(message.includes(state.capturedPassword), false);
      assert.equal(message.includes(state.capturedDatabaseUrl), false);
      assert.equal(message.includes("postgres://"), false);
      return true;
    },
  );
  const state = fake.inspect();
  assert.equal(state.containerPresent, false);
  assert.ok(fake.calls.some((call) => call.command === "docker" && call.args[0] === "rm"));
  const evidencePath = join(
    evidenceRoot,
    `${createLocalWorkflowPlan({ now: fixedNow, suffix: fixedSuffix }).runId}.json`,
  );
  const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as {
    status: string;
    checks: { workflowTestPassed: boolean; cleanupVerified: boolean };
    failure?: { stage: string; message: string };
  };
  assert.equal(evidence.status, "failed");
  assert.equal(evidence.checks.workflowTestPassed, false);
  assert.equal(evidence.checks.cleanupVerified, true);
  assert.equal(evidence.failure?.stage, "workflow-test");
  assert.equal(evidence.failure?.message.includes(state.capturedPassword), false);
  assert.equal(evidence.failure?.message.includes("postgres://"), false);
});

test("a non-loopback Docker port fails closed before migrations and still removes the container", async (t) => {
  const root = temporaryRoot(t);
  const fake = fakeExecutor({ portOutput: "0.0.0.0:55432\n" });
  await assert.rejects(
    () =>
      runLocalWorkflowValidation({
        cwd: root,
        tempRoot: root,
        evidenceRoot: join(root, "evidence"),
        now: fixedNow,
        suffix: fixedSuffix,
        exec: fake.exec,
        commands: { docker: "docker", bun: "bun", node: "node-for-test", git: "git" },
        sourceEnv: { Path: "C:\\tools" },
        wait: async () => undefined,
        log: () => undefined,
      }),
    /loopback/i,
  );
  assert.equal(fake.inspect().migrationRan, false);
  assert.equal(fake.inspect().containerPresent, false);
  assert.ok(fake.calls.some((call) => call.command === "docker" && call.args[0] === "rm"));
});

test("a non-PostgreSQL-18 server fails identity verification before any schema write", async (t) => {
  const root = temporaryRoot(t);
  const fake = fakeExecutor({ serverVersionNumber: 170009, serverVersion: "17.9" });
  await assert.rejects(
    () =>
      runLocalWorkflowValidation({
        cwd: root,
        tempRoot: root,
        evidenceRoot: join(root, "evidence"),
        now: fixedNow,
        suffix: fixedSuffix,
        exec: fake.exec,
        commands: { docker: "docker", bun: "bun", node: "node-for-test", git: "git" },
        sourceEnv: { Path: "C:\\tools" },
        wait: async () => undefined,
        log: () => undefined,
      }),
    /PostgreSQL 18/i,
  );
  assert.equal(fake.inspect().migrationRan, false);
  assert.equal(fake.inspect().containerPresent, false);
});
