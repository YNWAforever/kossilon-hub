import { createHash, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { hashClientResponseToken, requestStatusForStaff } from "./client-requests";
import { createClientResponseRepository } from "./client-request-repository";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url, { max: 1 }) : null;
afterAll(async () => {
  await sql?.end();
});
type Tx = postgres.TransactionSql;

async function withFixture(
  run: (input: {
    tx: Tx;
    admin: AuthenticatedActor;
    company: { id: string; cr: string; name: string };
    caseId: string;
  }) => Promise<void>,
) {
  const rollback = new Error("discard client request fixture");
  await expect(
    sql!.begin(async (tx) => {
      const teamId = randomUUID();
      const adminId = randomUUID();
      const adminAuth = `test-admin:${adminId}`;
      const companyId = randomUUID();
      const caseId = randomUUID();
      const cr = String(9600000 + Math.floor(Math.random() * 900000));
      const br = String(76000000 + Math.floor(Math.random() * 900000));
      await tx`insert into teams(id,name) values(${teamId},${`Response ${teamId}`})`;
      await tx`insert into users(id,name,email,role,team_id,active) values
        (${adminId},'Request Admin',${`request-${adminId}@example.invalid`},'Admin',${teamId},true)`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values
        (${adminId},${adminAuth},'Admin',${teamId},true)`;
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
        values(${companyId},'Paper Lantern Limited',${cr},${br},'2021-01-01','2026-01-01','Room 9, Example Tower','Example Secretary Limited',${adminId},${teamId},'fixture')`;
      await tx`insert into annual_return_cases(id,company_id,return_year,made_up_date,filing_due_date,current_status,owner_id)
        values(${caseId},${companyId},2026,'2026-01-01','2026-02-12','Upcoming',${adminId})`;
      await run({
        tx,
        admin: {
          authUserId: adminAuth,
          userId: adminId,
          role: "Admin",
          teamId,
          active: true,
        },
        company: { id: companyId, cr, name: "Paper Lantern Limited" },
        caseId,
      });
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

describe.skipIf(!url)("client response requests repository", () => {
  it("creates a hashed one-time link, enforces Admin access and records one response without contacting clients", async () => {
    await withFixture(async ({ tx, admin, company }) => {
      const repo = createClientResponseRepository(tx);
      const now = new Date().toISOString();
      const staff = { ...admin, role: "Staff" as const };
      await expect(repo.list(staff)).rejects.toThrow();
      await expect(
        repo.create(
          { ...admin, authUserId: "wrong" },
          { companyCr: company.cr, kind: "details_confirmation", expiresInHours: 72 },
        ),
      ).rejects.toThrow();
      const created = await repo.create(admin, {
        companyCr: company.cr,
        kind: "details_confirmation",
        expiresInHours: 72,
      });
      expect(created?.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      const token = created!.token;
      const hash = createHash("sha256").update(token).digest("hex");
      expect(await hashClientResponseToken(token)).toBe(hash);
      const [stored] = await tx<
        {
          company_id: string;
          token_hash: string;
          status: string;
          snapshot: Record<string, string>;
          created_by: string;
        }[]
      >`select company_id,token_hash,status,snapshot,created_by from client_response_requests where id=${created!.id}`;
      expect(stored).toEqual({
        company_id: company.id,
        token_hash: hash,
        status: "open",
        snapshot: {
          companyName: "Paper Lantern Limited",
          registeredOffice: "Room 9, Example Tower",
          companySecretary: "Example Secretary Limited",
        },
        created_by: admin.userId,
      });
      expect(JSON.stringify(stored)).not.toContain(token);
      const listed = await repo.list(admin);
      expect(listed).toHaveLength(1);
      expect(listed?.[0]).toMatchObject({
        id: created!.id,
        companyName: company.name,
        status: "open",
      });
      expect(JSON.stringify(listed)).not.toContain(token);
      expect(JSON.stringify(listed)).not.toContain(hash);
      const publicOpen = await repo.getPublic(token, now);
      expect(publicOpen).toMatchObject({ state: "open" });
      expect(JSON.stringify(publicOpen)).not.toContain(company.id);
      expect(JSON.stringify(publicOpen)).not.toContain(token);
      expect(
        await repo.submit(
          token,
          {
            token,
            respondentName: " Chan Siu Ming ",
            choice: "correction",
            note: "Registered office changed to Room 12.",
          },
          now,
        ),
      ).toBe(true);
      const [done] = await tx<
        {
          status: string;
          submitted_at: Date;
          response_name: string;
          response_choice: string;
          response_note: string;
        }[]
      >`select status,submitted_at,response_name,response_choice,response_note from client_response_requests where id=${created!.id}`;
      expect(done).toMatchObject({
        status: "submitted",
        response_name: "Chan Siu Ming",
        response_choice: "correction",
        response_note: "Registered office changed to Room 12.",
      });
      expect(await repo.getPublic(token, now)).toEqual({ state: "submitted" });
      expect(
        await repo.submit(token, { token, respondentName: "Other", choice: "confirmed" }, now),
      ).toBe(false);
      const events = await tx<{ actor_type: string; metadata: Record<string, unknown> }[]>`
        select actor_type,metadata from timeline_events where company_id=${company.id} and event_type='client_response_submitted'`;
      expect(events).toEqual([
        {
          actor_type: "system",
          metadata: {
            requestId: created!.id,
            kind: "details_confirmation",
            choice: "correction",
          },
        },
      ]);
      expect(JSON.stringify(events)).not.toContain("Room 12");
      expect(JSON.stringify(events)).not.toContain(token);
      const [safety] = await tx`select reminder_activation_id,
        (select count(*)::int from company_contacts where company_id=${company.id}) contacts,
        (select count(*)::int from notification_outbox where company_id=${company.id}) outbox
        from companies where id=${company.id}`;
      expect(safety).toEqual({ reminder_activation_id: null, contacts: 0, outbox: 0 });
    });
  });

  it("handles deadline snapshots, revocation, expiry, invalid choices and unknown companies", async () => {
    await withFixture(async ({ tx, admin, company }) => {
      const repo = createClientResponseRepository(tx);
      const now = new Date().toISOString();
      const deadline = await repo.create(admin, {
        companyCr: company.cr,
        kind: "deadline_acknowledgement",
        expiresInHours: 24,
      });
      expect(await repo.getPublic(deadline!.token, now)).toMatchObject({
        state: "open",
        request: {
          title: "請確認 2026 年度周年申報期限",
          snapshot: {
            companyName: company.name,
            returnYear: 2026,
            filingDueDate: "2026-02-12",
          },
        },
      });
      await expect(
        repo.submit(
          deadline!.token,
          { token: deadline!.token, respondentName: "Chan", choice: "confirmed" },
          now,
        ),
      ).rejects.toThrow();
      expect(await repo.revoke(admin, deadline!.id)).toBe(true);
      expect(await repo.getPublic(deadline!.token, now)).toEqual({ state: "unavailable" });
      expect(
        await repo.submit(
          deadline!.token,
          {
            token: deadline!.token,
            respondentName: "Chan",
            choice: "delayed",
            note: "Waiting for supporting documents.",
          },
          now,
        ),
      ).toBe(false);
      const expired = await repo.create(admin, {
        companyCr: company.cr,
        kind: "details_confirmation",
        expiresInHours: 1,
      });
      await tx`update client_response_requests set expires_at=${now}::timestamptz - interval '1 minute' where id=${expired!.id}`;
      expect(await repo.getPublic(expired!.token, now)).toEqual({ state: "unavailable" });
      const listed = await repo.list(admin);
      expect(requestStatusForStaff({ status: "open", expiresAt: now }, now)).toBe("expired");
      expect(listed?.find((item) => item.id === expired!.id)).toBeTruthy();
      await expect(
        repo.create(admin, {
          companyCr: "9876543",
          kind: "details_confirmation",
          expiresInHours: 24,
        }),
      ).rejects.toThrow();
      expect(await repo.getPublic("not-a-token", now)).toEqual({ state: "unavailable" });
    });
  });
});
