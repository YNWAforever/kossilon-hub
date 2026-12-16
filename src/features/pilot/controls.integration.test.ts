import { createHash, randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import { createAdminRepository } from "@/features/admin/repository";
import { requireActor } from "@/features/auth/neon-auth-server";
import type { AuthenticatedActor } from "@/features/auth/types";
import { createStaffInvitationRepository } from "@/features/identity/invitation-repository";
import { createNotificationOutboxRepository } from "@/features/notifications/outbox";
import { createPortfolioRepository } from "@/features/portfolio/repository";
import { createClientResponseRepository } from "./client-request-repository";
import { createPilotActivationRepository } from "./activation-repository";

const url = process.env.TEST_DATABASE_URL;
const db = url ? createSqlClient(url) : null;
afterAll(async () => {
  await db?.end();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function fixture(
  run: (
    tx: TransactionSql,
    admin: AuthenticatedActor,
    owner: string,
    team: string,
  ) => Promise<void>,
) {
  const discard = new Error("discard rehearsal");
  const workspace = randomUUID();
  const env = {
    VERCEL_ENV: "preview",
    FIRM_ID: "simulated-firm",
    TRUST_WORKSPACE_ID: workspace,
    R2_ACCOUNT_ID: "a".repeat(32),
    R2_BUCKET_NAME: "private-rehearsal",
    NEON_AUTH_URL: "https://issuer.example.invalid/auth",
    KOSSILON_OPERATING_PROFILE: "email-first-pilot",
    KOSSILON_EMAIL_STAGE: "pilot_recipients",
    KOSSILON_SIMULATION_FROM: "pilot@example.invalid",
    VITE_ENABLE_DEMO_AUTH: "false",
    VITE_PROVIDER_MODE: "live",
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const key of [
    "DOCUMENTS_BUCKET",
    "R2_ENDPOINT",
    "KOSSILON_PAUSE_CLIENT_MESSAGING",
    "KOSSILON_PAUSE_STAFF_INVITATIONS",
    "KOSSILON_PAUSE_CLIENT_LINKS",
  ])
    vi.stubEnv(key, undefined);
  const network = vi.fn(() => {
    throw new Error("network unavailable in rehearsal");
  });
  vi.stubGlobal("fetch", network);
  try {
    await db!.begin(async (tx) => {
      const [identity] =
        await tx`select current_database() as db,current_setting('neon.branch_id',true) as branch`;
      const branch = identity.branch || "br-local-f4b";
      if (!identity.branch) await tx`select set_config('neon.branch_id',${branch},true)`;
      const scope = createHash("sha256")
        .update(
          JSON.stringify([
            workspace,
            "preview",
            env.FIRM_ID,
            identity.db,
            branch,
            env.R2_ACCOUNT_ID,
            env.R2_BUCKET_NAME,
            env.NEON_AUTH_URL,
          ]),
        )
        .digest("hex");
      await tx`insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours) values(${workspace},${scope},12,72)`;
      const team = randomUUID(),
        adminId = randomUUID(),
        owner = randomUUID();
      await tx`insert into teams(id,name) values(${team},${"Rehearsal " + team})`;
      for (const [id, role] of [
        [adminId, "Admin"],
        [owner, "Manager"],
      ] as const) {
        await tx`insert into users(id,name,email,role,team_id) values(${id},${"Example " + role},${id + "@example.invalid"},${role},${team})`;
        await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id) values(${id},${"test:" + id},${role},${team})`;
      }
      async function counts() {
        const [row] = await tx`select (select count(*) from company_contacts) contacts,
        (select count(*) from companies where reminder_activation_id is not null) reminders,
        (select count(*) from notification_outbox) queued`;
        return row;
      }
      const before = await counts();
      await run(
        tx,
        {
          authUserId: "test:" + adminId,
          userId: adminId,
          active: true,
          role: "Admin",
          teamId: team,
        },
        owner,
        team,
      );
      expect(await counts()).toEqual(before);
      expect(network).not.toHaveBeenCalled();
      throw discard;
    });
  } catch (error) {
    if (error !== discard) throw error;
  }
}

describe.skipIf(!db)("preview-only pilot controls", () => {
  it("shows an exhausted approval as disabled and refuses another batch", async () => {
    await fixture(async (tx, admin, owner) => {
      const repo = createPilotActivationRepository(tx);
      const grant = await repo.recordEmailApproval(admin, {
        ownerUserId: owner,
        maxStage: "pilot_recipients",
        expiresInHours: 24,
        allowedRecipients: ["a", "b", "c", "d", "e"].map((name) => name + "@example.invalid"),
      });
      for (let i = 0; i < 2; i++)
        expect(await repo.simulate(admin, grant.id)).toMatchObject({ simulated: 5, sent: 0 });
      expect((await repo.status(admin)).activation).toMatchObject({
        stage: "disabled",
        reason: "limit-reached",
      });
      await expect(repo.simulate(admin, grant.id)).rejects.toThrow();
      expect((await repo.status(admin)).history).toHaveLength(2);
    });
  });

  it("pauses response links separately while retaining admin revocation", async () => {
    await fixture(async (tx, admin, owner, team) => {
      const cr = String(8000000 + Math.floor(Math.random() * 999999));
      await tx`insert into companies(company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
        values('Link Example',${cr},${"7" + cr},'2021-01-01','2026-01-01','Example','Example',${owner},${team},'fixture')`;
      const repo = createClientResponseRepository(tx);
      const input = {
        companyCr: cr,
        kind: "details_confirmation" as const,
        expiresInHours: 24 as const,
      };
      const link = await repo.create(admin, input);
      if (!link) throw new Error("Missing link");
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_LINKS", "1");
      const now = new Date().toISOString();
      expect(await repo.getPublic(link.token, now)).toEqual({ state: "unavailable" });
      expect(
        await repo.submit(
          link.token,
          { token: link.token, choice: "confirmed", respondentName: "Sample" },
          now,
        ),
      ).toBe(false);
      expect(await repo.create(admin, input)).toBeNull();
      expect(await repo.revoke(admin, link.id)).toBe(true);
      expect(
        (await createPilotActivationRepository(tx).status(admin)).pauses.client_messaging,
      ).toBe(false);
    });
  });
  it("checks the exact grant at use, caps simulated recipients and never falls back after revocation", async () => {
    await fixture(async (tx, admin, owner) => {
      const repo = createPilotActivationRepository(tx);
      const input = {
        maxStage: "pilot_recipients" as const,
        ownerUserId: owner,
        expiresInHours: 2,
        allowedRecipients: ["alpha@example.invalid", "beta@example.invalid"],
      };
      await expect(repo.recordEmailApproval({ ...admin, role: "Staff" }, input)).rejects.toThrow();
      await expect(
        repo.recordEmailApproval(admin, { ...input, ownerUserId: admin.userId! }),
      ).rejects.toThrow();
      await expect(
        repo.recordEmailApproval(admin, { ...input, allowedRecipients: ["wrong@example.com"] }),
      ).rejects.toThrow();
      const first = await repo.recordEmailApproval(admin, input);
      const next = await repo.recordEmailApproval(admin, input);
      await expect(repo.simulate(admin, first.id)).rejects.toThrow();
      expect(await repo.simulate(admin, next.id)).toMatchObject({
        stage: "pilot_recipients",
        simulated: 2,
        sent: 0,
      });
      vi.stubEnv("KOSSILON_EMAIL_STAGE", "isolated_provider");
      expect(await repo.simulate(admin, next.id)).toMatchObject({
        stage: "isolated_provider",
        simulated: 1,
        sent: 0,
      });
      vi.stubEnv("KOSSILON_EMAIL_STAGE", "simulated");
      expect(await repo.simulate(admin, next.id)).toMatchObject({
        stage: "simulated",
        simulated: 1,
        sent: 0,
      });
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", "1");
      await expect(repo.simulate(admin, next.id)).rejects.toThrow();
      expect(await repo.revokeEmailApproval(admin, next.id)).toBe(true);
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", "0");
      await expect(repo.simulate(admin, next.id)).rejects.toThrow();
      await expect(repo.simulate(admin, first.id)).rejects.toThrow();
      const status = await repo.status(admin);
      expect(status.activation.stage).toBe("disabled");
      expect(status.history).toHaveLength(3);
      expect(JSON.stringify(status.history)).not.toContain("@");
    });
  });

  it("rejects scope drift, sender drift, expired grants and changed owner access", async () => {
    await fixture(async (tx, admin, owner) => {
      const repo = createPilotActivationRepository(tx);
      const input = {
        maxStage: "simulated" as const,
        ownerUserId: owner,
        expiresInHours: 1,
        allowedRecipients: [],
      };
      const grant = await repo.recordEmailApproval(admin, input);
      for (const [key, value] of [
        ["FIRM_ID", "foreign-firm"],
        ["VERCEL_ENV", "production"],
        ["KOSSILON_SIMULATION_FROM", "other@example.invalid"],
        ["KOSSILON_EMAIL_STAGE", "disabled"],
      ]) {
        const saved = process.env[key];
        vi.stubEnv(key, value);
        await expect(repo.simulate(admin, grant.id)).rejects.toThrow();
        vi.stubEnv(key, saved);
      }
      await tx`update pilot_activation_approvals set approved_at=clock_timestamp()-interval '2 hours', expires_at=clock_timestamp()-interval '1 hour' where id=${grant.id}`;
      await expect(repo.simulate(admin, grant.id)).rejects.toThrow();
      const grant2 = await repo.recordEmailApproval(admin, input);
      await tx`update staff_profiles set access_revision=access_revision+1 where user_id=${owner}`;
      await expect(repo.simulate(admin, grant2.id)).rejects.toThrow();
    });
  });

  it("accepts one verified staff identity, records the link, and denies old sessions after offboarding", async () => {
    await fixture(async (tx, admin, _owner, team) => {
      const repo = createStaffInvitationRepository(tx);
      const input = {
        email: "invited@example.invalid",
        displayName: "Example invitee",
        role: "Staff" as const,
        teamId: team,
      };
      const invite = await repo.create(admin, input);
      const verified = { id: randomUUID(), email: input.email, emailVerified: true };
      await expect(repo.create(admin, input)).rejects.toThrow();
      for (const user of [
        { ...verified, emailVerified: false },
        { ...verified, email: "other@example.invalid" },
      ]) {
        expect((await repo.accept(invite.token, user)).ok).toBe(false);
      }
      expect((await repo.list(admin))[0].status).toBe("open");
      const result = await repo.accept(invite.token, verified);
      if (!result.ok) throw new Error("acceptance was blocked");
      expect((await repo.accept(invite.token, verified)).ok).toBe(false);
      const list = await repo.list(admin);
      expect(list[0].status).toBe("accepted");
      const [audit] =
        await tx`select metadata from staff_access_events where event_type='linked' and target_user_id=${result.userId}`;
      expect(audit.metadata.invitationId).toBe(invite.id);
      const [stored] = await tx`select * from staff_identity_invitations where id=${invite.id}`;
      expect(JSON.stringify([stored, list, audit])).not.toContain(invite.token);
      const staff = createAdminRepository({ sql: tx });
      const access = { userId: result.userId, role: "Staff" as const, teamId: team };
      const admit = (createdAt: string) =>
        requireActor(new Request("https://app.example.invalid"), {
          sql: tx,
          auth: {
            getSession: async () => ({ user: verified, session: { createdAt } }),
            signOut: async () => new Response(),
          },
        });
      const old = "2020-01-01T00:00:00Z";
      await expect(admit(old)).resolves.toMatchObject({ role: "Staff" });
      await staff.updateStaff(admin, { ...access, active: false, expectedVersion: 1 });
      await expect(admit(old)).rejects.toThrow();
      await staff.updateStaff(admin, { ...access, active: true, expectedVersion: 2 });
      await expect(admit(old)).rejects.toThrow();
      await expect(admit("2099-01-01T00:00:00Z")).resolves.toMatchObject({ role: "Staff" });
    });
  });

  it("blocks expired, revoked, client-linked and stale invitations and permits expiry replacement", async () => {
    await fixture(async (tx, admin, _owner, team) => {
      const repo = createStaffInvitationRepository(tx);
      const input = {
        email: "second@example.invalid",
        displayName: "Example invitee",
        role: "Staff" as const,
        teamId: team,
      };
      const verified = { id: randomUUID(), email: input.email, emailVerified: true };
      const first = await repo.create(admin, input);
      vi.stubEnv("KOSSILON_PAUSE_STAFF_INVITATIONS", "true");
      await expect(repo.accept(first.token, verified)).rejects.toThrow();
      expect(await repo.revoke(admin, first.id)).toBe(true);
      vi.stubEnv("KOSSILON_PAUSE_STAFF_INVITATIONS", "false");
      expect((await repo.accept(first.token, verified)).ok).toBe(false);
      const second = await repo.create(admin, input);
      await tx`update staff_identity_invitations set created_at=clock_timestamp()-interval '2 hours',expires_at=clock_timestamp()-interval '1 hour' where id=${second.id}`;
      expect((await repo.list(admin)).find((x) => x.id === second.id)?.status).toBe("expired");
      expect((await repo.accept(second.token, verified)).ok).toBe(false);
      const third = await repo.create(admin, input);
      const [company] = await tx`select id from companies limit 1`;
      if (company) {
        const client = { ...verified, id: randomUUID() };
        await tx`insert into client_company_memberships(company_id,auth_user_id) values(${company.id},${client.id})`;
        expect((await repo.accept(third.token, client)).ok).toBe(false);
      }
      await tx`update teams set active=false where id=${team}`;
      expect((await repo.accept(third.token, verified)).ok).toBe(false);
      await tx`update teams set active=true where id=${team}`;
      await tx`update staff_profiles set access_revision=access_revision+1 where user_id=${admin.userId}`;
      expect((await repo.accept(third.token, verified)).ok).toBe(false);
    });
  });

  it("preserves pending manual rows and refuses company activation in the pilot", async () => {
    await fixture(async (tx, admin, owner, team) => {
      const id = randomUUID();
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
      values(${id},'Example Company',${id},${id},'2021-01-01','2026-01-01','Example','Example',${owner},${team})`;
      const repo = createNotificationOutboxRepository({ sql: tx });
      vi.stubEnv("KOSSILON_OPERATING_PROFILE", "standard");
      vi.stubEnv("KOSSILON_EMAIL_STAGE", undefined);
      const row = await repo.enqueue({
        companyId: id,
        channel: "email",
        notificationType: "follow_up",
        recipient: "fixture@example.invalid",
      });
      vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
      expect(await repo.claimDue(new Date().toISOString(), 10)).toHaveLength(0);
      const [saved] =
        await tx`select status,attempt_count from notification_outbox where id=${row.id}`;
      expect(saved).toMatchObject({ status: "pending", attempt_count: 0 });
      vi.stubEnv("KOSSILON_OPERATING_PROFILE", "standard");
      vi.stubEnv("KOSSILON_PAUSE_AUTOMATIC_REMINDERS", "on");
      await tx`update notification_outbox set notification_type='annual_return_reminder_future' where id=${row.id}`;
      const claims = await repo.claimDue(new Date(Date.now() + 60000).toISOString(), 10);
      expect(claims.some((item) => item.id === row.id)).toBe(false);
      await tx`update notification_outbox set status='processing',attempt_count=1 where id=${row.id}`;
      expect(await repo.markDispatchStarted(row.id, { attemptCount: 1 })).toBe(false);
      await tx`update notification_outbox set notification_type='follow_up' where id=${row.id}`;
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", "true");
      expect(await repo.markDispatchStarted(row.id, { attemptCount: 1 })).toBe(false);
      vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
      const portfolio = createPortfolioRepository(tx);
      const context = {
        businessDate: "2026-12-16",
        channels: { email: true, whatsapp: false },
        portalOrigin: "https://portal.example.invalid",
      };
      const preview = await portfolio.previewActivation(admin, id, context);
      expect(preview.blocked).toContain("暫停");
      await expect(portfolio.activate(admin, id, preview.token, context)).rejects.toThrow();
      await tx`delete from notification_outbox where id=${row.id}`;
    });
  });
});
