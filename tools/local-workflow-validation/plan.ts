import { randomBytes } from "node:crypto";

export const LOCAL_WORKFLOW_POSTGRES_IMAGE = "postgres:18-alpine";
export const LOCAL_WORKFLOW_TEST_FILES = [
  "src/test/local-workflow-validation.integration.test.ts",
  "src/test/local-document-filing-validation.integration.test.ts",
] as const;
export const LOCAL_WORKFLOW_CONFIG_DIR = "logs/local-workflow-validation";

export const PAUSED_PILOT_ENVIRONMENT = {
  KOSSILON_OPERATING_PROFILE: "email-first-pilot",
  KOSSILON_PAUSE_AUTOMATIC_REMINDERS: "1",
  KOSSILON_PAUSE_CLIENT_MESSAGING: "1",
  KOSSILON_PAUSE_CLIENT_LINKS: "1",
  KOSSILON_PAUSE_STAFF_INVITATIONS: "1",
  KOSSILON_PAUSE_DOCUMENT_INTAKE: "1",
  KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE: "1",
} as const;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const SAFE_SYSTEM_ENV = new Set([
  "PATH",
  "PATHEXT",
  "SYSTEMROOT",
  "SYSTEMDRIVE",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "TMPDIR",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "PROGRAMDATA",
  "NUMBER_OF_PROCESSORS",
  "PROCESSOR_ARCHITECTURE",
  "OS",
  "LANG",
  "LC_ALL",
  "TERM",
]);

export type LocalWorkflowPlan = {
  runId: string;
  containerName: string;
  databaseName: string;
  databaseUser: string;
  databasePassword: string;
  postgresImage: string;
};

type CreatePlanOptions = {
  now?: Date;
  suffix?: string;
};

function utcRunStamp(date: Date): string {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replaceAll("-", "")
    .replaceAll(":", "");
}

export function createLocalWorkflowPlan(options: CreatePlanOptions = {}): LocalWorkflowPlan {
  const now = options.now ?? new Date();
  const suffix = options.suffix ?? randomBytes(4).toString("hex");
  if (!/^[a-f0-9]{8}$/.test(suffix)) {
    throw new Error("Local workflow suffix must be eight lowercase hexadecimal characters.");
  }
  if (Number.isNaN(now.getTime())) {
    throw new Error("Local workflow timestamp is invalid.");
  }
  const runId = `${utcRunStamp(now)}-${suffix}`;
  return {
    runId,
    containerName: `kossilon-local-workflow-${runId}`,
    databaseName: `kossilon_workflow_${suffix}`,
    databaseUser: "kossilon_workflow",
    databasePassword: randomBytes(24).toString("base64url"),
    postgresImage: LOCAL_WORKFLOW_POSTGRES_IMAGE,
  };
}

export function renderPostgresEnvFile(plan: LocalWorkflowPlan): string {
  return [
    `POSTGRES_USER=${plan.databaseUser}`,
    `POSTGRES_PASSWORD=${plan.databasePassword}`,
    `POSTGRES_DB=${plan.databaseName}`,
    "",
  ].join("\n");
}

export function dockerRunArguments(plan: LocalWorkflowPlan, envFilePath: string): string[] {
  return [
    "run",
    "--detach",
    "--rm",
    "--pull=never",
    "--name",
    plan.containerName,
    "--label",
    `kossilon.local-workflow.run=${plan.runId}`,
    "--label",
    "kossilon.local-workflow.role=database",
    "--publish",
    "127.0.0.1::5432",
    "--env-file",
    envFilePath,
    plan.postgresImage,
  ];
}

export function databaseUrlFor(plan: LocalWorkflowPlan, port: number): string {
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("A valid local PostgreSQL port is required.");
  }
  return `postgres://${plan.databaseUser}:${encodeURIComponent(plan.databasePassword)}@127.0.0.1:${port}/${plan.databaseName}`;
}

export function parseLoopbackPort(output: string): number {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length !== 1) {
    throw new Error("Docker must publish exactly one loopback PostgreSQL mapping.");
  }
  const match = /^127\.0\.0\.1:(\d{1,5})$/.exec(lines[0]);
  if (!match) {
    throw new Error("Docker PostgreSQL port is not bound to loopback 127.0.0.1.");
  }
  const port = Number(match[1]);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error("Docker returned an invalid loopback port.");
  }
  return port;
}

export function assertLoopbackDatabaseUrl(value: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("A valid loopback PostgreSQL database URL is required.");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error("The local workflow requires a PostgreSQL database URL.");
  }
  if (!LOOPBACK_HOSTS.has(parsed.hostname)) {
    throw new Error("The local workflow only permits loopback PostgreSQL targets.");
  }
  return parsed;
}

type BuildEnvironmentOptions = {
  sourceEnv: NodeJS.ProcessEnv;
  databaseUrl: string;
  dotenvPath: string;
  plan: LocalWorkflowPlan;
};

export function buildValidationEnvironment({
  sourceEnv,
  databaseUrl,
  dotenvPath,
  plan,
}: BuildEnvironmentOptions): NodeJS.ProcessEnv {
  assertLoopbackDatabaseUrl(databaseUrl);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(sourceEnv)) {
    if (value !== undefined && SAFE_SYSTEM_ENV.has(key.toUpperCase())) env[key] = value;
  }
  return {
    ...env,
    DATABASE_URL: databaseUrl,
    TEST_DATABASE_URL: databaseUrl,
    DATABASE_SSL: "disable",
    PGSSLMODE: "disable",
    NODE_ENV: "test",
    DOTENV_CONFIG_PATH: dotenvPath,
    DOTENV_CONFIG_QUIET: "true",
    KOSSILON_LOCAL_WORKFLOW_RUN_ID: plan.runId,
    KOSSILON_LOCAL_WORKFLOW_DATABASE: plan.databaseName,
    ...PAUSED_PILOT_ENVIRONMENT,
  };
}

export function redactLocalValidationText(
  value: string,
  plan: LocalWorkflowPlan,
  databaseUrl?: string,
): string {
  let redacted = value;
  if (databaseUrl) redacted = redacted.replaceAll(databaseUrl, "[redacted-database-url]");
  redacted = redacted.replaceAll(plan.databasePassword, "[redacted-password]");
  redacted = redacted.replaceAll(encodeURIComponent(plan.databasePassword), "[redacted-password]");
  return redacted.replace(/postgres(?:ql)?:\/\/[^\s"'`]+/gi, "[redacted-database-url]");
}
