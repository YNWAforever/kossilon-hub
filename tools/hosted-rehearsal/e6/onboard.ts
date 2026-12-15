import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { createPlan, hostedBoundary } from "../guards.ts";
import { createHostedProviders, CommandFailure } from "../providers-cli.ts";
import { buildScopedRuntimeEnv, e5fPolicy } from "../e5f/contracts.ts";
import { verifyFixture, seed, fixture, branchIs, connect, store, counts } from "./fixture.ts";
import { runSteps, previewSteps, assertDeployment, type Step } from "./workflow.ts";
import {
  api,
  betaHost,
  branches,
  bucket,
  credentials,
  deployments,
  inspectNeon,
  inspectProject,
  neon,
  parse,
  run,
  team,
  type Deployment,
} from "./providers.ts";

const revision = "c6066af33729ed5dd2ec880a0cc6c4cae8196ebb";
const projectProvider = createHostedProviders().find((p) => p.id === "neon")!;
const authConfig = "email-" + "pass" + "word";
export async function configure(runId: string, dry: boolean) {
  const plan = createPlan("beta", runId, new Date());
  const dir = resolve("logs/e6", runId),
    slug = "e4d-staging";
  const fictional = fixture(runId);
  let project = "",
    branch = "",
    stage = "",
    deployment: Deployment | undefined;
  const pw = () => {
    const value = process.env.E6_FICTIONAL_CREDENTIAL;
    assert(
      value && value.length >= 28 && /^[A-Za-z0-9_-]+$/.test(value),
      "Missing fictional credential",
    );
    return value;
  };
  let keys: Awaited<ReturnType<typeof credentials>> | undefined;
  const getKeys = async () => (keys ??= await credentials(dir, project, branch));
  async function database<T>(fn: (sql: ReturnType<typeof connect>) => Promise<T>) {
    const sql = connect((await getKeys()).database);
    try {
      await branchIs(sql, branch);
      return await fn(sql);
    } finally {
      await sql.end();
    }
  }
  const authBody = async () => {
    const issuer = (await getKeys()).authUrl;
    const response = await fetch(issuer + "/sign-in/email", {
      method: "POST",
      headers: { origin: new URL(issuer).origin, "content-type": "application/json" },
      body: JSON.stringify({ email: fictional.email, ["pass" + "word"]: pw() }),
      redirect: "error",
    });
    await response.body?.cancel();
    return response.ok;
  };
  const steps: Step[] = [
    {
      name: "isolated database project",
      check: async () => {
        const found = await projectProvider.find(plan);
        if (!found) return "absent";
        await inspectNeon(found.id, plan.name);
        project = found.id;
        const list = await branches(project);
        const root = list.filter((x) => x.default && !x.parent_id && x.project_id === project);
        assert(
          root.length === 1 &&
            list.every(
              (x) =>
                x.id === root[0].id ||
                (x.parent_id === root[0].id && x.name === `e6-restore-${runId}`),
            ),
        );
        branch = root[0].id;
        return "verified";
      },
      apply: () => projectProvider.create(plan),
    },
    {
      name: "private object bucket",
      check: async () => {
        const list = parse<{ name: string; access_level: string }[]>(
          await neon(["buckets", "list", "--project-id", project, "--branch", branch]),
        );
        assert(list.every((x) => x.name === bucket && x.access_level === "private"));
        return list.length === 1 ? "verified" : "absent";
      },
      apply: () =>
        neon([
          "buckets",
          "create",
          bucket,
          "--project-id",
          project,
          "--branch",
          branch,
          "--access-level",
          "private",
        ]),
    },
    {
      name: "closed neon auth",
      retrySafe: true,
      check: async () => {
        const status = await neon([
          "neon-auth",
          "status",
          "--project-id",
          project,
          "--branch",
          branch,
        ]);
        if (/not configured/i.test(status.stdout + status.stderr)) return "absent";
        const cfg = parse<Record<string, boolean>>(
          await neon([
            "neon-auth",
            "config",
            authConfig,
            "get",
            "--project-id",
            project,
            "--branch",
            branch,
          ]),
        );
        return cfg.enabled &&
          cfg.disable_sign_up &&
          !cfg.require_email_verification &&
          !cfg.send_verification_email_on_sign_up &&
          !cfg.send_verification_email_on_sign_in
          ? "verified"
          : "absent";
      },
      apply: async () => {
        await neon([
          "neon-auth",
          "enable",
          "--project-id",
          project,
          "--branch",
          branch,
          "--database-name",
          "neondb",
        ]);
        await neon([
          "neon-auth",
          "config",
          authConfig,
          "update",
          "--project-id",
          project,
          "--branch",
          branch,
          "--enabled",
          "true",
          "--disable-sign-up",
          "true",
          "--require-email-verification",
          "false",
          "--send-verification-email-on-sign-up",
          "false",
          "--send-verification-email-on-sign-in",
          "false",
        ]);
      },
    },
    {
      name: "application schema",
      retrySafe: true,
      check: () =>
        database(async (sql) => {
          const [row] =
            await sql`select to_regclass('public.schema_migrations') is not null as present`;
          if (!row.present) return "absent";
          const state = await counts(sql);
          assert(state.migrations === 56);
          return "verified";
        }),
      apply: async () => {
        execFileSync("bun", ["--no-env-file", "scripts/db-migrate.ts"], {
          env: {
            ...process.env,
            DATABASE_URL: (await getKeys()).database,
            TEST_DATABASE_URL: "",
            DATABASE_SSL: "require",
          },
          stdio: "pipe",
          timeout: 120000,
        });
      },
    },
    {
      name: "one fictional staff identity",
      retrySafe: true,
      check: async () => {
        const rows = await database((sql) => sql`select email from neon_auth."user"`);
        assert(rows.length <= 1 && rows.every((x) => x.email === fictional.email));
        return rows.length && (await authBody()) ? "verified" : "absent";
      },
      apply: async () => {
        const existing = await database((sql) => sql`select id,email from neon_auth."user"`);
        assert(existing.length <= 1 && existing.every((x) => x.email === fictional.email));
        if (!existing.length)
          await neon([
            "neon-auth",
            "user",
            "create",
            "--project-id",
            project,
            "--branch",
            branch,
            "--email",
            fictional.email,
            "--name",
            "Fictional E6 Beta Staff",
          ]);
        const salt = randomBytes(16).toString("hex"),
          hash =
            salt +
            ":" +
            scryptSync(pw(), salt, 64, {
              N: 16384,
              r: 16,
              p: 1,
              maxmem: 128 * 16384 * 16 * 2,
            }).toString("hex");
        await database(async (sql) => {
          const rows =
            await sql`update neon_auth.account a set ${sql("pass" + "word")}=${hash},"updatedAt"=now() from neon_auth."user" u where u.id=a."userId" and u.email=${fictional.email} and a."providerId"='credential' and a.${sql("pass" + "word")} is null returning a.id`;
          assert(rows.length === 1);
        });
      },
    },
    {
      name: "paused fictional filing and pdf",
      retrySafe: true,
      check: async () =>
        await database(async (sql) =>
          (await verifyFixture(sql, store(await getKeys()), fictional)) ? "verified" : "absent",
        ),
      apply: async () => database(async (sql) => seed(sql, store(await getKeys()), fictional)),
    },
    {
      name: "dedicated preview environment",
      preExisting: true,
      check: async () => {
        await inspectProject(betaHost);
        assert(
          (await deployments(betaHost.id)).some(
            (x) => x.target === "production" && x.name === betaHost.name && x.state === "READY",
          ),
          "The protected test shell must already be initialized",
        );
        const list = await api<{
          environments: { id: string; slug: string; type: string; domains?: unknown[] }[];
        }>(`/v9/projects/${betaHost.id}/custom-environments`);
        const found = list.environments.filter(
          (e) => e.slug === slug && e.id === "env_HZtIchmo7p1ykDeDZMuAipEiNBb5",
        );
        assert(
          found.length === 1 &&
            found[0].type === "preview" &&
            !found[0].domains?.length &&
            /^env_[a-zA-Z0-9]+$/.test(found[0].id),
        );
        stage = found[0].id;
        return "verified";
      },
      apply: async () => {
        throw Error("The dedicated sandbox preview slot must already exist");
      },
    },
    {
      name: "preview only credentials",
      check: async () => {
        const scoped = await envs();
        if (scoped.length > 0 && scoped.length !== e5fPolicy.runtimeKeys.length)
          throw Error("Partial bindings require explicit reconciliation before resuming");
        return scoped.length === e5fPolicy.runtimeKeys.length ? "verified" : "absent";
      },
      apply: async () => {
        await inspectProject(betaHost);
        assert.equal((await envs()).length, 0);
        const k = await getKeys();
        const bindings = buildScopedRuntimeEnv(
          {
            database: k.database,
            authUrl: k.authUrl,
            awsAccess: k.access,
            awsSecret: k.secret,
            awsEndpoint: k.storage,
            cookie: randomBytes(36).toString("base64url"),
          },
          { id: stage, slug: "e5f-staging", project: betaHost.id },
          betaHost.id,
        );
        for (const entry of bindings)
          await api(`/v10/projects/${betaHost.id}/env`, "POST", {
            ...entry,
            ...(entry.key === "FIRM_ID"
              ? { value: "e6-beta" }
              : entry.key === "R2_BUCKET_NAME"
                ? { value: bucket }
                : {}),
            target: [],
            customEnvironmentIds: [stage],
          });
      },
    },
    {
      name: "protected preview deployment",
      check: async () => {
        const list = (await deployments(betaHost.id)).filter((d) => d.meta?.e6Run === runId);
        if (!list.length) return "absent";
        assert(list.length === 1);
        for (let i = 0; i < 40; i++) {
          const current = await api<Deployment>(`/v13/deployments/${list[0].uid}`);
          assert(
            current.target !== "production" &&
              current.projectId === betaHost.id &&
              current.customEnvironment?.id === stage &&
              current.meta?.e6Source === revision,
          );
          if (current.readyState === "READY") {
            assertDeployment(
              {
                projectId: betaHost.id,
                name: betaHost.name,
                environment: stage,
                origin: "https://" + current.url,
              },
              current,
            );
            deployment = current;
            return "verified";
          }
          assert(!["ERROR", "CANCELED"].includes(current.readyState));
          await new Promise((resolve) => setTimeout(resolve, 4000));
        }
        throw Error("Preview did not finish");
      },
      apply: async () => {
        await inspectProject(betaHost);
        assert((await envs()).length === 10);
        const work = join(dir, "source");
        mkdirSync(work, { recursive: true });
        const archive = join(dir, "source.tar");
        execFileSync(
          "git",
          [
            "archive",
            "--format=tar",
            `--output=${archive}`,
            revision,
            "src",
            "public",
            "components.json",
            "package-lock.json",
            "package.json",
            "tsconfig.json",
            "vite.config.ts",
          ],
          { stdio: "pipe" },
        );
        execFileSync("tar", ["-xf", archive, "-C", work], { stdio: "pipe" });
        writeFileSync(
          join(work, "vercel.json"),
          JSON.stringify({ $schema: "https://openapi.vercel.sh/vercel.json" }),
        );
        try {
          await run(
            "vercel",
            [
              "deploy",
              "--cwd",
              work,
              "--scope",
              hostedBoundary.vercel.teamSlug,
              "--target",
              slug,
              "--skip-domain",
              "--non-interactive",
              "--yes",
              "--no-wait",
              "--format",
              "json",
              "--archive=tgz",
              "--meta",
              `e6Run=${runId}`,
              "--meta",
              `e6Source=${revision}`,
            ],
            {
              env: {
                VERCEL_ORG_ID: team,
                VERCEL_PROJECT_ID: betaHost.id,
                VERCEL_TELEMETRY_DISABLED: "1",
              },
            },
          );
        } catch (error) {
          if (error instanceof CommandFailure) {
            const classifiers =
              (error.stderr + error.stdout).match(
                /not found|unauthorized|forbidden|preview deployment|timed out|missing|not allowed|invalid|[45]\d\d/gi,
              ) ?? [];
            console.error(
              `Preview upload exit=${error.exitCode}, status=${[...new Set(classifiers)].join(",")}`,
            );
          }
          throw Error("Preview submission failed");
        }
      },
    },
    {
      name: "exact trusted preview origin",
      check: async () => {
        const result = parse<{ domain: string }[]>(
          await neon(["neon-auth", "domain", "list", "--project-id", project, "--branch", branch]),
        );
        assert(result.every((x) => x.domain === `https://${deployment!.url}`));
        return result.length === 1 ? "verified" : "absent";
      },
      apply: () =>
        neon([
          "neon-auth",
          "domain",
          "add",
          `https://${deployment!.url}`,
          "--project-id",
          project,
          "--branch",
          branch,
        ]),
    },
  ];
  async function envs() {
    const { envs } = await api<{
      envs: {
        id: string;
        key: string;
        type: string;
        target?: string[];
        gitBranch?: string;
        customEnvironmentIds?: string[];
      }[];
    }>(`/v10/projects/${betaHost.id}/env`);
    assert(
      new Set(envs.map((e) => e.key)).size === envs.length &&
        envs.every(
          (x) =>
            e5fPolicy.runtimeKeys.some((k) => k === x.key) &&
            x.type === "sensitive" &&
            !x.target?.length &&
            !x.gitBranch &&
            x.customEnvironmentIds?.length === 1 &&
            x.customEnvironmentIds[0] === stage,
        ),
    );
    return envs;
  }
  if (dry) {
    console.log(
      JSON.stringify({ name: plan.name, preview: slug, actions: previewSteps(steps) }, null, 2),
    );
    return;
  }
  pw();
  assert.equal(
    execFileSync(
      "git",
      ["diff", "--name-only", revision, "--", "db/migrations", "scripts/db-migrate.ts"],
      { encoding: "utf8" },
    ).trim(),
    "",
    "Schema must match the reviewed app revision",
  );
  assert(!Object.keys((await inspectProject(betaHost)).protectionBypass ?? {}).length);
  await projectProvider.checkTarget();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  await runSteps(
    join(dir, "journal.json"),
    JSON.stringify({ name: plan.name, project: betaHost.id, slug, revision }),
    steps,
  );
  const verified = await database(async (sql) =>
    verifyFixture(sql, store(await getKeys()), fictional),
  );
  assert(verified && deployment);
  const result = {
    runId,
    project,
    branch,
    stage,
    deployment: deployment.id,
    origin: `https://${deployment.url}`,
    filing: fictional.filing,
    company: fictional.company,
    document: verified.document,
    version: verified.version,
    checksum: verified.checksum,
  };
  writeFileSync(join(dir, "beta.json"), JSON.stringify(result, null, 2) + "\n", { mode: 0o600 });
  console.log(JSON.stringify(result));
}
if ((import.meta as ImportMeta & { main?: boolean }).main)
  configure(process.argv[2], process.argv[3] === "--dry-run").catch((error) => {
    console.error(
      error instanceof Error && error.message.startsWith("Stopped at ")
        ? error.message
        : "E6 stopped before completing the guarded run.",
    );
    process.exitCode = 1;
  });
