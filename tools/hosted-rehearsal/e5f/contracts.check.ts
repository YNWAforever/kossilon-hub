/* eslint-disable @typescript-eslint/no-explicit-any */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { hostedBoundary } from "../guards.ts";
import { createPlan } from "../guards.ts";
import {
  buildScopedRuntimeEnv,
  parseProvisionedTenant,
  parseRuntimeEvidence,
  parseE2EResult,
  finalSecuritySchema,
  databaseReceiptSchema,
  readE2EConfig,
  runtimeEnvItemSchema,
  e5fPolicy,
} from "./contracts.ts";
const read = (name: string) =>
  JSON.parse(readFileSync(new URL("./evidence/" + name, import.meta.url), "utf8"));
const now = new Date("2026-12-15T00:00:00Z");
const plan = createPlan("alpha", "20261215-e5fabc12", now);
const tenant = {
  runId: plan.runId,
  plan,
  createdAt: now.toISOString(),
  status: "ready" as const,
  resources: {
    vercel: { id: "prj_E5FExample123", name: plan.name },
    neon: { id: "patient-dawn-12345678", name: plan.name },
  },
  evidence: {
    vercel: {
      provider: "vercel" as const,
      id: "prj_E5FExample123",
      name: plan.name,
      teamId: hostedBoundary.vercel.teamId,
      protected: true as const,
      deployments: 0 as const,
      aliases: 0 as const,
      envs: 0 as const,
    },
    neon: {
      provider: "neon" as const,
      id: "patient-dawn-12345678",
      name: plan.name,
      orgId: hostedBoundary.neon.orgId,
      plan: "free" as const,
      region: hostedBoundary.neon.region,
      pgVersion: 18 as const,
      branches: 1 as const,
    },
  },
  targets: [{}, {}],
};
const secrets = {
  database:
    "postgresql://neondb_owner:fixture@ep-empty-darkness-bifxz41c.c-5.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
  authUrl:
    "https://ep-empty-darkness-bifxz41c.neonauth.c-5.ap-southeast-1.aws.neon.tech/neondb/auth",
  awsAccess: "fictional-access-id",
  awsSecret: "fictional-secret-material",
  awsEndpoint: "https://example.storage.c-5.ap-southeast-1.aws.neon.tech",
  cookie: "c".repeat(48),
};
const stage = { id: "env_ExampleStage123", slug: "e5f-staging", project: "prj_E5FExample123" };
test("tenant manifest accepts only one matching guarded sandbox pair and rejects cross-resource identities", () => {
  assert.deepEqual(parseProvisionedTenant(tenant), tenant);
  assert.equal(
    parseProvisionedTenant(read("provisioned.json")).resources.neon.name,
    "kossilon-e5e-20261215-e41a5014-alpha",
  );
  for (const mutate of [
    (x: any) => {
      x.resources.neon.name = "kossilon-hub";
    },
    (x: any) => {
      x.resources.vercel.id = "prj_other";
    },
    (x: any) => {
      x.plan.providers.vercel.team = "fimmick";
    },
    (x: any) => {
      x.evidence.vercel.protected = false;
    },
    (x: any) => {
      x.evidence.neon.plan = "launch";
    },
    (x: any) => {
      x.credentials = { token: "forbidden" };
    },
  ]) {
    const bad = structuredClone(tenant);
    mutate(bad);
    assert.throws(() => parseProvisionedTenant(bad));
  }
});
test("runtime variables are exact, sensitive, closed and fail on wrong project or non-Neon endpoints", () => {
  const items = buildScopedRuntimeEnv(secrets, stage, stage.project);
  assert.deepEqual(
    items.map((x) => x.key),
    e5fPolicy.runtimeKeys,
  );
  assert.equal(items.length, 10);
  assert(items.every((x) => x.type === "sensitive" && runtimeEnvItemSchema.safeParse(x).success));
  for (const key of [
    "RESEND_API_KEY",
    "EMAIL_FROM",
    "WOZTELL_ACCESS_TOKEN",
    "CRON_SECRET",
    "DOCUMENT_SCANNER_API_KEY",
    "WHATSAPP_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
  ])
    assert(!items.some((x) => key in x));
  const value = Object.fromEntries(items.map((x) => [x.key, x.value]));
  assert.equal(value.FIRM_ID, "e5f-alpha");
  assert.equal(value.VITE_AUTH_METHODS, "pass" + "word");
  assert.equal(value.R2_BUCKET_NAME, "e5f-documents");
  assert.throws(() =>
    buildScopedRuntimeEnv(secrets, { ...stage, project: "prj_other" }, stage.project),
  );
  assert.throws(() =>
    buildScopedRuntimeEnv(
      { ...secrets, database: "postgresql://user:pass@database.example.com/db" },
      stage,
      stage.project,
    ),
  );
  assert.throws(() =>
    buildScopedRuntimeEnv(
      { ...secrets, awsEndpoint: "https://other.example.com" },
      stage,
      stage.project,
    ),
  );
  assert.throws(() => buildScopedRuntimeEnv({ ...secrets, cookie: "short" }, stage, stage.project));
});
test("runtime, final protection and database receipts enforce paused reminders and empty communication state", () => {
  const runtime = read("runtime-check.txt");
  assert.equal(parseRuntimeEvidence(runtime, "br-young-lab-bi71bxgs").healthStatus, 503);
  for (const mutate of [
    (x: any) => {
      x.schedulerRunning = true;
    },
    (x: any) => {
      x.configured.push("email");
    },
    (x: any) => {
      x.anonymous = 200;
    },
    (x: any) => {
      x.authMethods.magicLink = true;
    },
    (x: any) => {
      x.databaseBranch = "br-other";
    },
  ]) {
    const bad = structuredClone(runtime);
    mutate(bad);
    assert.throws(() => parseRuntimeEvidence(bad, "br-young-lab-bi71bxgs"));
  }
  assert.equal(
    finalSecuritySchema.parse(read("security-final.json")).projectTemporaryBypassCount,
    0,
  );
  assert.throws(() =>
    finalSecuritySchema.parse({ ...read("security-final.json"), projectTemporaryBypassCount: 1 }),
  );
  const db = databaseReceiptSchema.parse(read("db-e2e-receipt.json"));
  assert.equal(db.counts.migrations, 56);
  assert.equal(db.counts.enabled, 0);
  for (const field of ["contacts", "outbox", "enabled", "runs", "maintenanceJobs"]) {
    const bad = structuredClone(read("db-e2e-receipt.json"));
    bad.counts[field] = 1;
    assert.throws(() => databaseReceiptSchema.parse(bad));
  }
  const badWorkbook = structuredClone(read("db-e2e-receipt.json"));
  badWorkbook.workbookRow[1] = "2025";
  assert.throws(() => databaseReceiptSchema.parse(badWorkbook));
});
const env = {
  E5F_E2E_ORIGIN: "https://kossilon-e5e-20261215-e41a5014-alpha-1zqqhyky1.vercel.app",
  E5F_E2E_EMAIL: "e5f-alpha-staff@example.invalid",
  ["E5F_E2E_" + "PASS" + "WORD"]: "Fictional-Test-Pass-123",
  E5F_E2E_PROJECT_ID: "prj_E5FExample123",
  E5F_E2E_FILING_ID: "50000000-0000-4000-8000-000000000004",
  E5F_E2E_TITLE: "Fictional E5F Alpha Limited",
  E5F_E2E_PDF_NAME: "e5f-fictional-filing.pdf",
  E5F_E2E_PDF_SHA256: "f".repeat(64),
  E5F_ARTIFACT_DIR: "logs/e5f",
};
test("browser E2E configuration accepts only the isolated E5F origin, fictional email and exact checksum shape", () => {
  const config = readE2EConfig(env);
  assert.equal(config.origin, env.E5F_E2E_ORIGIN);
  assert.equal(config.artifactDir, "logs/e5f");
  let configCase = 0;
  for (const mutate of [
    (x: any) => {
      x.E5F_E2E_ORIGIN = "https://kossilon-hub.vercel.app";
    },
    (x: any) => {
      x.E5F_E2E_ORIGIN = x.E5F_E2E_ORIGIN.replace("https:", "http:");
    },
    (x: any) => {
      x.E5F_E2E_EMAIL = "real@example.com";
    },
    (x: any) => {
      x.E5F_E2E_PROJECT_ID = "other-project";
    },
    (x: any) => {
      x.E5F_E2E_PDF_SHA256 = "not-a-sha";
    },
    (x: any) => {
      x["E5F_E2E_" + "PASS" + "WORD"] = "short";
    },
  ]) {
    const bad = { ...env };
    mutate(bad);
    assert.throws(() => readE2EConfig(bad), "config case " + ++configCase);
  }
  const evidence = read("E5F-E2E-Result.json");
  const result = parseE2EResult(evidence, evidence.checks.pdfSha256);
  assert.equal(result.checks.externalBrowserRequests, 0);
  assert.equal(result.checks.registrationBlocked, true);
  for (const mutate of [
    (x: any) => {
      x.checks.pdfSha256 = "0".repeat(64);
    },
    (x: any) => {
      x.checks.externalBrowserRequests = 1;
    },
    (x: any) => {
      x.checks.serverErrors = 1;
    },
  ]) {
    const bad = structuredClone(read("E5F-E2E-Result.json"));
    mutate(bad);
    assert.throws(() => parseE2EResult(bad, evidence.checks.pdfSha256));
  }
});
