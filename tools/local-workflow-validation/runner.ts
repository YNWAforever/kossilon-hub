import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_WORKFLOW_CONFIG_DIR,
  LOCAL_WORKFLOW_TEST_FILES,
  buildValidationEnvironment,
  createLocalWorkflowPlan,
  databaseUrlFor,
  dockerRunArguments,
  parseLoopbackPort,
  redactLocalValidationText,
  renderPostgresEnvFile,
  type LocalWorkflowPlan,
} from "./plan.ts";

export type ExecOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
};

export type ExecResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
};

export type Exec = (command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>;

export type Commands = {
  docker: string;
  bun: string;
  node: string;
  git: string;
};

export type ValidationEvidence = {
  schemaVersion: 1;
  kind: "local-full-stack-workflow-validation";
  runId: string;
  status: "passed" | "failed";
  startedAt: string;
  finishedAt: string;
  source: {
    commit: string;
    dirty: boolean | null;
  };
  runtime: {
    node: string;
    bun: string;
    testRunner: "vitest";
  };
  database: {
    engine: "postgresql";
    image: string;
    imageId: string;
    version: string;
    versionNumber: number;
    loopbackPort: number;
    migrationCountBeforeTest: number;
  };
  checks: {
    containerIdentityVerified: boolean;
    freshDatabaseVerified: boolean;
    migrationsApplied: boolean;
    seedApplied: boolean;
    workflowTestPassed: boolean;
    fixtureRowsRestored: boolean;
    cleanupVerified: boolean;
  };
  baselineCounts: Record<string, number>;
  postTestCounts: Record<string, number> | null;
  failure: { stage: string; message: string } | null;
  exclusions: string[];
};

type Sleep = (milliseconds: number) => Promise<void>;

export type RunnerOptions = {
  cwd?: string;
  tempRoot?: string;
  evidenceRoot?: string;
  now?: Date;
  suffix?: string;
  exec?: Exec;
  commands?: Partial<Commands>;
  sourceEnv?: NodeJS.ProcessEnv;
  wait?: Sleep;
  log?: (message: string) => void;
  readyAttempts?: number;
};

const COUNT_SQL = `select json_build_object(
  'companies',(select count(*)::int from companies),
  'annualReturnCases',(select count(*)::int from annual_return_cases),
  'workItems',(select count(*)::int from work_items),
  'companyContacts',(select count(*)::int from company_contacts),
  'notificationOutbox',(select count(*)::int from notification_outbox),
  'activeReminders',(select count(*)::int from companies where reminder_activation_id is not null),
  'annualReturnReminderEvents',(select count(*)::int from annual_return_reminder_events),
  'whatsappMessages',(select count(*)::int from whatsapp_messages),
  'annualReturnAuditEvents',(select count(*)::int from annual_return_audit_events),
  'assignmentEvents',(select count(*)::int from assignment_events),
  'timelineEvents',(select count(*)::int from timeline_events),
  'caseNotes',(select count(*)::int from case_notes),
  'payments',(select count(*)::int from payments),
  'checklistItems',(select count(*)::int from annual_return_checklist_items),
  'teams',(select count(*)::int from teams),
  'users',(select count(*)::int from users),
  'staffProfiles',(select count(*)::int from staff_profiles),
  'staffSkills',(select count(*)::int from staff_skills),
  'documents',(select count(*)::int from documents),
  'documentUploadIntents',(select count(*)::int from document_upload_intents),
  'documentVersions',(select count(*)::int from document_versions),
  'documentScanJobs',(select count(*)::int from document_scan_jobs),
  'paymentEvidenceEntries',(select count(*)::int from payment_evidence_entries),
  'caseRequirementInstances',(select count(*)::int from case_requirement_instances),
  'requirementEvidenceLinks',(select count(*)::int from requirement_evidence_links),
  'checklistTemplates',(select count(*)::int from checklist_templates),
  'incorporationCases',(select count(*)::int from incorporation_cases),
  'incorporationChecklistItems',(select count(*)::int from incorporation_checklist_items),
  'corporateChangeRequests',(select count(*)::int from corporate_change_requests),
  'corporateChangeChecklistItems',(select count(*)::int from corporate_change_checklist_items),
  'migrations',(select count(*)::int from schema_migrations)
)::text`;

const EXCLUSIONS = [
  "No hosted Neon authentication or provider credentials are loaded.",
  "No email, WhatsApp, document scanner, storage, payment or other external provider is contacted.",
  "No production database, deployment, domain or hosted environment setting is read or changed.",
  "The verified session adapter is injected through the application's AuthDependencies seam; staff identity lookup, role/team scope and repository transactions use PostgreSQL.",
];

class StageError extends Error {
  readonly stage: string;

  constructor(stage: string, message: string) {
    super(message);
    this.name = "StageError";
    this.stage = stage;
  }
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function createProcessExecutor(): Exec {
  return (command, args, options = {}) =>
    new Promise<ExecResult>((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: options.cwd,
        env: options.env,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.once("error", reject);
      child.once("close", (code, signal) => {
        resolve({
          exitCode: code ?? (signal ? 1 : 0),
          stdout,
          stderr,
        });
      });
    });
}

function psqlArguments(plan: LocalWorkflowPlan, sql: string): string[] {
  return [
    "exec",
    plan.containerName,
    "psql",
    "-U",
    plan.databaseUser,
    "-d",
    plan.databaseName,
    "-X",
    "-A",
    "-t",
    "-v",
    "ON_ERROR_STOP=1",
    "-c",
    sql,
  ];
}

function safeDiagnostics(result: ExecResult): string {
  const lines = [...result.stderr.split(/\r?\n/), ...result.stdout.split(/\r?\n/)]
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length <= 80) return lines.join("\n");
  return [...lines.slice(0, 30), "... output truncated ...", ...lines.slice(-45)].join("\n");
}

function earliestFailure(failures: (StageError | undefined)[]): StageError | undefined {
  return failures.find((failure): failure is StageError => failure !== undefined);
}

export async function runLocalWorkflowValidation(
  options: RunnerOptions = {},
): Promise<ValidationEvidence> {
  const cwd = options.cwd ?? process.cwd();
  const plan = createLocalWorkflowPlan({ now: options.now, suffix: options.suffix });
  const exec = options.exec ?? createProcessExecutor();
  const commands: Commands = {
    docker: "docker",
    bun: "bun",
    node: process.execPath,
    git: "git",
    ...(options.commands ?? {}),
  };
  const sourceEnv = options.sourceEnv ?? process.env;
  const wait = options.wait ?? defaultSleep;
  const log = options.log ?? (() => undefined);
  const evidenceRoot = options.evidenceRoot ?? join(cwd, LOCAL_WORKFLOW_CONFIG_DIR);
  const startedAt = new Date().toISOString();
  const evidence: ValidationEvidence = {
    schemaVersion: 1,
    kind: "local-full-stack-workflow-validation",
    runId: plan.runId,
    status: "failed",
    startedAt,
    finishedAt: startedAt,
    source: { commit: "unknown", dirty: null },
    runtime: {
      node: process.versions.node,
      bun: "unknown",
      testRunner: "vitest",
    },
    database: {
      engine: "postgresql",
      image: plan.postgresImage,
      imageId: "unknown",
      version: "unknown",
      versionNumber: 0,
      loopbackPort: 0,
      migrationCountBeforeTest: 0,
    },
    checks: {
      containerIdentityVerified: false,
      freshDatabaseVerified: false,
      migrationsApplied: false,
      seedApplied: false,
      workflowTestPassed: false,
      fixtureRowsRestored: false,
      cleanupVerified: false,
    },
    baselineCounts: {},
    postTestCounts: null,
    failure: null,
    exclusions: [...EXCLUSIONS],
  };

  let workspace: string | undefined;
  let databaseUrl: string | undefined;
  let mainFailure: StageError | undefined;
  let cleanupFailure: StageError | undefined;
  let containerStarted = false;

  const redact = (message: string) =>
    redactLocalValidationText(message, plan, databaseUrl).slice(0, 12_000);

  try {
    workspace = await mkdtemp(join(options.tempRoot ?? tmpdir(), "kossilon-local-workflow-"));
    const envFilePath = join(workspace, "postgres.env");
    const dotenvPath = join(workspace, "empty.env");
    await writeFile(envFilePath, renderPostgresEnvFile(plan), {
      encoding: "utf8",
      mode: 0o600,
    });
    await writeFile(dotenvPath, "", { encoding: "utf8", mode: 0o600 });

    log(`[local-workflow] starting isolated PostgreSQL 18 target ${plan.runId}`);
    const gitHead = await exec(commands.git, ["rev-parse", "HEAD"], { cwd, env: sourceEnv });
    if (gitHead.exitCode === 0 && gitHead.stdout.trim()) {
      evidence.source.commit = gitHead.stdout.trim();
    }
    const gitStatus = await exec(commands.git, ["status", "--porcelain"], {
      cwd,
      env: sourceEnv,
    });
    if (gitStatus.exitCode === 0) evidence.source.dirty = gitStatus.stdout.trim().length > 0;

    const bunVersion = await exec(commands.bun, ["--version"], { cwd, env: sourceEnv });
    if (bunVersion.exitCode !== 0) {
      throw new StageError("runtime", "Bun is required to apply local migrations and seed data.");
    }
    evidence.runtime.bun = bunVersion.stdout.trim();

    const localImage = await exec(
      commands.docker,
      ["image", "inspect", "--format", "{{.Id}}", plan.postgresImage],
      { cwd, env: sourceEnv },
    );
    if (localImage.exitCode !== 0 || !localImage.stdout.trim()) {
      throw new StageError(
        "image",
        `Local image ${plan.postgresImage} is unavailable. Pull it before running this validation.`,
      );
    }
    evidence.database.imageId = localImage.stdout.trim();

    const launched = await exec(commands.docker, dockerRunArguments(plan, envFilePath), {
      cwd,
      env: sourceEnv,
    });
    if (launched.exitCode !== 0 || !launched.stdout.trim()) {
      throw new StageError(
        "container-start",
        `Could not start the disposable PostgreSQL container. ${redact(safeDiagnostics(launched))}`,
      );
    }
    containerStarted = true;

    const labelsResult = await exec(
      commands.docker,
      ["inspect", "--format", "{{json .Config.Labels}}", plan.containerName],
      { cwd, env: sourceEnv },
    );
    if (labelsResult.exitCode !== 0) {
      throw new StageError("identity", "Could not inspect the disposable container labels.");
    }
    let labels: Record<string, string>;
    try {
      labels = JSON.parse(labelsResult.stdout.trim()) as Record<string, string>;
    } catch {
      throw new StageError("identity", "Disposable container labels were not valid JSON.");
    }
    if (
      labels["kossilon.local-workflow.run"] !== plan.runId ||
      labels["kossilon.local-workflow.role"] !== "database"
    ) {
      throw new StageError(
        "identity",
        "Disposable container identity labels did not match this run.",
      );
    }

    const containerImage = await exec(
      commands.docker,
      ["inspect", "--format", "{{.Image}}", plan.containerName],
      { cwd, env: sourceEnv },
    );
    if (
      containerImage.exitCode !== 0 ||
      !containerImage.stdout.trim() ||
      containerImage.stdout.trim() !== evidence.database.imageId
    ) {
      throw new StageError(
        "identity",
        "Disposable container image did not match the verified image.",
      );
    }
    const running = await exec(
      commands.docker,
      ["inspect", "--format", "{{.State.Running}}", plan.containerName],
      { cwd, env: sourceEnv },
    );
    if (running.exitCode !== 0 || running.stdout.trim() !== "true") {
      throw new StageError("identity", "Disposable PostgreSQL container is not running.");
    }

    const published = await exec(commands.docker, ["port", plan.containerName, "5432/tcp"], {
      cwd,
      env: sourceEnv,
    });
    if (published.exitCode !== 0) {
      throw new StageError("identity", "Could not read the disposable PostgreSQL loopback port.");
    }
    const loopbackPort = parseLoopbackPort(published.stdout);
    evidence.database.loopbackPort = loopbackPort;
    databaseUrl = databaseUrlFor(plan, loopbackPort);

    let ready = false;
    const attempts = Math.max(1, options.readyAttempts ?? 120);
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const probe = await exec(
        commands.docker,
        [
          "exec",
          plan.containerName,
          "pg_isready",
          "-U",
          plan.databaseUser,
          "-d",
          plan.databaseName,
          "-h",
          "127.0.0.1",
        ],
        { cwd, env: sourceEnv },
      );
      if (probe.exitCode === 0) {
        ready = true;
        break;
      }
      if (attempt < attempts) await wait(250);
    }
    if (!ready) {
      throw new StageError(
        "readiness",
        "Disposable PostgreSQL did not accept connections in time.",
      );
    }

    const identity = await exec(
      commands.docker,
      psqlArguments(
        plan,
        "select current_database() || '|' || current_user || '|' || current_setting('server_version_num') || '|' || current_setting('server_version')",
      ),
      { cwd, env: sourceEnv },
    );
    const identityParts = identity.stdout.trim().split("|");
    if (identity.exitCode !== 0 || identityParts.length !== 4) {
      throw new StageError("identity", "Could not verify PostgreSQL database identity.");
    }
    const [actualDatabase, actualUser, versionNumberText, serverVersion] = identityParts as [
      string,
      string,
      string,
      string,
    ];
    const versionNumber = Number(versionNumberText);
    if (actualDatabase !== plan.databaseName || actualUser !== plan.databaseUser) {
      throw new StageError(
        "identity",
        "PostgreSQL database or user identity did not match this run.",
      );
    }
    if (!Number.isInteger(versionNumber) || versionNumber < 180_000 || versionNumber >= 190_000) {
      throw new StageError(
        "identity",
        `The local workflow requires PostgreSQL 18; server reported ${serverVersion || versionNumberText}.`,
      );
    }
    evidence.database.version = serverVersion;
    evidence.database.versionNumber = versionNumber;
    evidence.checks.containerIdentityVerified = true;

    const fresh = await exec(
      commands.docker,
      psqlArguments(plan, "select to_regclass('public.schema_migrations') is null"),
      { cwd, env: sourceEnv },
    );
    if (fresh.exitCode !== 0 || fresh.stdout.trim() !== "t") {
      throw new StageError(
        "freshness",
        "The disposable PostgreSQL target is not a fresh database.",
      );
    }
    evidence.checks.freshDatabaseVerified = true;

    const validationEnv = buildValidationEnvironment({
      sourceEnv,
      databaseUrl,
      dotenvPath,
      plan,
    });

    log("[local-workflow] applying canonical migrations");
    const migrated = await exec(commands.bun, ["--no-env-file", "scripts/db-migrate.ts"], {
      cwd,
      env: validationEnv,
    });
    if (migrated.exitCode !== 0) {
      throw new StageError(
        "migrations",
        `Migration command failed. ${redact(safeDiagnostics(migrated))}`,
      );
    }
    evidence.checks.migrationsApplied = true;

    log("[local-workflow] seeding reference fixtures");
    const seeded = await exec(commands.bun, ["--no-env-file", "scripts/db-seed-annual-return.ts"], {
      cwd,
      env: validationEnv,
    });
    if (seeded.exitCode !== 0) {
      throw new StageError("seed", `Seed command failed. ${redact(safeDiagnostics(seeded))}`);
    }
    evidence.checks.seedApplied = true;

    const readCounts = async (stage: string) => {
      const result = await exec(commands.docker, psqlArguments(plan, COUNT_SQL), {
        cwd,
        env: sourceEnv,
      });
      if (result.exitCode !== 0) {
        throw new StageError(stage, "Could not read disposable database safety counts.");
      }
      try {
        return JSON.parse(result.stdout.trim()) as Record<string, number>;
      } catch {
        throw new StageError(stage, "Disposable database safety counts were not valid JSON.");
      }
    };

    const baselineCounts = await readCounts("baseline-counts");
    evidence.baselineCounts = baselineCounts;
    evidence.database.migrationCountBeforeTest = baselineCounts.migrations ?? 0;

    log("[local-workflow] running real PostgreSQL full-stack workflow test");
    const workflowTest = await exec(
      commands.node,
      ["node_modules/vitest/vitest.mjs", "run", "--project", "db", ...LOCAL_WORKFLOW_TEST_FILES],
      { cwd, env: validationEnv },
    );
    if (workflowTest.exitCode !== 0) {
      const diagnostics = redact(safeDiagnostics(workflowTest));
      throw new StageError(
        "workflow-test",
        `Local full-stack workflow test failed.${diagnostics ? `\n${diagnostics}` : ""}`,
      );
    }
    evidence.checks.workflowTestPassed = true;

    const postTestCounts = await readCounts("post-test-counts");
    evidence.postTestCounts = postTestCounts;
    const fixtureRowsRestored = JSON.stringify(postTestCounts) === JSON.stringify(baselineCounts);
    evidence.checks.fixtureRowsRestored = fixtureRowsRestored;
    if (!fixtureRowsRestored) {
      throw new StageError(
        "fixture-readback",
        "The workflow test did not restore the disposable database baseline row counts.",
      );
    }
  } catch (error) {
    mainFailure =
      error instanceof StageError
        ? new StageError(error.stage, redact(error.message))
        : new StageError(
            "unexpected",
            redact(error instanceof Error ? error.message : "Unknown local workflow failure."),
          );
  } finally {
    try {
      if (containerStarted) {
        await exec(commands.docker, ["rm", "--force", plan.containerName], {
          cwd,
          env: sourceEnv,
        });
        const remaining = await exec(
          commands.docker,
          ["ps", "-a", "--filter", `name=^/${plan.containerName}$`, "--format", "{{.Names}}"],
          { cwd, env: sourceEnv },
        );
        if (remaining.exitCode !== 0 || remaining.stdout.trim() !== "") {
          cleanupFailure = new StageError(
            "cleanup",
            "Disposable PostgreSQL container removal could not be verified.",
          );
        } else {
          evidence.checks.cleanupVerified = true;
        }
      }
    } catch (error) {
      cleanupFailure = new StageError(
        "cleanup",
        redact(error instanceof Error ? error.message : "Container cleanup failed."),
      );
    } finally {
      if (workspace) {
        try {
          await rm(workspace, { recursive: true, force: true });
        } catch (error) {
          cleanupFailure ??= new StageError(
            "cleanup",
            redact(error instanceof Error ? error.message : "Temporary workspace cleanup failed."),
          );
        }
      }
    }
  }

  if (containerStarted && !cleanupFailure) {
    evidence.checks.fixtureRowsRestored =
      evidence.postTestCounts !== null &&
      JSON.stringify(evidence.postTestCounts) === JSON.stringify(evidence.baselineCounts);
  }
  evidence.finishedAt = new Date().toISOString();
  const failure = earliestFailure([mainFailure, cleanupFailure]);
  evidence.status = failure ? "failed" : "passed";
  evidence.failure = failure ? { stage: failure.stage, message: failure.message } : null;

  try {
    await mkdir(evidenceRoot, { recursive: true });
    await writeFile(
      join(evidenceRoot, `${plan.runId}.json`),
      `${JSON.stringify(evidence, null, 2)}\n`,
      "utf8",
    );
  } catch (error) {
    const writeFailure = new StageError(
      "evidence",
      redact(error instanceof Error ? error.message : "Could not write validation evidence."),
    );
    if (!failure) throw writeFailure;
  }

  if (failure) {
    log(`[local-workflow] failed during ${failure.stage}`);
    throw failure;
  }
  log(`[local-workflow] passed; evidence written to ${join(evidenceRoot, `${plan.runId}.json`)}`);
  return evidence;
}
