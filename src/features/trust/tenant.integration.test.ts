import { createHash, createHmac, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import { createNotificationOutboxRepository } from "@/features/notifications/outbox";
import type { AuthenticatedActor } from "@/features/auth/types";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url) : null;
afterEach(() => {
  vi.unstubAllEnvs();
});
afterAll(async () => {
  await sql?.end();
});
const runtime = {
  recoveryConfigured: true,
  id: randomUUID(),
  firm: "firm-89",
  environment: "preview",
  account: "a".repeat(32),
  bucket: "private-firm-89",
  issuer: "https://example.invalid/auth",
} as const;
const branch = "br-trust-89";
function digest(data: string) {
  return createHash("sha256").update(data).digest("hex");
}
async function fixture(
  run: (tx: postgres.TransactionSql, scope: string, branchName: string) => Promise<void>,
) {
  const discard = new Error("rollback trust test");
  try {
    await sql!.begin(async (tx) => {
      const [row] =
        await tx`select current_database() as name,to_regclass('public.trust_workspace') is not null as installed`;
      expect(row.installed).toBe(true);
      const [origin] = await tx`select current_setting('neon.branch_id',true) as branch`;
      // Real Neon branches expose a read-only identity. Only local PostgreSQL
      // needs a transaction-local stand-in for that setting.
      const branchName = origin.branch || branch;
      if (!origin.branch) await tx`select set_config('neon.branch_id',${branchName},true)`;
      const scope = digest(
        JSON.stringify([
          runtime.id,
          runtime.environment,
          runtime.firm,
          row.name,
          branchName,
          runtime.account,
          runtime.bucket,
          runtime.issuer,
        ]),
      );
      await tx`insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours) values(${runtime.id},${scope},12,72)`;
      await run(tx, scope, branchName);
      throw discard;
    });
  } catch (error) {
    if (error !== discard) throw error;
  }
}
describe.skipIf(!sql)("isolated workspace controls", () => {
  it("refuses missing, foreign and replayed evidence and keeps both restore results bound to one capture", async () => {
    await fixture(async (tx, scope, branchName) => {
      const { storeRecovery, readRecovery } = await import("./recovery-repository");
      const now = Date.now();
      const time = (seconds: number) => new Date(now + seconds * 1000).toISOString();
      const capture = {
        version: 1,
        scope,
        id: randomUUID(),
        observedAt: time(-60),
        submittedAt: time(0),
        kind: "capture",
        archiveSha256: "b".repeat(64),
        archiveBytes: 1200,
        databaseSha256: "c".repeat(64),
        storageSha256: "d".repeat(64),
        objects: 4,
      } as const;
      const restore = {
        version: 1,
        scope,
        id: randomUUID(),
        observedAt: time(-50),
        submittedAt: time(0),
        kind: "restore",
        captureId: capture.id,
        isolated: true,
        archiveSha256: capture.archiveSha256,
        databaseSha256: capture.databaseSha256,
        storageSha256: capture.storageSha256,
        objects: 4,
      } as const;
      const wrongEndpoint = "https://br-other.storage.c-5.ap-southeast-1.aws.neon.tech";
      const [database] = await tx`select current_database() as name`;
      const wrongScope = digest(
        JSON.stringify([
          runtime.id,
          runtime.environment,
          runtime.firm,
          database.name,
          branchName,
          wrongEndpoint,
          runtime.bucket,
          runtime.issuer,
        ]),
      );
      const { boundWorkspace } = await import("./workspace");
      await tx`update trust_workspace set scope_sha256=${wrongScope}`;
      expect(await boundWorkspace(tx, { ...runtime, account: wrongEndpoint }, false)).toBeNull();
      await tx`update trust_workspace set scope_sha256=${scope}`;
      expect(await readRecovery(tx, runtime)).toEqual({
        capture: null,
        restore: null,
        storage: null,
      });
      expect(await storeRecovery(tx, runtime, restore)).toBe(false);
      expect(await storeRecovery(tx, runtime, { ...capture, scope: "b".repeat(64) })).toBe(false);
      const { createRecoveryHttpHandler } = await import("./recovery-http");
      const key = randomUUID();
      const body = JSON.stringify(capture);
      const response = await createRecoveryHttpHandler({
        secret: key,
        now: () => new Date(now),
        store: (receipt) => storeRecovery(tx, runtime, receipt),
      })(
        new Request("https://example.invalid/api/trust/recovery", {
          method: "POST",
          body,
          headers: {
            "content-type": "application/json",
            "x-kossilon-signature": createHmac("sha256", key).update(body).digest("hex"),
          },
        }),
      );
      expect(response.status).toBe(201);
      expect(await storeRecovery(tx, runtime, capture)).toBe(false);
      expect(
        await storeRecovery(tx, runtime, { ...capture, id: randomUUID(), observedAt: time(-70) }),
      ).toBe(false);
      expect(await readRecovery(tx, runtime)).toMatchObject({
        capture: { passed: true, maxAgeHours: 12 },
        restore: null,
        storage: null,
      });
      expect(await storeRecovery(tx, runtime, restore)).toBe(true);
      expect(await readRecovery(tx, runtime)).toMatchObject({
        restore: { passed: true, maxAgeHours: 72 },
        storage: { passed: true },
      });
      const { createMaintenanceRunRepository } = await import("@/features/operations/repository");
      const { buildOperationsHealth } = await import("@/features/operations/server-fns");
      for (const [name, value] of Object.entries({
        FIRM_ID: runtime.firm,
        NEON_AUTH_URL: runtime.issuer,
        R2_ACCOUNT_ID: runtime.account,
        R2_BUCKET_NAME: runtime.bucket,
        VERCEL_ENV: runtime.environment,
        TRUST_WORKSPACE_ID: runtime.id,
        TRUST_RECOVERY_SECRET: key,
        R2_ENDPOINT: "",
      }))
        vi.stubEnv(name, value);
      const repository = createMaintenanceRunRepository(undefined, { sql: tx });
      const view = await buildOperationsHealth({ now: time(0) }, { repository });
      expect(view.trust.controls.find((x) => x.id === "storage")).toMatchObject({
        level: "healthy",
        observedAt: time(-50),
      });
      for (const value of [scope, key, capture.archiveSha256])
        expect(JSON.stringify(view.trust)).not.toContain(value);
      expect(
        await storeRecovery(tx, runtime, {
          ...restore,
          id: randomUUID(),
          observedAt: time(-40),
          objects: 3,
        }),
      ).toBe(true);
      expect(await readRecovery(tx, runtime)).toMatchObject({
        restore: { passed: true },
        storage: { passed: false },
      });
      expect(
        await storeRecovery(tx, runtime, {
          ...restore,
          id: randomUUID(),
          observedAt: time(-30),
          archiveSha256: "e".repeat(64),
        }),
      ).toBe(true);
      expect(await readRecovery(tx, runtime)).toMatchObject({
        restore: { passed: false },
        storage: { passed: false },
      });
      expect(
        await storeRecovery(tx, runtime, {
          version: 1,
          scope,
          id: randomUUID(),
          observedAt: time(-10),
          submittedAt: time(0),
          kind: "capture-failed",
        }),
      ).toBe(true);
      expect((await readRecovery(tx, runtime))?.capture?.passed).toBe(false);
      for (const other of [
        { ...runtime, firm: "firm-other" },
        { ...runtime, environment: "production" as const },
        { ...runtime, bucket: "other-bucket" },
      ]) {
        expect(await readRecovery(tx, other)).toBeNull();
        expect(
          await storeRecovery(tx, other, { ...capture, id: randomUUID(), observedAt: time(-1) }),
        ).toBe(false);
      }
      if (branchName === branch) {
        await tx`select set_config('neon.branch_id','br-other',true)`;
        expect(await readRecovery(tx, runtime)).toBeNull();
        await tx`select set_config('neon.branch_id',${branch},true)`;
      }
      await tx`delete from schema_migrations where id='0089_tenant_trust.sql'`;
      expect(await readRecovery(tx, runtime)).toBeNull();
    });
  });
  it("rechecks Admin identity, binds exports to a reviewed inventory, audits holds and blocks outbox redaction and offboarding", async () => {
    await fixture(async (tx, scope) => {
      const { tenantPreview, tenantAction } = await import("./tenant-repository");
      const team = randomUUID(),
        user = randomUUID(),
        company = randomUUID();
      const admin: AuthenticatedActor = {
        userId: user,
        teamId: team,
        authUserId: `test:${user}`,
        active: true,
        role: "Admin",
      };
      await tx`insert into teams(id,name) values(${team},${team})`;
      await tx`insert into users(id,name,email,role,team_id,active) values(${user},'Test Admin',${user + "@example.invalid"},'Admin',${team},true)`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values(${user},${admin.authUserId},'Admin',${team},true)`;
      const cr = company.slice(0, 12);
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
        values(${company},'Paper Lantern Test Ltd',${cr},${cr},'2023-01-01','2026-01-01','Test office','Test secretary',${user},${team},'fixture')`;
      const outbox = createNotificationOutboxRepository({ sql: tx });
      const message = await outbox.enqueue({
        companyId: company,
        channel: "email",
        notificationType: "internal-test",
        idempotencyKey: randomUUID(),
        recipient: "never@example.invalid",
        payload: { detail: "restricted-test-marker" },
      });
      await tx`update notification_outbox set status='cancelled',retention_until=now()-interval '1 day' where id=${message.id}`;
      const view = await tenantPreview(tx, runtime, admin);
      await tx`update trust_workspace set retain_until=now()+interval '2 days'`;
      const retained = await tenantPreview(tx, runtime, admin);
      expect(retained.blockers).toContain("retention");
      await outbox.redactExpired(new Date().toISOString());
      expect(
        (await tx`select redacted_at from notification_outbox where id=${message.id}`)[0]
          .redacted_at,
      ).toBeNull();
      await tx`update trust_workspace set retain_until=null`;
      const action = { action: "export", confirm: "export", revision: view.revision } as const;
      await tx`update companies set company_name='Inventory changed' where id=${company}`;
      await expect(tenantAction(tx, runtime, admin, action)).rejects.toThrow();
      await tx`update companies set company_name='Paper Lantern Test Ltd' where id=${company}`;
      for (const bad of [
        { ...admin, role: "Staff" as const },
        { ...admin, role: "Manager" as const },
        { ...admin, active: false },
        { ...admin, authUserId: "wrong" },
      ]) {
        await expect(tenantAction(tx, runtime, bad, action)).rejects.toThrow();
      }
      await expect(tenantPreview(tx, { ...runtime, firm: "other" }, admin)).rejects.toThrow();
      await expect(
        tenantAction(tx, { ...runtime, bucket: "other" }, admin, action),
      ).rejects.toThrow();
      await expect(
        tenantAction(tx, runtime, admin, {
          action: "offboard",
          confirm: "offboard",
          revision: view.revision,
        }),
      ).rejects.toThrow();
      const exported = await tenantAction(tx, runtime, admin, action);
      expect(exported.action).toBe("export");
      if (exported.action !== "export") throw new Error("Missing export");
      expect(exported.sha256).toBe(digest(exported.content));
      const data = JSON.parse(exported.content);
      expect(data.records.companies).toContainEqual(
        expect.objectContaining({ id: company, company_name: "Paper Lantern Test Ltd" }),
      );
      expect(data.exclusions).toEqual(
        expect.arrayContaining(["private-bytes", "auth", "backup-archives"]),
      );
      for (const hidden of [
        scope,
        "never@example.invalid",
        "restricted-test-marker",
        admin.authUserId,
        "storage_url",
        "object_key",
        "scan_provider_reference",
      ])
        expect(exported.content).not.toContain(hidden);
      await expect(tenantAction(tx, runtime, admin, action)).rejects.toThrow();
      const reviewed = await tenantPreview(tx, runtime, admin);
      expect(reviewed.blockers).toContain("recovery");
      await tenantAction(tx, runtime, admin, {
        action: "retention-review",
        confirm: "retention-review",
        revision: reviewed.revision,
      });
      const beforeHold = await tenantPreview(tx, runtime, admin);
      expect(beforeHold.blockers).toContain("retention");
      await tenantAction(tx, runtime, admin, {
        action: "hold",
        confirm: "hold",
        revision: beforeHold.revision,
      });
      const held = await tenantPreview(tx, runtime, admin);
      expect(held.blockers).toContain("hold");
      expect(held.held).toBe(true);
      await expect(
        tenantAction(tx, runtime, admin, {
          action: "offboard",
          confirm: "offboard",
          revision: held.revision,
        }),
      ).rejects.toThrow();
      await outbox.redactExpired(new Date().toISOString());
      const [result] =
        await tx`select redacted_at,recipient,status from notification_outbox where id=${message.id}`;
      expect(result).toMatchObject({
        redacted_at: null,
        recipient: "never@example.invalid",
        status: "cancelled",
      });
      const events = await tx`select action,actor_id from trust_tenant_events order by seq`;
      expect(events.map((x) => x.action)).toEqual(["export", "retention-review", "hold"]);
      expect(events.every((x) => x.actor_id === user)).toBe(true);
      await tx`insert into trust_review_resolutions(request_seq,decision_sha256)
        select seq,${digest("owner review decision")} from trust_tenant_events where action='retention-review'`;
      const resolved = await tenantPreview(tx, runtime, admin);
      expect(resolved.retentionRequested).toBe(false);
      expect(resolved.held).toBe(true);
      expect(resolved.blockers).toContain("hold");
      await tx`update staff_profiles set active=false where user_id=${user}`;
      await expect(
        tenantAction(tx, runtime, admin, { ...action, revision: resolved.revision }),
      ).rejects.toThrow();
      const [safety] =
        await tx`select reminder_activation_id,(select count(*)::int from company_contacts where company_id=${company}) as contacts from companies where id=${company}`;
      expect(safety).toMatchObject({ reminder_activation_id: null, contacts: 0 });
    });
  });
  it("rejects even an enrolled Neon storage endpoint that belongs to another branch", async () => {
    await fixture(async (tx, _scope, branchName) => {
      const { boundWorkspace } = await import("./workspace");
      const [row] = await tx`select current_database() as name`;
      for (const selected of ["br-other", branchName]) {
        const account = `https://${selected}.storage.c-5.ap-southeast-1.aws.neon.tech`;
        const scope = digest(
          JSON.stringify([
            runtime.id,
            runtime.environment,
            runtime.firm,
            row.name,
            branchName,
            account,
            runtime.bucket,
            runtime.issuer,
          ]),
        );
        await tx`update trust_workspace set scope_sha256=${scope}`;
        const bound = await boundWorkspace(tx, { ...runtime, account }, false);
        expect(bound?.scope ?? null).toBe(selected === branchName ? scope : null);
      }
    });
  });
  it("accepts only a review request on a clear inventory and refuses a second request", async () => {
    await fixture(async (tx, scope) => {
      const { tenantPreview, tenantAction } = await import("./tenant-repository");
      const { storeRecovery } = await import("./recovery-repository");
      const team = randomUUID(),
        user = randomUUID();
      const admin: AuthenticatedActor = {
        userId: user,
        teamId: team,
        authUserId: `test:${user}`,
        active: true,
        role: "Admin",
      };
      await tx`insert into teams(id,name) values(${team},${team})`;
      await tx`insert into users(id,name,email,role,team_id,active) values(${user},'Admin',${user + "@example.invalid"},'Admin',${team},true)`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values(${user},${admin.authUserId},'Admin',${team},true)`;
      const submittedAt = new Date().toISOString();
      const facts = {
        version: 1,
        scope,
        submittedAt,
        observedAt: submittedAt,
        archiveSha256: "a".repeat(64),
        databaseSha256: "b".repeat(64),
        storageSha256: "c".repeat(64),
        objects: 0,
      } as const;
      const captureId = randomUUID();
      expect(
        await storeRecovery(tx, runtime, {
          ...facts,
          kind: "capture",
          archiveBytes: 240,
          id: captureId,
        }),
      ).toBe(true);
      expect(
        await storeRecovery(tx, runtime, {
          ...facts,
          kind: "restore",
          id: randomUUID(),
          captureId,
          isolated: true,
        }),
      ).toBe(true);
      const initial = await tenantPreview(tx, runtime, admin);
      await tenantAction(tx, runtime, admin, {
        action: "export",
        confirm: "export",
        revision: initial.revision,
      });
      const before = await tenantPreview(tx, runtime, admin);
      const disabled = await tenantPreview(tx, { ...runtime, recoveryConfigured: false }, admin);
      expect(disabled.blockers).toContain("recovery");
      const command = {
        action: "offboard",
        confirm: "offboard",
        revision: before.revision,
      } as const;
      // The seeded CI database contains legacy documents with no matching
      // verified version. Never silently clear those to make a review pass.
      if (before.unverified > 0) {
        expect(before.blockers).toContain("inventory");
        await expect(tenantAction(tx, runtime, admin, command)).rejects.toThrow();
      } else {
        expect(before.blockers).toEqual([]);
        expect(await tenantAction(tx, runtime, admin, command)).toEqual({ action: "offboard" });
        const after = await tenantPreview(tx, runtime, admin);
        expect(after.blockers).toContain("requested");
        await expect(
          tenantAction(tx, runtime, admin, { ...command, revision: after.revision }),
        ).rejects.toThrow();
      }
      const [row] = await tx`select active from staff_profiles where user_id=${user}`;
      expect(row.active).toBe(true);
    });
  });
});
