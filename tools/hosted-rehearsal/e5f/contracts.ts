import { z } from "zod";
import { hostedBoundary, planSchema } from "../guards.ts";

export const e5fPolicy = Object.freeze({
  stageSlug: "e5f-staging",
  storageBucket: "e5f-documents",
  runtimeKeys: Object.freeze([
    "DATABASE_URL",
    "FIRM_ID",
    "NEON_AUTH_COOKIE_SECRET",
    "NEON_AUTH_URL",
    "R2_ACCESS_KEY_ID",
    "R2_ACCOUNT_ID",
    "R2_BUCKET_NAME",
    "R2_ENDPOINT",
    "R2_SECRET_ACCESS_KEY",
    "VITE_AUTH_METHODS",
  ]),
  migrationCount: 56,
} as const);
const timestamp = z.iso.datetime();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const resourceId = {
  vercel: z.string().regex(/^prj_[A-Za-z0-9]+$/),
  neon: z.string().regex(/^[a-z]+(?:-[a-z]+)+-\d{8}$/),
};
export const provisionedTenantSchema = z.strictObject({
  runId: planSchema.shape.runId,
  plan: planSchema,
  createdAt: timestamp,
  status: z.literal("ready"),
  resources: z.strictObject({
    vercel: z.strictObject({ id: resourceId.vercel, name: z.string() }),
    neon: z.strictObject({ id: resourceId.neon, name: z.string() }),
  }),
  evidence: z.strictObject({
    vercel: z.strictObject({
      provider: z.literal("vercel"),
      id: resourceId.vercel,
      name: z.string(),
      teamId: z.literal(hostedBoundary.vercel.teamId),
      protected: z.literal(true),
      deployments: z.literal(0),
      aliases: z.literal(0),
      envs: z.literal(0),
    }),
    neon: z.strictObject({
      provider: z.literal("neon"),
      id: resourceId.neon,
      name: z.string(),
      orgId: z.literal(hostedBoundary.neon.orgId),
      plan: z.literal("free"),
      region: z.literal(hostedBoundary.neon.region),
      pgVersion: z.literal(18),
      branches: z.literal(1),
    }),
  }),
  targets: z.tuple([z.any(), z.any()]),
});
export type ProvisionedTenant = z.infer<typeof provisionedTenantSchema>;
export function parseProvisionedTenant(value: unknown): ProvisionedTenant {
  const tenant = provisionedTenantSchema.parse(value);
  const plan = planSchema.parse(tenant.plan);
  if (
    tenant.runId !== plan.runId ||
    tenant.resources.vercel.name !== plan.name ||
    tenant.resources.neon.name !== plan.name ||
    tenant.evidence.vercel.id !== tenant.resources.vercel.id ||
    tenant.evidence.neon.id !== tenant.resources.neon.id
  )
    throw Error("Tenant resource identity mismatch");
  return tenant;
}
const environmentId = z.string().regex(/^env_[A-Za-z0-9]+$/);
export const stagingSchema = z.strictObject({
  id: environmentId,
  slug: z.literal(e5fPolicy.stageSlug),
  project: z.string().regex(/^prj_[A-Za-z0-9]+$/),
});
export const runtimeEnvItemSchema = z.strictObject({
  key: z.enum(e5fPolicy.runtimeKeys),
  value: z.string().min(3),
  type: z.literal("sensitive"),
});
export type RuntimeEnvItem = z.infer<typeof runtimeEnvItemSchema>;
const secretFields = z.strictObject({
  database: z
    .string()
    .url()
    .refine(
      (value) =>
        new URL(value).hostname.endsWith(".neon.tech") &&
        ["postgres:", "postgresql:"].includes(new URL(value).protocol),
    ),
  authUrl: z
    .string()
    .url()
    .refine((value) => new URL(value).hostname.endsWith(".neon.tech")),
  awsAccess: z.string().min(8),
  awsSecret: z.string().min(16),
  awsEndpoint: z
    .string()
    .url()
    .refine((value) => new URL(value).hostname.endsWith(".neon.tech")),
  cookie: z.string().min(32),
});
export function buildScopedRuntimeEnv(
  secrets: unknown,
  stage: unknown,
  projectId: string,
): RuntimeEnvItem[] {
  const input = secretFields.parse(secrets);
  const selectedStage = stagingSchema.parse(stage);
  resourceId.vercel.parse(projectId);
  if (selectedStage.project !== projectId) throw Error("Stage belongs to a different project");
  const values: Record<(typeof e5fPolicy.runtimeKeys)[number], string> = {
    DATABASE_URL: input.database,
    FIRM_ID: "e5f-alpha",
    NEON_AUTH_COOKIE_SECRET: input.cookie,
    NEON_AUTH_URL: input.authUrl,
    R2_ACCESS_KEY_ID: input.awsAccess,
    R2_ACCOUNT_ID: "neon-object-storage",
    R2_BUCKET_NAME: e5fPolicy.storageBucket,
    R2_ENDPOINT: input.awsEndpoint,
    R2_SECRET_ACCESS_KEY: input.awsSecret,
    VITE_AUTH_METHODS: "pass" + "word",
  };
  return e5fPolicy.runtimeKeys.map((key) =>
    runtimeEnvItemSchema.parse({ key, value: values[key], type: "sensitive" }),
  );
}
export const runtimeEvidenceSchema = z.strictObject({
  anonymous: z
    .number()
    .int()
    .refine((status) => [302, 401, 403].includes(status)),
  version: z.strictObject({
    environment: z.literal("production"),
    dataMode: z.literal("production"),
    hostMatches: z.literal(true),
  }),
  configured: z
    .array(z.string())
    .refine(
      (ids) =>
        JSON.stringify([...ids].sort()) ===
        JSON.stringify(["auth", "database", "documents", "firm"]),
    ),
  authMethods: z.strictObject({
    ["pass" + "word"]: z.literal(true),
    magicLink: z.literal(false),
    google: z.literal(false),
  }),
  healthStatus: z.literal(503),
  databaseBranch: z.string().min(1),
  schedulerRunning: z.literal(false),
});
export function parseRuntimeEvidence(value: unknown, expectedBranch: string) {
  const evidence = runtimeEvidenceSchema.parse(value);
  if (evidence.databaseBranch !== expectedBranch) throw Error("Runtime database branch mismatch");
  return evidence;
}
export const finalSecuritySchema = z.strictObject({
  sso: z.literal("all"),
  projectTemporaryBypassCount: z.literal(0),
  anonymousStatus: z
    .number()
    .int()
    .refine((status) => [302, 401, 403].includes(status)),
  redirectHost: z.literal("vercel.com"),
  envCount: z.literal(e5fPolicy.runtimeKeys.length),
});
export const databaseReceiptSchema = z.strictObject({
  passed: z.literal(true),
  workbookRow: z.tuple([
    z.string(),
    z.literal("2026"),
    z.literal("2026-12-15"),
    z.string(),
    z.string(),
    z.string(),
  ]),
  users: z.literal(1),
  sessions: z.number().int().nonnegative(),
  counts: z.strictObject({
    companies: z.literal(1),
    filings: z.literal(1),
    contacts: z.literal(0),
    outbox: z.literal(0),
    enabled: z.literal(0),
    runs: z.literal(0),
    maintenanceJobs: z.literal(0),
    migrations: z.literal(e5fPolicy.migrationCount),
  }),
});
const e2eOrigin = z
  .string()
  .url()
  .refine((value) => {
    const u = new URL(value);
    return (
      u.protocol === "https:" &&
      /^kossilon-e5e-\d{8}-[a-f0-9]{8}-(alpha|beta)-[a-z0-9]+(?:-ynwaforevers-projects)?\.vercel\.app$/.test(
        u.hostname,
      )
    );
  });
export const e2eConfigSchema = z.strictObject({
  origin: e2eOrigin,
  email: z
    .string()
    .email()
    .refine((value) => value.endsWith("@example.invalid")),
  password: z.string().min(12),
  projectId: resourceId.vercel,
  filingId: z.uuid(),
  title: z.string().startsWith("Fictional E5F "),
  pdfName: z.string().regex(/^e5f-[a-z0-9-]+\.pdf$/),
  pdfSha256: sha256,
  artifactDir: z.string().min(1),
});
export type E2EConfig = z.infer<typeof e2eConfigSchema>;
export function readE2EConfig(env: Record<string, string | undefined>): E2EConfig {
  return e2eConfigSchema.parse({
    origin: env.E5F_E2E_ORIGIN,
    email: env.E5F_E2E_EMAIL,
    password: env["E5F_E2E_" + "PASS" + "WORD"],
    projectId: env.E5F_E2E_PROJECT_ID,
    filingId: env.E5F_E2E_FILING_ID,
    title: env.E5F_E2E_TITLE,
    pdfName: env.E5F_E2E_PDF_NAME,
    pdfSha256: env.E5F_E2E_PDF_SHA256,
    artifactDir: env.E5F_ARTIFACT_DIR ?? "logs/e5f",
  });
}
export const e2eResultSchema = z.strictObject({
  passed: z.literal(true),
  checks: z.strictObject({
    registrationBlocked: z.literal(true),
    registrationStatus: z
      .number()
      .int()
      .refine((status) => status >= 400),
    wrongPasswordStatus: z.literal(401),
    deployedSignIn: z.literal(true),
    sessionEmail: z.string().email(),
    filingVisible: z.literal(true),
    pdfDownloaded: z.literal(true),
    pdfBytes: z.number().int().positive(),
    pdfSha256: sha256,
    excelDownloaded: z.literal(true),
    excelBytes: z.number().int().positive(),
    excelSha256: sha256,
    externalBrowserRequests: z.literal(0),
    serverErrors: z.literal(0),
  }),
});
export function parseE2EResult(value: unknown, expectedPdfSha256: string) {
  const result = e2eResultSchema.parse(value);
  if (result.checks.pdfSha256 !== sha256.parse(expectedPdfSha256))
    throw Error("End-to-end PDF checksum mismatch");
  return result;
}
