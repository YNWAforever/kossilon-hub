import { createHash, randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  LIVE_EMAIL_MAX_PER_24_HOURS,
  createPilotLiveEmailRepository,
} from "./live-email-repository";

const url = process.env.TEST_DATABASE_URL;
const database = url ? createSqlClient(url) : null;
afterAll(async () => {
  await database?.end();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const providerKey = "re_g2_integration_fixture_key_1234567890";
const recipients = [
  "internal.one@example.test",
  "internal.two@example.test",
  "internal.three@example.test",
];

type Fixture = { tx: TransactionSql; admin: AuthenticatedActor; ownerId: string; teamId: string };
async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const discard = new Error("discard G2 live email fixture");
  await expect(
    database!.begin(async (tx) => {
      const [server] =
        await tx`select current_database() as db, current_setting('neon.branch_id', true) as branch`;
      const branch = server.branch || "br-g2-local";
      if (!server.branch) await tx`select set_config('neon.branch_id', ${branch}, true)`;
      const workspaceId = randomUUID();
      const teamId = randomUUID();
      const adminId = randomUUID();
      const ownerId = randomUUID();
      const firm = "g2-readiness";
      const account = "b".repeat(32);
      const bucket = "g2-private-rehearsal";
      const issuer = "https://issuer.example.invalid/auth";
      const scope = createHash("sha256")
        .update(
          JSON.stringify([
            workspaceId,
            "preview",
            firm,
            server.db,
            branch,
            account,
            bucket,
            issuer,
          ]),
        )
        .digest("hex");
      await tx`insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours) values(${workspaceId},${scope},12,72)`;
      await tx`insert into teams(id,name) values(${teamId},${"G2 Readiness Team " + teamId})`;
      for (const [id, role] of [
        [adminId, "Admin"],
        [ownerId, "Manager"],
      ] as const) {
        await tx`insert into users(id,name,email,role,team_id,active)
        values(${id},${"G2 " + role},${id + "@example.invalid"},${role},${teamId},true)`;
        await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active)
        values(${id},${"g2:" + id},${role},${teamId},true)`;
      }
      const env: Record<string, string | undefined> = {
        VERCEL_ENV: "preview",
        FIRM_ID: firm,
        TRUST_WORKSPACE_ID: workspaceId,
        R2_ACCOUNT_ID: account,
        R2_BUCKET_NAME: bucket,
        NEON_AUTH_URL: issuer,
        VITE_ENABLE_DEMO_AUTH: "false",
        VITE_PROVIDER_MODE: "live",
        KOSSILON_OPERATING_PROFILE: "email-first-pilot",
        KOSSILON_LIVE_EMAIL_STAGE: "internal",
        KOSSILON_LIVE_EMAIL_API_KEY: providerKey,
        KOSSILON_LIVE_EMAIL_FROM: "noreply@example.test",
        KOSSILON_LIVE_EMAIL_RECIPIENTS: recipients.join(","),
        KOSSILON_LIVE_EMAIL_REPLY_TO: recipients[0],
        DOCUMENTS_BUCKET: undefined,
        R2_ENDPOINT: undefined,
        KOSSILON_PAUSE_CLIENT_MESSAGING: undefined,
        KOSSILON_PAUSE_STAFF_INVITATIONS: undefined,
        KOSSILON_PAUSE_AUTOMATIC_REMINDERS: undefined,
        KOSSILON_PAUSE_CLIENT_LINKS: undefined,
        KOSSILON_PAUSE_DOCUMENT_INTAKE: undefined,
        KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE: undefined,
      };
      for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
      await run({
        tx,
        teamId,
        ownerId,
        admin: {
          authUserId: "g2:" + adminId,
          userId: adminId,
          role: "Admin",
          teamId,
          active: true,
        },
      });
      throw discard;
    }),
  ).rejects.toBe(discard);
}

function providerFetch(statusById: Map<string, string>) {
  let posts = 0;
  const fetcher = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const target = String(input);
    if (target === "https://api.resend.com/emails" && init?.method === "POST") {
      posts += 1;
      const headers = new Headers(init.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${providerKey}`);
      const body = JSON.parse(String(init.body)) as {
        to: string[];
        reply_to: string;
        from: string;
      };
      expect(body.to).toHaveLength(1);
      expect(recipients).toContain(body.to[0]);
      expect(body.reply_to).toBe(recipients[0]);
      expect(body.from).toBe("noreply@example.test");
      const id = `resend_internal_${posts}`;
      statusById.set(id, "sent");
      return Response.json({ id });
    }
    if (target.startsWith("https://api.resend.com/emails/") && init?.method === "GET") {
      const id = decodeURIComponent(target.slice("https://api.resend.com/emails/".length));
      const last_event = statusById.get(id);
      expect(last_event).toBeTruthy();
      return Response.json({ id, last_event });
    }
    throw new Error("Unexpected provider request");
  });
  return { fetcher: fetcher as unknown as typeof fetch, calls: () => fetcher.mock.calls.length };
}

describe.skipIf(!database)("G2 approved internal live-email repository", () => {
  it("approves one exact internal recipient, sends once, reconciles delivery and preserves client queues", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const providerStatus = new Map<string, string>();
      const provider = providerFetch(providerStatus);
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: provider.fetcher });
      const initial = await repo.status(admin);
      expect(initial.readiness).toMatchObject({
        configured: true,
        provider: "resend",
        fromAddress: "noreply@example.test",
        replyTo: recipients[0],
        recipients,
      });
      expect(initial.readiness.fingerprint).toMatch(/^[a-f0-9]{64}$/);
      expect(JSON.stringify(initial)).not.toContain(providerKey);
      expect(initial.owners).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: ownerId, name: "G2 Manager" })]),
      );
      expect(initial.owners.some((owner) => owner.id === admin.userId)).toBe(false);
      expect(initial.quota).toEqual({
        used: 0,
        limit: LIVE_EMAIL_MAX_PER_24_HOURS,
        remaining: LIVE_EMAIL_MAX_PER_24_HOURS,
      });
      expect(initial.preflight).toEqual({
        readyForApproval: true,
        blockers: [],
        unresolvedSends: 0,
      });

      for (const invalid of [
        { ownerUserId: ownerId, recipient: "stranger@example.test", expiresInHours: 1 },
        { ownerUserId: ownerId, recipient: "client@example.invalid", expiresInHours: 1 },
        { ownerUserId: admin.userId!, recipient: recipients[1], expiresInHours: 1 },
        { ownerUserId: ownerId, recipient: recipients[1], expiresInHours: 25 },
      ]) {
        await expect(repo.approve(admin, invalid)).rejects.toThrow();
      }
      const approved = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[1],
        expiresInHours: 1,
      });
      const pending = await repo.status(admin);
      expect(pending.approval).toMatchObject({
        id: approved.id,
        recipient: recipients[1],
        state: "open",
        eligible: true,
        suppressed: false,
        canSend: true,
        owner: "G2 Manager",
        approver: "G2 Admin",
      });

      const first = await repo.send(admin, approved.id);
      expect(first).toMatchObject({ outcome: "accepted", status: "accepted", duplicate: false });
      expect(provider.calls()).toBe(1);
      const second = await repo.send(admin, approved.id);
      expect(second).toMatchObject({ outcome: "duplicate", status: "accepted", duplicate: true });
      expect(provider.calls()).toBe(1);

      const accepted = await repo.status(admin);
      expect(accepted.approval).toMatchObject({
        state: "consumed",
        consumedAt: expect.any(String),
        canSend: false,
      });
      expect(accepted.messages).toEqual([
        expect.objectContaining({
          approvalId: approved.id,
          recipient: recipients[1],
          status: "accepted",
          hasProviderMessageId: true,
          canReconcile: true,
          acceptedAt: expect.any(String),
        }),
      ]);
      expect(accepted.quota).toMatchObject({ used: 1, remaining: LIVE_EMAIL_MAX_PER_24_HOURS - 1 });

      const mismatch = createPilotLiveEmailRepository({
        sql: tx,
        fetchImpl: vi.fn(async () => Response.json({ id: "another-id", last_event: "bounced" })),
      });
      expect(await mismatch.reconcile(admin, accepted.messages[0].id)).toMatchObject({
        outcome: "unavailable",
        errorCode: "provider_id_mismatch",
        changed: false,
      });
      const unchanged = await repo.status(admin);
      expect(unchanged.messages[0].status).toBe("accepted");
      expect(unchanged.suppressions).toEqual([]);

      providerStatus.set("resend_internal_1", "delivered");
      expect(await repo.reconcile(admin, accepted.messages[0].id)).toMatchObject({
        outcome: "delivered",
        status: "delivered",
        changed: true,
      });
      const delivered = await repo.status(admin);
      expect(delivered.messages[0]).toMatchObject({
        status: "delivered",
        deliveredAt: expect.any(String),
      });
      expect(await repo.reconcile(admin, delivered.messages[0].id)).toMatchObject({
        outcome: "delivered",
        changed: false,
      });
      providerStatus.set("resend_internal_1", "sent");
      expect(await repo.reconcile(admin, delivered.messages[0].id)).toMatchObject({
        outcome: "delivered",
        status: "delivered",
        changed: false,
      });
      const events =
        await tx`select event_type,provider_event_id from pilot_live_email_events where message_id=${delivered.messages[0].id} order by event_type`;
      expect(events.map((row) => row.event_type)).toEqual(["accepted", "delivered"]);

      const [safety] = await tx`select
        (select count(*)::int from company_contacts) as contacts,
        (select count(*)::int from notification_outbox) as outbox,
        (select count(*)::int from companies where reminder_activation_id is not null) as reminders`;
      expect(safety).toEqual({ contacts: 0, outbox: 0, reminders: 0 });
    });
  });

  it("suppresses bounced and complained internal recipients and refuses new approvals for them", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const providerStatus = new Map<string, string>();
      const provider = providerFetch(providerStatus);
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: provider.fetcher });

      const bouncedApproval = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[1],
        expiresInHours: 1,
      });
      expect(await repo.send(admin, bouncedApproval.id)).toMatchObject({ outcome: "accepted" });
      providerStatus.set("resend_internal_1", "bounced");
      expect(await repo.reconcile(admin, (await repo.status(admin)).messages[0].id)).toMatchObject({
        outcome: "bounced",
        status: "bounced",
        changed: true,
      });
      let state = await repo.status(admin);
      expect(state.suppressions).toEqual([
        expect.objectContaining({ email: recipients[1], reason: "bounce" }),
      ]);
      expect(state.approval).toMatchObject({
        recipient: recipients[1],
        suppressed: true,
        canSend: false,
      });
      await expect(
        repo.approve(admin, { ownerUserId: ownerId, recipient: recipients[1], expiresInHours: 1 }),
      ).rejects.toThrow(/suppressed/i);

      const complainApproval = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[2],
        expiresInHours: 1,
      });
      expect(await repo.send(admin, complainApproval.id)).toMatchObject({ outcome: "accepted" });
      providerStatus.set("resend_internal_2", "complained");
      const message = (await repo.status(admin)).messages.find(
        (item) => item.approvalId === complainApproval.id,
      )!;
      expect(await repo.reconcile(admin, message.id)).toMatchObject({
        outcome: "complained",
        changed: true,
      });
      state = await repo.status(admin);
      expect(state.suppressions.map((row) => row.reason).sort()).toEqual(["bounce", "complaint"]);
      await expect(
        repo.approve(admin, { ownerUserId: ownerId, recipient: recipients[2], expiresInHours: 1 }),
      ).rejects.toThrow(/suppressed/i);
    });
  });

  it("persists uncertain outcomes without retry and blocks further approvals or sends", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const timeoutFetch = vi.fn(async () => {
        throw Object.assign(new Error("timeout"), { name: "TimeoutError" });
      }) as unknown as typeof fetch;
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: timeoutFetch });
      const uncertainApproval = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[1],
        expiresInHours: 1,
      });
      expect(await repo.send(admin, uncertainApproval.id)).toMatchObject({
        outcome: "uncertain",
        status: "uncertain",
        errorCode: "timeout",
        duplicate: false,
      });
      expect(timeoutFetch).toHaveBeenCalledTimes(1);
      expect(await repo.send(admin, uncertainApproval.id)).toMatchObject({
        outcome: "duplicate",
        status: "uncertain",
        duplicate: true,
      });
      expect(timeoutFetch).toHaveBeenCalledTimes(1);
      await expect(
        repo.reconcile(admin, (await repo.status(admin)).messages[0].id),
      ).rejects.toThrow();

      const blocked = await repo.status(admin);
      expect(blocked.preflight).toMatchObject({
        readyForApproval: false,
        blockers: ["unresolved-sends"],
        unresolvedSends: 1,
      });
      await expect(
        repo.approve(admin, {
          ownerUserId: ownerId,
          recipient: recipients[2],
          expiresInHours: 1,
        }),
      ).rejects.toThrow(/unresolved/i);
      expect(timeoutFetch).toHaveBeenCalledTimes(1);

      const [openApproval] = await tx<{ id: string }[]>`
        insert into pilot_live_email_approvals(
          workspace_id,scope_sha256,provider,environment,from_address,provider_fingerprint,recipient,
          approved_by,owner_user_id,approver_revision,owner_revision,expires_at
        )
        select workspace_id,scope_sha256,provider,environment,from_address,provider_fingerprint,recipient,
          approved_by,owner_user_id,approver_revision,owner_revision,clock_timestamp()+interval '1 hour'
        from pilot_live_email_approvals where id=${uncertainApproval.id} returning id`;
      await expect(repo.send(admin, openApproval.id)).rejects.toThrow(/unresolved/i);
      expect(timeoutFetch).toHaveBeenCalledTimes(1);
      expect((await repo.status(admin)).approval).toMatchObject({
        id: openApproval.id,
        state: "open",
        canSend: true,
      });
    });
  });

  it("respects emergency pause and revocation without a provider call", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const fetcher = vi.fn(async () =>
        Response.json({ id: "must-not-be-called" }),
      ) as unknown as typeof fetch;
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: fetcher });
      const pausedApproval = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[2],
        expiresInHours: 1,
      });
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", "1");
      expect((await repo.status(admin)).readiness).toMatchObject({
        configured: false,
        reason: "profile-locked",
        blockers: ["messaging-paused"],
      });
      expect((await repo.status(admin)).preflight).toMatchObject({
        readyForApproval: false,
        unresolvedSends: 0,
      });
      await expect(repo.send(admin, pausedApproval.id)).rejects.toThrow(/not active/i);
      vi.stubEnv("KOSSILON_PAUSE_CLIENT_MESSAGING", undefined);
      expect((await repo.status(admin)).approval).toMatchObject({
        id: pausedApproval.id,
        state: "open",
        canSend: true,
      });
      expect((await repo.status(admin)).preflight.readyForApproval).toBe(true);
      expect(await repo.revoke(admin, pausedApproval.id)).toBe(true);
      expect((await repo.status(admin)).approval).toMatchObject({
        state: "revoked",
        canSend: false,
      });
      await expect(repo.send(admin, pausedApproval.id)).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    });
  });

  it("enforces five provider attempts in a rolling 24-hour window", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const rejectedFetch = vi.fn(async () =>
        Response.json({ message: "private details" }, { status: 422 }),
      ) as unknown as typeof fetch;
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: rejectedFetch });
      for (let index = 0; index < LIVE_EMAIL_MAX_PER_24_HOURS; index++) {
        const approval = await repo.approve(admin, {
          ownerUserId: ownerId,
          recipient: recipients[2],
          expiresInHours: 1,
        });
        expect(await repo.send(admin, approval.id)).toMatchObject({
          outcome: "failed",
          status: "failed",
          errorCode: "http_422",
        });
      }
      expect(rejectedFetch).toHaveBeenCalledTimes(LIVE_EMAIL_MAX_PER_24_HOURS);
      expect((await repo.status(admin)).quota).toEqual({ used: 5, limit: 5, remaining: 0 });
      expect((await repo.status(admin)).preflight).toMatchObject({
        readyForApproval: false,
        blockers: ["quota-exhausted"],
        unresolvedSends: 0,
      });
      await expect(
        repo.approve(admin, { ownerUserId: ownerId, recipient: recipients[2], expiresInHours: 2 }),
      ).rejects.toThrow(/quota/i);
    });
  });

  it("reports a missing second active owner before approval", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const repo = createPilotLiveEmailRepository({ sql: tx });
      await tx`update users set active=false where id<>${admin.userId!}`;
      const state = await repo.status(admin);
      expect(state.owners).toEqual([]);
      expect(state.preflight).toEqual({
        readyForApproval: false,
        blockers: ["no-second-owner"],
        unresolvedSends: 0,
      });
      await expect(
        repo.approve(admin, { ownerUserId: ownerId, recipient: recipients[1], expiresInHours: 1 }),
      ).rejects.toThrow(/Active owner/);
    });
  });

  it("invalidates approvals on owner revision, reply-to or provider key drift before any provider call", async () => {
    await withFixture(async ({ tx, admin, ownerId }) => {
      const fetcher = vi.fn(async () =>
        Response.json({ id: "must-not-be-called" }),
      ) as unknown as typeof fetch;
      const repo = createPilotLiveEmailRepository({ sql: tx, fetchImpl: fetcher });
      const approval = await repo.approve(admin, {
        ownerUserId: ownerId,
        recipient: recipients[1],
        expiresInHours: 1,
      });
      await tx`update staff_profiles set access_revision=access_revision+1 where user_id=${ownerId}`;
      expect((await repo.status(admin)).approval).toMatchObject({
        state: "inactive",
        eligible: false,
        canSend: false,
      });
      await expect(repo.send(admin, approval.id)).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();

      await tx`update staff_profiles set access_revision=access_revision-1 where user_id=${ownerId}`;
      vi.stubEnv("KOSSILON_LIVE_EMAIL_REPLY_TO", recipients[2]);
      expect((await repo.status(admin)).approval).toMatchObject({
        state: "inactive",
        canSend: false,
      });
      await expect(repo.send(admin, approval.id)).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
      vi.stubEnv("KOSSILON_LIVE_EMAIL_REPLY_TO", recipients[0]);
      vi.stubEnv("KOSSILON_LIVE_EMAIL_API_KEY", "re_g2_rotated_key_1234567890abcdef");
      expect((await repo.status(admin)).approval).toMatchObject({
        state: "inactive",
        eligible: false,
        canSend: false,
      });
      await expect(repo.send(admin, approval.id)).rejects.toThrow();
      expect(fetcher).not.toHaveBeenCalled();
    });
  });
});
