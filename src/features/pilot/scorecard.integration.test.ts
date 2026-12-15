import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { createPilotScorecardRepository } from "./scorecard-repository";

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
    companyId: string;
    caseId: string;
  }) => Promise<void>,
) {
  const rollback = new Error("discard pilot scorecard fixture");
  await expect(
    sql!.begin(async (tx) => {
      const teamId = randomUUID();
      const adminId = randomUUID();
      const adminAuth = `test-admin:${adminId}`;
      const companyId = randomUUID();
      const caseId = randomUUID();
      const cr = String(9700000 + Math.floor(Math.random() * 900000));
      const br = String(77000000 + Math.floor(Math.random() * 900000));
      await tx`insert into teams(id,name) values(${teamId},${`Score ${teamId}`})`;
      await tx`insert into users(id,name,email,role,team_id,active) values
        (${adminId},'Score Admin',${`score-${adminId}@example.invalid`},'Admin',${teamId},true)`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values
        (${adminId},${adminAuth},'Admin',${teamId},true)`;
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
        values(${companyId},'Pilot Score Company',${cr},${br},'2021-01-01','2026-01-01','Room 9','Example Secretary',${adminId},${teamId},'fixture')`;
      await tx`insert into annual_return_cases(id,company_id,return_year,made_up_date,filing_due_date,current_status,owner_id)
        values(${caseId},${companyId},2026,'2026-01-01','2099-02-12','Upcoming',${adminId})`;
      for (const hours of [18, 22]) {
        await tx`insert into client_response_requests(
          company_id,token_hash,kind,title,snapshot,status,expires_at,created_by,created_at,submitted_at,response_name,response_choice
        ) values(
          ${companyId},${randomUUID().replaceAll("-", "").padEnd(64, "a")},'details_confirmation','請確認公司登記資料',
          ${tx.json({ companyName: "Pilot Score Company", registeredOffice: "Room 9", companySecretary: "Example Secretary" })},
          'submitted','2099-01-01',${adminId},'2026-12-16T00:00:00Z'::timestamptz,
          '2026-12-16T00:00:00Z'::timestamptz + (${hours} * interval '1 hour'),'Chan','confirmed'
        )`;
      }
      // CI reuses a seeded database. Neutralize pre-existing fixture backlog
      // inside this rolled-back transaction so the score starts from a clean
      // safety baseline.
      await tx`update annual_return_cases
        set current_status='Completed',completed_at=clock_timestamp()
        where filing_due_date < '2026-12-16' and completed_at is null`;
      await run({
        tx,
        admin: {
          authUserId: adminAuth,
          userId: adminId,
          role: "Admin",
          teamId,
          active: true,
        },
        companyId,
        caseId,
      });
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

describe.skipIf(!url)("pilot scorecard repository", () => {
  it("persists an audited baseline, derives system safety measures and rejects stale revisions", async () => {
    await withFixture(async ({ tx, admin, companyId, caseId }) => {
      const repo = createPilotScorecardRepository(tx);
      const base = {
        firmLabel: "Paper Lantern Design Partner",
        onboardingActualMinutes: 300,
        onboardingTargetMinutes: 480,
        baselineMinutesPerFiling: 20,
        actualMinutesPerFiling: 12,
        targetReductionPercent: 30,
        baselineResponseHours: 48,
        targetResponseHours: 24,
        handoverVerified: true,
        recoveryVerified: true,
        operatorUnauthorizedSends: 0,
        willingness: "positive" as const,
        willingnessNote: "Principal confirmed a paid continuation.",
        expectedRevision: 0,
      };
      const staff = { ...admin, role: "Staff" as const };
      await expect(repo.read(staff, "2026-12-16")).rejects.toThrow();
      await expect(repo.save(staff, base)).rejects.toThrow();
      const saved = await repo.save(admin, base);
      expect(saved).toMatchObject({ revision: 1 });
      const read = await repo.read(admin, "2026-12-16");
      expect(read?.scorecard).not.toBeNull();
      expect(read?.assessment).not.toBeNull();
      if (!read?.scorecard || !read.assessment) throw new Error("Missing scorecard read");
      expect(read?.system).toMatchObject({
        missedDeadlines: 0,
        activeCompanyReminders: 0,
        unfinishedMessages: 0,
        completedResponses: 2,
      });
      expect(read?.system.averageResponseHours).toBeCloseTo(20);
      expect(read.scorecard.revision).toBe(1);
      expect(read.assessment.outcome).toBe("continue");
      const [audit] = await tx<
        { actor_id: string; revision: number; snapshot: Record<string, unknown> }[]
      >`
        select actor_id,revision,snapshot from pilot_scorecard_audit order by seq`;
      expect(audit.actor_id).toBe(admin.userId);
      expect(audit.revision).toBe(1);
      expect(audit.snapshot).toMatchObject({
        firm_label: "Paper Lantern Design Partner",
        revision: 1,
      });
      await expect(repo.save(admin, base)).rejects.toThrow();
      const updated = await repo.save(admin, {
        ...base,
        actualMinutesPerFiling: 15,
        willingness: "unknown",
        willingnessNote: null,
        expectedRevision: 1,
      });
      expect(updated).toMatchObject({ revision: 2 });
      const second = await repo.read(admin, "2026-12-16");
      if (!second?.assessment) throw new Error("Missing updated scorecard");
      expect(second.assessment.outcome).toBe("revise");
      expect(await tx`select seq from pilot_scorecard_audit order by seq`).toHaveLength(2);
      await tx`update annual_return_cases set filing_due_date='2026-12-15' where id=${caseId}`;
      await tx`update companies set data_origin='client' where id=${companyId}`;
      await tx`update companies set reminder_activation_id=gen_random_uuid() where id=${companyId}`;
      await tx`insert into notification_outbox(company_id,channel,notification_type,idempotency_key,recipient,payload)
        values(${companyId},'email','scorecard_fixture',${randomUUID()},'owner@example.invalid','{}'::jsonb)`;
      const unsafe = await repo.read(admin, "2026-12-16");
      if (!unsafe?.assessment) throw new Error("Missing safety scorecard");
      expect(unsafe.assessment.outcome).toBe("stop");
      expect(
        unsafe.assessment.checks.filter((item) => item.status === "fail").map((item) => item.id),
      ).toEqual(expect.arrayContaining(["deadlines", "reminders", "outbox"]));
    });
  });
});
