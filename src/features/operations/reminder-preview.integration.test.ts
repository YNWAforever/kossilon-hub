import "dotenv/config";

import { afterAll, describe, expect, it } from "vitest";

import { createSqlClient, type SqlClient } from "@/server/db/client";
import {
  caseFiltersForActor,
  type AnnualReturnBoardActor,
} from "@/features/annual-return/permissions";
import { buildReminderPreview } from "./reminder-preview";
import { getTodayReminderDecisionsForActor } from "./today-reminders";
import { listWorkView, workViewMetrics } from "@/features/annual-return/work-view-repository";
import {
  createReminderPreviewRepository,
  type ReminderPreviewScope,
} from "./reminder-preview-repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const INTEGRATION_TEST_TIMEOUT_MS = 30_000;
const BUSINESS_DATE = "2026-11-29";
const ROLLBACK = "rollback reminder preview integration fixture";

// Every fixture id lives under one hex prefix so a failed rollback cannot
// collide with a later run. The transaction is rolled back on success too, so
// the suite leaves no rows behind at all.
const uuid = (prefix: string, sequence: number) =>
  `${prefix}-0000-4000-8000-${String(sequence).padStart(12, "0")}`;

const TEAM_A = uuid("e5000001", 1);
const TEAM_B = uuid("e5000002", 1);
const STAFF_OWNER_A = uuid("e5010001", 1);
const STAFF_UNASSIGNED_A = uuid("e5010002", 1);
const STAFF_B = uuid("e5010003", 1);
const MANAGER_A = uuid("e5010004", 1);
const ADMIN = uuid("e5010005", 1);

const COMPANY_ANNUAL_A = uuid("e5020001", 1);
const COMPANY_ANNUAL_B = uuid("e5020002", 1);
const COMPANY_SUB_HELD = uuid("e5020003", 1);
const COMPANY_SUB_ELIGIBLE = uuid("e5020004", 1);

const CASE_A = uuid("e5030001", 1);
const CASE_B = uuid("e5030002", 1);
const CONTACT_A = uuid("e5040001", 1);
const CONTACT_SUB = uuid("e5040002", 1);
const SUB_HELD = uuid("e5050001", 1);
const SUB_ELIGIBLE = uuid("e5050002", 1);

const CONTACT_EMAIL = "preview-contact-a@kossilon.integration.test";
const CONTACT_SUB_EMAIL = "preview-contact-sub@kossilon.integration.test";

let testSql: SqlClient | undefined;

function sqlForTests(): SqlClient {
  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for reminder preview integration tests.");
  }
  testSql ??= createSqlClient(databaseUrl, { max: 1 });
  return testSql;
}

function scopeFor(actor: AnnualReturnBoardActor): ReminderPreviewScope {
  return {
    annualFilters: caseFiltersForActor(actor),
    companyTeamId: actor.role === "Admin" ? null : actor.teamId,
  };
}

/**
 * The preview is enabled by a person reading it, and it must stay that way: the
 * SQL below exercises the real repository (origin gates, actor scope, renewal
 * periods), while the assertions pin what a reader is promised -- the right
 * cases for the right actor, a held period surfacing as review rather than as a
 * send, and no writes of any kind.
 *
 * Fixtures are created and read inside one transaction that always rolls back,
 * so the counts check is meaningful (the fixture rows are already there before
 * the preview runs) and no cleanup can be forgotten.
 */
describe.skipIf(!databaseUrl)("reminder preview repository", () => {
  afterAll(async () => {
    await testSql?.end();
  });

  it(
    "keeps 100 chase rows distinct, scoped, and read-only across pages and search",
    async () => {
      const prefix = crypto.randomUUID();
      const owner = "20000000-0000-0000-0000-000000000001";
      const team = "10000000-0000-0000-0000-000000000001";
      const otherTeam = "10000000-0000-0000-0000-000000000002";
      const rollback = new Error("Discard isolated Today portfolio");
      await expect(
        sqlForTests().begin(async (tx) => {
          await tx`
        insert into companies(company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
        select ${prefix}||' Co '||lpad(i::text,3,'0'), ${prefix}||i, ${prefix}||i, '2020-01-01','2026-01-01','Sample','Sample',${owner}::uuid,${team}::uuid
        from generate_series(1,100) i`;
          await tx`update companies set data_origin='historical' where company_name=${prefix + " Co 054"}`;
          await tx`
        insert into annual_return_cases(company_id,return_year,made_up_date,filing_due_date,current_status,owner_id,import_origin)
        select id,2026,'2026-07-01','2026-09-15'::date + right(company_name,3)::integer,
          'Upcoming',${owner}::uuid,case when right(company_name,3)='051' then 'historical' else 'client' end
          from companies where company_name like ${prefix + "%"}`;
          await tx`
        insert into annual_return_checklist_items(case_id,item_label,required,status,due_date)
        select arc.id,'董事、成員確認書',true,'Missing',arc.filing_due_date from annual_return_cases arc
          join companies c on c.id=arc.company_id where c.company_name like ${prefix + "%"}`;
          await tx`
        insert into company_contacts(company_id,name,role,email,is_primary)
        select id,'Sample contact','Director','read-only@example.test',true from companies where company_name like ${prefix + "%"} and right(company_name,3)<>'052'`;
          await tx`update companies set reminder_activation_id=gen_random_uuid() where company_name like ${prefix + "%"} and data_origin='client' and right(company_name,3)<>'052'`;
          const snapshot = () => tx`select (select count(*) from notification_outbox) as outbox,
        (select count(*) from annual_return_reminder_events) as events,
        (select count(*) from timeline_events) as timeline,
        (select count(*) from company_contacts) as contacts`;
          const before = await snapshot();
          const scope = { q: prefix, teamId: team, visibleToUserId: owner };
          const actor = {
            userId: owner,
            teamId: team,
            role: "Staff" as const,
            authUserId: "test",
            active: true,
          };
          const input = { view: "chaseToday" as const, scope, viewerUserId: owner, limit: 50 };
          const preview = createReminderPreviewRepository({ sql: tx });
          const options = {
            read: preview.loadAnnualPage,
            now: new Date(BUSINESS_DATE + "T00:00:00Z"),
            channels: { email: true, whatsapp: false },
            portalOriginAvailable: true,
          };
          const first = await listWorkView(tx, input, BUSINESS_DATE);
          const second = await listWorkView(
            tx,
            { ...input, cursor: first.nextCursor! },
            BUSINESS_DATE,
          );
          expect((await workViewMetrics(tx, input, BUSINESS_DATE)).chaseToday).toBe(100);
          expect(first.rows).toHaveLength(50);
          expect(second.rows).toHaveLength(50);
          expect(second.nextCursor).toBeNull();
          expect(new Set([...first.rows, ...second.rows].map((row) => row.caseId)).size).toBe(100);
          expect(first.rows[0].companyName).toBe(prefix + " Co 001");
          expect(second.rows[0].companyName).toBe(prefix + " Co 051");
          expect(first.rows[0].evidence).toEqual([
            { label: "董事、成員確認書", status: "Missing" },
          ]);
          const ids = second.rows.map((row) => row.caseId);
          const decisions = await getTodayReminderDecisionsForActor(
            actor,
            { caseIds: ids, q: prefix },
            options,
          );
          expect(decisions).toHaveLength(50);
          expect(decisions[0]).toEqual({ caseId: ids[0], status: "historical" });
          expect(decisions[1]).toEqual({
            caseId: ids[1],
            status: "skipped",
            reason: "no_primary_contact",
          });
          expect(decisions[3]).toEqual({ caseId: ids[3], status: "historical" });
          expect(decisions.filter((r) => r.status === "eligible")).toHaveLength(47);
          const operations = await preview.loadCandidates({
            businessDate: BUSINESS_DATE,
            scope: { annualFilters: scope, companyTeamId: team },
          });
          expect(operations.annual).toHaveLength(98);
          expect(operations.annual.map((c) => c.referenceId)).not.toContain(ids[3]);
          expect(JSON.stringify(decisions)).not.toContain("example.test");
          const match = await listWorkView(
            tx,
            { ...input, scope: { ...scope, q: prefix + " Co 053" }, sort: "company" },
            BUSINESS_DATE,
          );
          expect(match.rows.map((row) => row.caseId)).toEqual([ids[2]]);
          const visible = { caseIds: [ids[2]] };
          for (const user of [
            { ...actor, teamId: otherTeam },
            { ...actor, userId: crypto.randomUUID() },
            { ...actor, role: "Manager" as const, teamId: otherTeam },
          ]) {
            expect(await getTodayReminderDecisionsForActor(user, visible, options)).toEqual([
              { caseId: ids[2], status: "unknown" },
            ]);
          }
          for (const user of [
            { ...actor, role: "Manager" as const },
            { ...actor, role: "Admin" as const, teamId: null },
          ]) {
            expect(await getTodayReminderDecisionsForActor(user, visible, options)).toEqual([
              { caseId: ids[2], status: "eligible", channel: "email" },
            ]);
          }
          expect(await snapshot()).toEqual(before);
          const reviewerId = crypto.randomUUID();
          const reviewer = { ...actor, userId: reviewerId };
          await tx`insert into users(id,name,email,role,team_id,active) values(${reviewerId},'Trial reviewer',${reviewerId + "@example.test"},'Staff',${team},true)`;
          await tx`update annual_return_cases set reviewer_id=${reviewerId} where id=${ids[2]}`;
          expect(await getTodayReminderDecisionsForActor(reviewer, visible, options)).toEqual([
            { caseId: ids[2], status: "eligible", channel: "email" },
          ]);
          await tx`update annual_return_cases set reviewer_id=null where id=${ids[2]}`;
          expect(await getTodayReminderDecisionsForActor(reviewer, visible, options)).toEqual([
            { caseId: ids[2], status: "unknown" },
          ]);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "scopes by actor, resolves the linked contact, holds legacy periods and writes nothing",
    async () => {
      const sql = sqlForTests();

      await expect(
        sql.begin(async (tx) => {
          const repository = createReminderPreviewRepository({ sql: tx });
          try {
            await tx`
              insert into teams (id, name) values
                (${TEAM_A}, 'Preview Scope Team A'),
                (${TEAM_B}, 'Preview Scope Team B')
            `;
            await tx`
              insert into users (id, name, email, role, team_id, active) values
                (${STAFF_OWNER_A}, 'Preview Owner A', 'preview-owner-a@kossilon.integration.test', 'Staff', ${TEAM_A}, true),
                (${STAFF_UNASSIGNED_A}, 'Preview Unassigned A', 'preview-unassigned-a@kossilon.integration.test', 'Staff', ${TEAM_A}, true),
                (${STAFF_B}, 'Preview Staff B', 'preview-staff-b@kossilon.integration.test', 'Staff', ${TEAM_B}, true),
                (${MANAGER_A}, 'Preview Manager A', 'preview-manager-a@kossilon.integration.test', 'Manager', ${TEAM_A}, true),
                (${ADMIN}, 'Preview Admin', 'preview-admin@kossilon.integration.test', 'Admin', null, true)
            `;
            await tx`
              insert into companies (
                id, company_name, cr_number, br_number, incorporation_date,
                annual_return_basis_date, registered_office, company_secretary,
                assigned_owner_id, assigned_team_id
              ) values
                (${COMPANY_ANNUAL_A}, 'Preview Annual A Ltd', 'PREVCR0001', 'PREVBR0001', '2021-07-01', '2026-07-01', 'Unit A, Preview Tower', 'Kossilon Preview Services Limited', ${STAFF_OWNER_A}, ${TEAM_A}),
                (${COMPANY_ANNUAL_B}, 'Preview Annual B Ltd', 'PREVCR0002', 'PREVBR0002', '2021-07-01', '2026-07-01', 'Unit B, Preview Tower', 'Kossilon Preview Services Limited', ${STAFF_B}, ${TEAM_B}),
                (${COMPANY_SUB_HELD}, 'Preview Sub Held Ltd', 'PREVCR0003', 'PREVBR0003', '2021-07-01', '2026-07-01', 'Unit C, Preview Tower', 'Kossilon Preview Services Limited', ${STAFF_B}, ${TEAM_B}),
                (${COMPANY_SUB_ELIGIBLE}, 'Preview Sub Eligible Ltd', 'PREVCR0004', 'PREVBR0004', '2021-07-01', '2026-07-01', 'Unit D, Preview Tower', 'Kossilon Preview Services Limited', ${STAFF_B}, ${TEAM_B})
            `;
            await tx`
              insert into annual_return_cases (
                id, company_id, return_year, made_up_date, filing_due_date,
                current_status, owner_id
              ) values
                (${CASE_A}, ${COMPANY_ANNUAL_A}, 2090, '2026-11-15', '2026-12-15', 'Upcoming', ${STAFF_OWNER_A}),
                (${CASE_B}, ${COMPANY_ANNUAL_B}, 2090, '2026-11-15', '2026-12-15', 'Upcoming', ${STAFF_B})
            `;
            // The linked contact: reachable by email, which is the only channel
            // this scenario configures.
            await tx`
              insert into company_contacts (id, company_id, name, role, email, is_primary) values
                (${CONTACT_A}, ${COMPANY_ANNUAL_A}, 'Preview Contact A', 'Director', ${CONTACT_EMAIL}, true),
                (${CONTACT_SUB}, ${COMPANY_SUB_ELIGIBLE}, 'Preview Contact Sub', 'Director', ${CONTACT_SUB_EMAIL}, true)
            `;
            await tx`update companies set reminder_activation_id=gen_random_uuid() where id in (${COMPANY_ANNUAL_A},${COMPANY_SUB_ELIGIBLE})`;
            await tx`
              insert into service_subscriptions (
                id, company_id, service_type, fee, renewal_date
              ) values
                (${SUB_HELD}, ${COMPANY_SUB_HELD}, 'secretary', 2800, '2026-12-15'),
                (${SUB_ELIGIBLE}, ${COMPANY_SUB_ELIGIBLE}, 'registered_office', 1500, '2026-12-15')
            `;
            await tx`
              insert into service_subscription_reminder_periods (
                subscription_id, renewal_date, milestone, outcome
              ) values (${SUB_HELD}, '2026-12-15', '1_month', 'legacy_hold')
            `;

            const fixtureCaseIds = new Set([CASE_A, CASE_B]);
            const fixtureSubscriptionIds = new Set([SUB_HELD, SUB_ELIGIBLE]);
            const fixtureCompanyIds = new Set([
              COMPANY_ANNUAL_A,
              COMPANY_ANNUAL_B,
              COMPANY_SUB_HELD,
              COMPANY_SUB_ELIGIBLE,
            ]);
            const ownedCaseIds = (read: Awaited<ReturnType<typeof repository.loadCandidates>>) =>
              read.annual
                .filter((candidate) => fixtureCaseIds.has(candidate.referenceId))
                .map((candidate) => candidate.referenceId)
                .sort();
            const ownedSubscriptionIds = (
              read: Awaited<ReturnType<typeof repository.loadCandidates>>,
            ) =>
              read.subscriptions
                .filter((candidate) => fixtureSubscriptionIds.has(candidate.referenceId))
                .map((candidate) => candidate.referenceId)
                .sort();

            // Staff scope: owns case A, is not on case B, and none of the
            // subscription companies belong to this actor's team.
            const ownerRead = await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({ id: STAFF_OWNER_A, role: "Staff", teamId: TEAM_A, active: true }),
            });
            expect(ownedCaseIds(ownerRead)).toEqual([CASE_A]);
            expect(ownedSubscriptionIds(ownerRead)).toEqual([]);
            expect(ownerRead.truncated).toEqual({ annual: false, subscriptions: false });

            // Same team, no ownership: the visibleToUserId half of the staff
            // scope is what keeps the case out, not the team filter.
            const unassignedRead = await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({
                id: STAFF_UNASSIGNED_A,
                role: "Staff",
                teamId: TEAM_A,
                active: true,
              }),
            });
            expect(ownedCaseIds(unassignedRead)).toEqual([]);
            expect(ownedSubscriptionIds(unassignedRead)).toEqual([]);

            // Manager scope: the whole team's annual cases, still only their
            // team's companies for subscriptions.
            const managerRead = await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({ id: MANAGER_A, role: "Manager", teamId: TEAM_A, active: true }),
            });
            expect(ownedCaseIds(managerRead)).toEqual([CASE_A]);
            expect(ownedSubscriptionIds(managerRead)).toEqual([]);

            // Admin scope: firm-wide, including the other team's annual case
            // and both subscription renewal periods.
            const adminRead = await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({ id: ADMIN, role: "Admin", teamId: null, active: true }),
            });
            expect(ownedCaseIds(adminRead)).toEqual([CASE_A, CASE_B].sort());
            expect(ownedSubscriptionIds(adminRead)).toEqual([SUB_HELD, SUB_ELIGIBLE].sort());

            // Reading is repeatable: the second read is byte-for-byte the first.
            const secondRead = await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({ id: ADMIN, role: "Admin", teamId: null, active: true }),
            });
            expect(secondRead).toEqual(adminRead);

            const channels = { email: true, whatsapp: false };
            const preview = buildReminderPreview({
              businessDate: BUSINESS_DATE,
              channels,
              portalOriginAvailable: true,
              truncated: adminRead.truncated,
              candidates: [...adminRead.annual, ...adminRead.subscriptions],
            });

            const fixtureRows = preview.rows.filter((row) => fixtureCompanyIds.has(row.companyId));
            const rowFor = (referenceId: string) =>
              fixtureRows.find((row) => row.referenceId === referenceId)!;

            // Linked contact resolves to email, exactly as the sweep would.
            expect(rowFor(CASE_A)).toMatchObject({
              status: "eligible",
              channel: "email",
              milestone: "1_month",
              reviewTarget: null,
            });
            // No primary contact is a skip, and it is skipped at the same gate
            // the sweep uses, with the contact editor offered as the fix.
            expect(rowFor(CASE_B)).toMatchObject({
              status: "skipped",
              reason: "no_primary_contact",
              reviewTarget: "contacts",
            });
            // legacy_hold is review work: never eligible, never counted as a send.
            expect(rowFor(SUB_HELD)).toMatchObject({
              status: "requires_review",
              review: "legacy_hold",
              reviewTarget: "service-subscriptions",
            });
            expect(
              fixtureRows.some((row) => row.referenceId === SUB_HELD && row.status === "eligible"),
            ).toBe(false);
            // A renewal with no recorded period is eligible ("would queue").
            expect(rowFor(SUB_ELIGIBLE)).toMatchObject({
              status: "eligible",
              milestone: "1_month",
            });

            // Counts are derived from the rows, and no address reaches the payload.
            expect(preview.counts.total).toBe(preview.rows.length);
            expect(preview.counts.eligible).toBe(
              preview.rows.filter((row) => row.status === "eligible").length,
            );
            expect(JSON.stringify(preview)).not.toContain(CONTACT_EMAIL);
            expect(JSON.stringify(preview)).not.toContain(CONTACT_SUB_EMAIL);

            // The whole point: reading the preview changes nothing, including
            // the period rows it interprets.
            const tableCounts = async () => {
              const [row] = await tx<
                {
                  reminder_events: number;
                  outbox: number;
                  timeline: number;
                  periods: number;
                }[]
              >`
                select
                  (select count(*)::int from annual_return_reminder_events) as reminder_events,
                  (select count(*)::int from notification_outbox) as outbox,
                  (select count(*)::int from timeline_events) as timeline,
                  (select count(*)::int from service_subscription_reminder_periods) as periods
              `;
              return row;
            };
            const before = await tableCounts();
            await repository.loadCandidates({
              businessDate: BUSINESS_DATE,
              scope: scopeFor({ id: ADMIN, role: "Admin", teamId: null, active: true }),
            });
            buildReminderPreview({
              businessDate: BUSINESS_DATE,
              channels,
              portalOriginAvailable: true,
              truncated: adminRead.truncated,
              candidates: [...adminRead.annual, ...adminRead.subscriptions],
            });
            expect(await tableCounts()).toEqual(before);
          } finally {
            await repository.close();
          }

          // Roll back the fixtures and prove the transaction closed cleanly.
          throw new Error(ROLLBACK);
        }),
      ).rejects.toThrow(ROLLBACK);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
