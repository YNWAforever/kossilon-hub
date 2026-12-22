import assert from "node:assert/strict";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readXlsxWorkbook } from "@/features/nar-import/xlsx/workbook";
import { readManagementReport } from "@/features/operations/reports/report-repository";
import { databaseFingerprint } from "@/features/operations/health-http";
import { EXPECTED_MIGRATIONS } from "@/features/operations/schema-health";
import { createPlan } from "../guards.ts";
import {
  api,
  betaHost,
  alphaHost,
  revokeAccess,
  type AccessIntent,
  branches,
  bucket,
  credentials,
  endpointBounds,
  inspectNeon,
  inspectProject,
  neon,
  type Deployment,
} from "./providers.ts";
import { assertDeployment, assertEndpoints, withJournalLock, writeReceipt } from "./workflow.ts";
import { branchIs, connect, counts, fixture, sha, store, verifyFixture } from "./fixture.ts";

const alphaProject = "spring-salad-36554899";
function read<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
function sealed(name: string) {
  const value = process.env[name];
  assert(value);
  return value;
}
async function workbook(bytes: Uint8Array, title: string) {
  const book = await readXlsxWorkbook(bytes);
  const rows = [...book.sheets[0].rows.values()].map((row) =>
    [...row.values()].map((cell) => cell.text),
  );
  assert(
    rows.length === 5 &&
      rows[4][0] === title &&
      rows[4][1] === "2026" &&
      rows[4][2] === "2026-12-15",
  );
  return rows[4];
}
async function snapshot(sql: ReturnType<typeof connect>) {
  const tables = await sql<
    { tablename: string }[]
  >`select tablename from pg_tables where schemaname='public' order by tablename`;
  const names = tables.map((r) => r.tablename);
  assert(names.length >= 70 && names.every((name) => /^[a-z][a-z_0-9]*$/.test(name)));
  const data = await sql.unsafe(
    names
      .map(
        (name, index) =>
          `select ${index} as ordinal, coalesce(jsonb_agg(to_jsonb(entry) order by to_jsonb(entry)::text),'[]'::jsonb)::text as rows from public."${name}" entry`,
      )
      .join(" union all ") + " order by ordinal",
  );
  return {
    tables: names.length,
    hash: sha(JSON.stringify(data.map((row) => [names[row.ordinal], row.rows]))),
  };
}
let checkpoint = "target and storage checks";
async function main(runId: string) {
  const plan = createPlan("beta", runId, new Date()),
    dir = resolve("logs/e6", runId);
  const temporaryAccess = join(dir, "access-intent.json");
  if (existsSync(temporaryAccess)) {
    const records = read<AccessIntent[]>(temporaryAccess);
    assert(
      Array.isArray(records) &&
        records.every((record) => record.note.startsWith(`E6 ${runId} `) && !record.key),
    );
    await revokeAccess(records);
    unlinkSync(temporaryAccess);
  }
  const beta = read<{
    runId: string;
    project: string;
    branch: string;
    stage: string;
    deployment: string;
    origin: string;
    document: string;
    version: string;
  }>(join(dir, "beta.json"));
  assert(beta.runId === runId && /^dpl_[a-zA-Z0-9]+$/.test(beta.deployment));
  const f = fixture(runId);
  await inspectNeon(beta.project, plan.name);
  await inspectNeon(alphaProject, alphaHost.name);
  const aDep = read<{ id: string; url: string; environment: string; project: string }>(
    "logs/e5f/deployment.json",
  );
  const aDb = read<{ branch: string; databaseHost: string; authIssuer: string; project: string }>(
    "logs/e5f/runtime-bindings.json",
  );
  const aSeed = read<{
    filing: string;
    title: string;
    email: string;
    key: string;
    checksum: string;
    documentId: string;
    versionId: string;
  }>("logs/e5f/seed.json");
  assert(
    aDep.project === alphaHost.id &&
      aDb.project === alphaProject &&
      /^dpl_[a-zA-Z0-9]+$/.test(aDep.id),
  );
  const hosts = [
    {
      ...alphaHost,
      origin: aDep.url,
      environment: aDep.environment,
      deployment: aDep.id,
      branch: aDb.branch,
      filing: aSeed.filing,
      title: aSeed.title,
      email: aSeed.email,
      checksum: aSeed.checksum,
      document: aSeed.documentId,
      version: aSeed.versionId,
      pdf: "e5f-fictional-filing.pdf",
      pass: sealed("E6_ALPHA_CREDENTIAL"),
    },
    {
      ...betaHost,
      origin: beta.origin,
      environment: beta.stage,
      deployment: beta.deployment,
      branch: beta.branch,
      filing: f.filing,
      title: f.title,
      email: f.email,
      checksum: f.checksum,
      document: beta.document,
      version: beta.version,
      pdf: f.fileName,
      pass: sealed("E6_FICTIONAL_CREDENTIAL"),
    },
  ];
  const betaKeys = await credentials(dir, beta.project, beta.branch);
  const alphaKeys = {
    database: sealed("E6_ALPHA_DATABASE"),
    authUrl: aDb.authIssuer,
    storage: sealed("E6_ALPHA_STORAGE"),
    access: sealed("E6_ALPHA_STORAGE_ACCESS"),
    secret: sealed("E6_ALPHA_STORAGE_SECRET"),
  };
  assertEndpoints(await endpointBounds(alphaProject, aDb.branch), alphaKeys);
  assert(
    new URL(alphaKeys.database).hostname === aDb.databaseHost &&
      betaKeys.access !== alphaKeys.access,
  );
  const a = connect(alphaKeys.database),
    b = connect(betaKeys.database);

  const access: AccessIntent[] = [];
  try {
    await branchIs(a, aDb.branch);
    await branchIs(b, beta.branch);
    await counts(a);
    await counts(b);
    const alphaStorage = store(alphaKeys, "e5f-documents");
    const before = await snapshot(a);
    const alphaPdf = async () => {
      const object = await alphaStorage.get(aSeed.key);
      assert(
        object &&
          object.checksum === aSeed.checksum &&
          object.contentType === "application/pdf" &&
          sha(new Uint8Array(object.body)) === aSeed.checksum,
      );
      return object.checksum;
    };
    await alphaPdf();
    await assert.rejects(
      store({ ...betaKeys, storage: alphaKeys.storage }, "e5f-documents").get(aSeed.key),
      /403|401/,
    );
    await assert.rejects(
      store({ ...alphaKeys, storage: betaKeys.storage }, bucket).get(f.key),
      /403|401/,
    );
    for (const [i, host] of hosts.entries()) {
      const p = await inspectProject(host);
      assert(!Object.keys(p.protectionBypass ?? {}).length);
      const actual = await api<Deployment>(`/v13/deployments/${host.deployment}`);
      assertDeployment(
        { projectId: host.id, name: host.name, environment: host.environment, origin: host.origin },
        actual,
        i === 0,
      );
      if (i === 1) assert(actual.meta?.e6Run === runId);
      const response = await fetch(host.origin + "/api/version", { redirect: "manual" });
      await response.body?.cancel();
      assert(
        response.status === 302 &&
          new URL(response.headers.get("location")!).hostname === "vercel.com",
      );
    }
    const sessions = [];
    for (const [index, host] of hosts.entries()) {
      checkpoint = index === 0 ? "Alpha runtime and sign-in" : "Beta runtime and sign-in";
      const entry: { id: string; note: string; key?: string } = {
        id: host.id,
        note: `E6 ${runId} ${randomUUID()}`,
      };
      access.push(entry);
      writeReceipt(
        temporaryAccess,
        access.map(({ id, note }) => ({ id, note })),
      );
      const issued = await api<{
        protectionBypass: Record<string, { scope: string; note?: string }>;
      }>(`/v1/projects/${host.id}/protection-bypass`, "PATCH", { generate: { note: entry.note } });
      const keys = Object.entries(issued.protectionBypass).filter(
        ([, v]) => v.scope === "automation-bypass" && v.note === entry.note,
      );
      assert(keys.length === 1);
      entry.key = keys[0][0];
      const call = (path: string, opts: RequestInit = {}) =>
        fetch(new URL(path, host.origin), {
          ...opts,
          redirect: "manual",
          headers: { ...opts.headers, "x-vercel-protection-bypass": entry.key! },
        });
      for (let i = 0; i < 15; i++) {
        const r = await call("/api/version");
        await r.body?.cancel();
        if (r.ok) break;
        assert(i < 14);
        await new Promise((resolve) => setTimeout(resolve, 1200));
      }
      async function jsonCheck(path: string, status: number) {
        for (let attempt = 0; attempt < 10; attempt++) {
          const response = await call(path);
          if (
            response.status === status &&
            response.headers.get("content-type")?.includes("application/json")
          )
            return response.json();
          await response.body?.cancel();
          if (attempt === 9) throw Error(`Expected JSON ${path} (${response.status})`);
          await new Promise((resolve) => setTimeout(resolve, 1500));
        }
        throw Error("Protected endpoint not ready");
      }
      const caps = await jsonCheck("/api/capabilities", 200);
      assert.deepEqual(
        caps.capabilities
          .filter((x: { configured: boolean }) => x.configured)
          .map((x: { id: string }) => x.id)
          .sort(),
        ["auth", "database", "documents", "firm"],
      );
      const health = await jsonCheck("/api/health", 503);
      // Public health names the branch only as a fingerprint. A host deployed
      // before that change still reports the raw branch id.
      const expected = databaseFingerprint({ database: "neondb", branchId: host.branch });
      assert(
        (health.database.fingerprint === expected || health.database.branchId === host.branch) &&
          health.scheduler.running === false,
      );
      const login = async (email: string, secret: string) =>
        call("/api/auth/sign-in/email", {
          method: "POST",
          headers: { origin: host.origin, "content-type": "application/json" },
          body: JSON.stringify({ email, ["pass" + "word"]: secret }),
        });
      const foreign = hosts.find((x) => x !== host)!;
      const rejected = await login(foreign.email, foreign.pass);
      assert.equal(rejected.status, 401);
      await rejected.body?.cancel();
      if (host === hosts[1]) {
        const register = await call("/api/auth/sign-up/email", {
          method: "POST",
          headers: { origin: host.origin, "content-type": "application/json" },
          body: JSON.stringify({
            email: "closed-registration@example.invalid",
            name: "Fictional",
            ["pass" + "word"]: host.pass,
          }),
        });
        assert.equal(register.status, 403);
        await register.body?.cancel();
      }
      const auth = await login(host.email, host.pass);
      assert(auth.ok);
      const pairs = auth.headers.getSetCookie().map((s) => s.split(";", 1)[0]);
      await auth.body?.cancel();
      assert(pairs.length);
      const info = await (
        await call("/api/auth/get-session", { headers: { cookie: pairs.join("; ") } })
      ).json();
      assert(info?.user?.email === host.email);
      sessions.push({ call, pairs, key: entry.key });
    }
    checkpoint = "paired Chromium browser checks";
    const input = {
      hosts: hosts.map(({ origin, title, filing, pdf, checksum, document, version }) => ({
        origin,
        title,
        filing,
        pdf,
        checksum,
        document,
        version,
      })),
      sessions: sessions.map(({ pairs, key }) => ({ pairs, key })),
    };
    let output: string;
    try {
      output = execFileSync(
        "node",
        ["--experimental-strip-types", resolve("tools/hosted-rehearsal/e6/browser.ts")],
        {
          encoding: "utf8",
          input: JSON.stringify(input),
          maxBuffer: 1024 * 1024,
          timeout: 220000,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
    } catch (error) {
      if (error && typeof error === "object" && "stderr" in error)
        console.error(String(error.stderr).slice(0, 650));
      throw Error("Paired browser verification failed");
    }
    const lines = output.trim().split(/\r?\n/);
    for (const line of lines.slice(0, -1)) console.log(line);
    const books = JSON.parse(lines.at(-1)!) as string[];
    assert(books.length === 2);
    await workbook(Buffer.from(books[0], "base64"), hosts[0].title);
    const betaRow = await workbook(Buffer.from(books[1], "base64"), hosts[1].title);
    checkpoint = "hosted recovery";
    const name = `e6-restore-${runId}`;
    let existing = (await branches(beta.project)).filter((x) => x.name === name);
    if (!existing.length) {
      await neon([
        "branches",
        "create",
        "--project-id",
        beta.project,
        "--parent",
        beta.branch,
        "--name",
        name,
        "--expires-at",
        new Date(Date.now() + 3600000).toISOString(),
        "--no-secrets",
      ]);
      existing = (await branches(beta.project)).filter((x) => x.name === name);
    }
    assert(
      existing.length === 1 &&
        existing[0].parent_id === beta.branch &&
        existing[0].project_id === beta.project &&
        !existing[0].default &&
        existing[0].expires_at,
    );
    const recovery = existing[0].id;
    const restoredKeys = await credentials(dir, beta.project, recovery, false);
    assert(
      restoredKeys.storage !== betaKeys.storage && restoredKeys.database !== betaKeys.database,
    );
    const copy = connect(restoredKeys.database);
    try {
      await branchIs(copy, recovery);
      const expected = await snapshot(b),
        restored = await snapshot(copy);
      assert.deepEqual(restored, expected);
      const observed = await verifyFixture(copy, store(restoredKeys), f);
      assert(observed?.checksum === f.checksum);
      assert.deepEqual(
        (await copy`select id from schema_migrations order by id`).map((x) => x.id),
        [...EXPECTED_MIGRATIONS].sort(),
      );
      const [staff] = await copy`select auth_user_id from staff_profiles where user_id=${f.owner}`;
      const report = await copy.begin("read only", (tx) =>
        readManagementReport(
          tx,
          {
            active: true,
            role: "Admin",
            userId: f.owner,
            authUserId: staff.auth_user_id,
            teamId: f.team,
          },
          { kind: "weekly", q: "" },
          new Date(),
        ),
      );
      assert.deepEqual(report.rows, [betaRow]);
      await alphaPdf();
      assert.deepEqual(await snapshot(a), before);
      assert.deepEqual(await snapshot(b), expected);
      const receipt = {
        runId,
        pairedPreview: true,
        reciprocalDenials: true,
        hostedRecovery: true,
        recovery,
        restoredTables: restored.tables,
        migrations: observed.counts.migrations,
        betaPdfSha256: f.checksum,
        restoredExcelRow: betaRow,
        alphaUnchanged: true,
        paused: { alpha: await counts(a), beta: await counts(b), recovery: await counts(copy) },
      };
      writeFileSync(join(dir, "acceptance.json"), JSON.stringify(receipt, null, 2) + "\n", {
        mode: 0o600,
      });
      console.log(JSON.stringify(receipt));
    } finally {
      await copy.end();
    }
  } finally {
    try {
      await revokeAccess(access);
      if (existsSync(temporaryAccess)) unlinkSync(temporaryAccess);
      if (access.length === 2)
        writeFileSync(
          join(dir, "protection-cleaned.json"),
          JSON.stringify({ alpha: true, beta: true }) + "\n",
          { mode: 0o600 },
        );
    } finally {
      await Promise.allSettled([a.end(), b.end()]);
    }
  }
}
if ((import.meta as ImportMeta & { main?: boolean }).main)
  Promise.resolve()
    .then(() => {
      const runId = process.argv[2];
      createPlan("beta", runId, new Date());
      return withJournalLock(resolve("logs/e6", runId, "journal.json"), () => main(runId));
    })
    .catch((error) => {
      const point =
        error instanceof Error
          ? error.stack?.match(/(?:accept|providers|fixture|workflow)\.ts:\d+/)?.[0]
          : undefined;
      console.error(
        "E6B halted",
        checkpoint + " " + (point ?? ""),
        error instanceof Error ? error.name : "unknown",
      );
      if (error instanceof Error && /^Expected JSON \/api\/[a-z]+ \(\d{3}\)$/.test(error.message))
        console.error(error.message);
      process.exitCode = 1;
    });
