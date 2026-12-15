import { createHash, randomInt, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { calculateFilingDueDate } from "@/features/annual-return/workflow";
import { GUIDED_MIGRATION_HEADERS, readGuidedMigrationRows } from "./migration";
import { createGuidedMigrationRepository } from "./migration-repository";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url, { max: 1 }) : null;
afterAll(async () => {
  await sql?.end();
});
type Tx = postgres.TransactionSql;

function reference(prefix: number) {
  return String(prefix + randomInt(100000, 999999));
}

async function withFixture(
  run: (input: {
    tx: Tx;
    admin: AuthenticatedActor;
    owner: { id: string; email: string; teamId: string };
    existing: { id: string; cr: string; br: string };
  }) => Promise<void>,
) {
  const rollback = new Error("discard guided migration fixture");
  await expect(
    sql!.begin(async (tx) => {
      const teamId = randomUUID();
      const adminId = randomUUID();
      const ownerId = randomUUID();
      const adminAuth = `test-admin:${adminId}`;
      const ownerAuth = `test-owner:${ownerId}`;
      await tx`insert into teams(id,name) values(${teamId},${`Migration ${teamId}`})`;
      await tx`insert into users(id,name,email,role,team_id,active) values
        (${adminId},'Migration Admin',${`admin-${adminId}@example.invalid`},'Admin',${teamId},true),
        (${ownerId},'Migration Owner',${`owner-${ownerId}@example.invalid`},'Staff',${teamId},true)`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values
        (${adminId},${adminAuth},'Admin',${teamId},true),
        (${ownerId},${ownerAuth},'Staff',${teamId},true)`;
      const existing = { id: randomUUID(), cr: reference(9100000), br: reference(71000000) };
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id,data_origin)
        values(${existing.id},'Existing Import Company',${existing.cr},${existing.br},'2020-01-01','2026-01-01','Existing office','Existing secretary',${adminId},${teamId},'fixture')`;
      await run({
        tx,
        admin: {
          authUserId: adminAuth,
          userId: adminId,
          role: "Admin",
          teamId,
          active: true,
        },
        owner: {
          id: ownerId,
          email: `owner-${ownerId}@example.invalid`,
          teamId,
        },
        existing,
      });
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

function sheet(rows: string[][]) {
  return [GUIDED_MIGRATION_HEADERS.join("\t"), ...rows.map((row) => row.join("\t"))].join("\n");
}
function row(input: { cr: string; br: string; owner: string; filing?: boolean; name?: string }) {
  return [
    input.cr,
    input.br,
    input.name ?? `Imported ${input.cr} Limited`,
    "2021-01-01",
    "2026-01-01",
    "Room 9, Example Tower",
    "Example Secretary Limited",
    input.owner,
    input.filing === false ? "" : "2026",
    input.filing === false ? "" : "2026-01-01",
    input.filing === false ? "" : calculateFilingDueDate("2026-01-01"),
  ];
}

describe.skipIf(!url)("guided firm migration repository", () => {
  it("applies only selected ready rows atomically with a receipt and no reminder side effects", async () => {
    await withFixture(async ({ tx, admin, owner, existing }) => {
      const first = { cr: reference(9200000), br: reference(72000000) };
      const second = { cr: reference(9300000), br: reference(73000000) };
      const source = {
        paste: sheet([
          row({ ...first, owner: owner.email }),
          row({ ...second, owner: owner.email, filing: false }),
          row({ cr: existing.cr, br: existing.br, owner: owner.email }),
          row({
            cr: reference(9400000),
            br: reference(74000000),
            owner: "unknown@example.invalid",
          }),
        ]),
      };
      const expectedSourceSha = createHash("sha256").update(source.paste).digest("hex");
      const rows = await readGuidedMigrationRows(source);
      const repo = createGuidedMigrationRepository(tx);
      const preview = await repo.preview(admin, rows);
      expect(preview?.items.map((item) => item.status)).toEqual([
        "ready",
        "ready",
        "existing",
        "owner-missing",
      ]);
      expect(
        await tx`select id from companies where cr_number=any(${[first.cr, second.cr]}::text[])`,
      ).toHaveLength(0);
      const applied = await repo.apply(admin, rows, [2, 3], preview!.token, expectedSourceSha);
      expect(applied).toMatchObject({ companiesCreated: 2, filingsCreated: 1 });
      const saved = await tx<
        {
          id: string;
          cr_number: string;
          assigned_owner_id: string;
          assigned_team_id: string;
          reminder_activation_id: string | null;
          data_origin: string;
        }[]
      >`select id,cr_number,assigned_owner_id,assigned_team_id,reminder_activation_id,data_origin
        from companies where cr_number=any(${[first.cr, second.cr]}::text[]) order by cr_number`;
      expect(saved).toHaveLength(2);
      for (const company of saved) {
        expect(company).toMatchObject({
          assigned_owner_id: owner.id,
          assigned_team_id: owner.teamId,
          reminder_activation_id: null,
          data_origin: "client",
        });
      }
      const [firstCompany] = saved.filter((company) => company.cr_number === first.cr);
      const cases = await tx<
        {
          company_id: string;
          return_year: number;
          made_up_date: Date;
          filing_due_date: Date;
          current_status: string;
          owner_id: string;
          reminders_sent: number;
        }[]
      >`select company_id,return_year,made_up_date,filing_due_date,current_status,owner_id,reminders_sent
        from annual_return_cases where company_id=any(${saved.map((company) => company.id)}::uuid[])`;
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        company_id: firstCompany.id,
        return_year: 2026,
        current_status: "Upcoming",
        owner_id: owner.id,
        reminders_sent: 0,
      });
      const events = await tx<{ metadata: Record<string, unknown> }[]>`
        select metadata from timeline_events where company_id=any(${saved.map((company) => company.id)}::uuid[])
          and event_type='portfolio_imported'`;
      expect(events).toHaveLength(2);
      expect(events.every((event) => event.metadata.importBatchId === applied!.batchId)).toBe(true);
      const [batch] = await tx<
        {
          actor_id: string;
          source_sha256: string;
          row_count: number;
          companies_created: number;
          filings_created: number;
        }[]
      >`select actor_id,source_sha256,row_count,companies_created,filings_created
        from portfolio_import_batches where id=${applied!.batchId}`;
      expect(batch).toMatchObject({
        actor_id: admin.userId,
        source_sha256: expectedSourceSha,
        row_count: 2,
        companies_created: 2,
        filings_created: 1,
      });
      expect(
        await tx`select id from company_contacts where company_id=any(${saved.map((company) => company.id)}::uuid[])`,
      ).toHaveLength(0);
      expect(
        await tx`select id from notification_outbox where company_id=any(${saved.map((company) => company.id)}::uuid[])`,
      ).toHaveLength(0);
      await expect(
        repo.apply(admin, rows, [2, 3], preview!.token, expectedSourceSha),
      ).rejects.toThrow();
    });
  });

  it("rechecks the current Admin and rejects an unauthorised or stale selection", async () => {
    await withFixture(async ({ tx, admin, owner }) => {
      const candidate = { cr: reference(9500000), br: reference(75000000) };
      const rows = await readGuidedMigrationRows({
        paste: sheet([row({ ...candidate, owner: owner.email })]),
      });
      const repo = createGuidedMigrationRepository(tx);
      const preview = await repo.preview(admin, rows);
      const manager = { ...admin, role: "Manager" as const };
      const inactive = { ...admin, active: false };
      const wrongAuth = { ...admin, authUserId: "wrong-auth" };
      for (const actor of [manager, inactive, wrongAuth]) {
        await expect(repo.preview(actor, rows)).rejects.toThrow();
        await expect(
          repo.apply(actor, rows, [2], preview!.token, "a".repeat(64)),
        ).rejects.toThrow();
      }
      await tx`update users set active=false where id=${owner.id}`;
      await expect(repo.apply(admin, rows, [2], preview!.token, "a".repeat(64))).rejects.toThrow();
      await tx`update users set active=true where id=${owner.id}`;
      await expect(repo.apply(admin, rows, [2], "a".repeat(64), "b".repeat(64))).rejects.toThrow();
    });
  });
});
