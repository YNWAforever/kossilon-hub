import { afterAll, describe, expect, it } from "vitest";
import type postgres from "postgres";
import { createSqlClient } from "@/server/db/client";
import { readPortfolio } from "./portfolio-repository";
import { readManagementReport, reportAccess } from "./reports/report-repository";
import type { ReportKind } from "./reports/report";
import { readFollowUp, recordFollowUp } from "./follow-up-repository";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { PortfolioQuery } from "./portfolio";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url, { max: 1 }) : null;
const team = "10000000-0000-0000-0000-000000000001",
  owner = "20000000-0000-0000-0000-000000000001";
const admin: AuthenticatedActor = {
  authUserId: "fixture",
  userId: owner,
  teamId: team,
  active: true,
  role: "Admin",
};
const now = new Date("2026-12-12T16:00:00Z");
type Tx = postgres.TransactionSql;
const query = (tx: Tx, params: Partial<PortfolioQuery> = {}, actor = admin, date = now) =>
  readPortfolio(tx, actor, { filter: "overview", q: "C1Trial", page: 1, ...params }, date);
async function fixture(run: (tx: Tx) => Promise<void>) {
  const rollback = new Error("Discard fictional records");
  try {
    await sql!.begin(async (tx) => {
      await run(tx);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
    return;
  }
  throw new Error("Fixture did not roll back");
}
async function company(tx: Tx, name = "A", teamId = team, ownerId = owner) {
  const id = crypto.randomUUID();
  await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
   values(${id},${"C1Trial " + name},${id},${id},'2020-01-01','2026-01-01','Sample','Sample',${ownerId},${teamId})`;
  return id;
}
async function filing(tx: Tx, companyId: string, year = 2026, due = "2026-12-12", actor = owner) {
  const id = crypto.randomUUID();
  await tx`insert into annual_return_cases(id,company_id,return_year,made_up_date,filing_due_date,current_status,owner_id,created_at,updated_at)
   values(${id},${companyId},${year},'2026-11-01',${due},'Documents pending',${actor},'2026-12-06T15:59:00Z','2026-12-06T15:59:00Z')`;
  return id;
}
async function snapshot(tx: Tx) {
  return tx`select (select count(*) from notification_outbox) as outbox,
 (select count(*) from timeline_events) as events,(select count(*) from company_contacts) as contacts,
 (select count(*) from companies where reminder_activation_id is not null) as enabled,
 (select count(*) from annual_return_reminder_events) as milestones,
 (select count(*) from service_subscription_reminder_periods) as periods`;
}
describe.skipIf(!url)("portfolio read", () => {
  it("reports full scoped data without writing, leaking notes or inferring collections from payment status", async () => {
    await fixture(async (tx) => {
      const other = crypto.randomUUID(),
        uid = crypto.randomUUID();
      await tx`insert into teams(id,name) values(${other},${other})`;
      await tx`insert into users(id,name,email,role,team_id) values(${uid},'M',${uid + "@example.test"},'Manager',${team})`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id) values(${uid},${uid},'Manager',${team})`;
      const manager = {
        userId: uid,
        authUserId: uid,
        teamId: team,
        role: "Manager" as const,
        active: true,
      };
      const [identity] = await tx`select auth_user_id from staff_profiles where user_id=${owner}`;
      const boss = { ...admin, authUserId: identity.auth_user_id };
      const a = await company(tx, "Report"),
        b = await company(tx, "Outside", other),
        f = await company(tx, "Fixture");
      const work = await filing(tx, a, 2026, "2026-12-19");
      await filing(tx, a, 2027, "2026-12-20");
      const old = await filing(tx, a, 2025, "2026-12-01");
      await tx`update annual_return_cases set current_status='Completed',completed_at='2026-12-05T03:00Z' where id=${old}`;
      await filing(tx, b);
      await filing(tx, f);
      await tx`update companies set data_origin='fixture' where id=${f}`;
      await tx`insert into service_subscriptions(company_id,service_type,fee,renewal_date) values (${a},'secretary',125,'2026-12-17'),(${b},'secretary',500,'2026-12-15')`;
      await tx`insert into payments(company_id,case_id,invoice_number,amount,status,due_date,paid_at) values(${a},${work},'PRIVATE-INVOICE',450,'Payment received','2026-12-10',now()),(${a},${old},'UNISSUED',999,'Not invoiced','2026-12-11',null)`;
      await recordFollowUp(tx, manager, {
        source: { kind: "filing", id: work, companyId: a },
        revision: 0,
        expectedTeamId: team,
        action: "start",
        due: "2026-12-11",
        note: "PRIVATE-NOTE",
        assigneeId: uid,
      });
      const before = await snapshot(tx);
      const read = (kind: ReportKind, actor: AuthenticatedActor = manager) =>
        readManagementReport(tx, actor, { kind, q: "C1Trial" }, now);
      const weekly = await read("weekly");
      expect(weekly.rows).toHaveLength(2);
      expect(weekly.rows[0]).toContain("2026-12-19");
      expect(weekly.rows[1]).toContain("2026-12-20");
      expect((await read("weekly", boss)).rows).toHaveLength(3);
      const monthly = await read("monthly");
      expect(monthly.rows).toHaveLength(3);
      expect(monthly.rows.flat()).toContain("已完成");
      const workload = await read("workload");
      expect(workload.rows.some((r) => r.includes(3))).toBe(true);
      expect((await read("renewals")).rows).toHaveLength(1);
      const issues = await read("exceptions");
      expect(issues.rows).toHaveLength(3);
      expect(issues.rows.flat().join(" ")).toContain("2026-12-11");
      const payments = await read("payments");
      expect(payments.rows).toEqual([["C1Trial Report", "2026", "2026-12-10", 450, 0, 450]]);
      const output = JSON.stringify([
        weekly,
        monthly,
        workload,
        issues,
        payments,
        await read("renewals"),
      ]);
      expect(output).not.toMatch(
        /PRIVATE-|UNISSUED|Outside|Fixture|@example|storage_url|companyId|assigneeId/,
      );
      expect(output).not.toContain(work);
      expect(await snapshot(tx)).toEqual(before);
      for (const invalid of [
        { ...manager, teamId: other },
        { ...manager, authUserId: "stale" },
        { ...manager, role: "Admin" as const },
        { ...manager, role: "Staff" as const },
      ])
        await expect(read("payments", invalid)).rejects.toThrow();
      const key = await reportAccess(tx, manager);
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      await tx`update staff_profiles set access_revision=access_revision+1 where user_id=${uid}`;
      expect(await reportAccess(tx, manager)).not.toBe(key);
      await expect(
        readManagementReport(tx, manager, { kind: "weekly", q: "C1Trial" }, now, key),
      ).rejects.toThrow();
      await tx`update staff_profiles set active=false where user_id=${uid}`;
      await expect(read("weekly")).rejects.toThrow();
    });
  });
  it("distinguishes namesakes in workload, without disclosing internal identifiers", async () => {
    await fixture(async (tx) => {
      const [profile] = await tx`select auth_user_id from staff_profiles where user_id=${owner}`;
      const ids = [crypto.randomUUID(), crypto.randomUUID()];
      for (const id of ids) {
        await tx`insert into users(id,name,email,role,team_id) values(${id},'陳欣',${id + "@example.test"},'Staff',${team})`;
        await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id) values(${id},${id},'Staff',${team})`;
        const companyId = await company(tx, "Namesake", team, id);
        await filing(tx, companyId, 2026, "2026-12-14", id);
      }
      const r = await readManagementReport(
        tx,
        { ...admin, authUserId: profile.auth_user_id },
        { kind: "workload", q: "C1Trial Namesake" },
        now,
      );
      expect(r.rows).toHaveLength(2);
      expect(new Set(r.rows.map((row) => row[0])).size).toBe(2);
      for (const id of ids) expect(JSON.stringify(r)).not.toContain(id);
    });
  });
  afterAll(async () => sql?.end());
  it("groups nearest deadlines, surfaces later issues, distinguishes review, missing and rejected, and writes nothing", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        first = await filing(tx, id),
        later = await filing(tx, id, 2027, "2027-01-02");
      await tx`insert into annual_return_checklist_items(case_id,item_label,required,status,due_date,updated_at)
        values(${first},'Signed NAR1 form',true,'Missing','2026-12-01','2026-12-06T13:00Z'),
        (${first},'Ignore optional',false,'Rejected','2026-12-01','2026-12-06T13:00Z'),
        (${later},'Resolution',true,'Rejected','2027-01-01',now()),
        (${later},'Proof',true,'Received','2027-01-01',now())`;
      await tx`insert into timeline_events(company_id,case_id,actor_type,event_type,description,created_at)
     values(${id},${first},'system','annual_return_reminder_skipped','automatic skip','2026-12-12T16:01Z')`;
      const before = await snapshot(tx);
      const page = await query(tx);
      expect(page.businessDate).toBe("2026-12-13");
      expect(page.total).toBe(1);
      expect(page.counts).toMatchObject({
        overview: 1,
        all: 2,
        exceptions: 2,
        overdue: 1,
        stalled: 1,
        missing: 1,
        rejected: 1,
        // "Received" without any file or scan lineage is not safe for review.
        review: 0,
        scanBlocked: 1,
        contact: 2,
        paused: 2,
      });
      expect(page.rows[0]).toMatchObject({
        id: first,
        companyId: id,
        companyItems: 2,
        daysRemaining: -1,
        paused: true,
        firstDocument: "已簽署的 NAR1 周年申報表",
        documentCount: 1,
        ready: false,
      });
      expect(page.rows[0].issues).toContain("stalled");
      expect(page.rows[0].issues).not.toContain("rejected");
      const rejected = await query(tx, { filter: "rejected" });
      expect(rejected.rows.map((x) => x.id)).toEqual([later]);
      expect(rejected.rows[0].issues).toEqual(expect.arrayContaining(["scanBlocked", "rejected"]));
      expect((await query(tx, { companyId: id, filter: "all" })).rows.map((x) => x.id)).toEqual([
        first,
        later,
      ]);
      expect(
        (await query(tx, { filter: "overdue" }, admin, new Date(now.valueOf() - 1))).total,
      ).toBe(0);
      expect(await snapshot(tx)).toEqual(before);
      await tx`insert into case_notes(case_id,author_id,body,created_at,updated_at) values(${first},${owner},'private note','2026-12-06T16:00Z','2026-12-06T16:00Z')`;
      expect((await query(tx, { filter: "stalled" })).total).toBe(0);
    });
  });
  it("keeps inactive owners visible and excludes fixtures, historical, closed, locked, and out-of-scope work", async () => {
    await fixture(async (tx) => {
      const staff = crypto.randomUUID(),
        inactive = crypto.randomUUID(),
        otherTeam = crypto.randomUUID();
      await tx`insert into teams(id,name) values(${otherTeam},${otherTeam})`;
      await tx`insert into users(id,name,email,role,team_id,active) values
      (${staff},'Reviewer','c1-reviewer@example.test','Staff',${team},true),
      (${inactive},'Former staff','c1-gone@example.test','Staff',${team},false)`;
      const id = await company(tx),
        one = await filing(tx, id, 2026, "2026-12-15", inactive);
      await tx`update annual_return_cases set reviewer_id=${staff} where id=${one}`;
      await filing(tx, id, 2027);
      const hist = await filing(tx, id, 2025),
        closed = await filing(tx, id, 2024),
        locked = await filing(tx, id, 2023);
      await tx`update annual_return_cases set import_origin='historical' where id=${hist}`;
      await tx`update annual_return_cases set current_status='Filed' where id=${closed}`;
      await tx`update annual_return_cases set locked_at=now() where id=${locked}`;
      const other = await company(tx, "Other", otherTeam);
      await filing(tx, other, 2026, "2026-12-28", staff);
      for (const origin of ["fixture", "historical"]) {
        const ignored = await company(tx, origin);
        await tx`update companies set data_origin=${origin} where id=${ignored}`;
        await filing(tx, ignored);
      }
      const viewer: AuthenticatedActor = { ...admin, userId: staff, role: "Staff" };
      expect((await query(tx, { filter: "all" })).total).toBe(3);
      expect((await query(tx, { filter: "all" }, { ...admin, role: "Manager" })).total).toBe(2);
      const visible = await query(tx, { filter: "unassigned" }, viewer);
      expect(visible.rows.map((r) => r.id)).toEqual([one]);
      expect(visible.counts.all).toBe(1);
      expect(visible.rows[0].ownerName).toBeNull();
      expect((await query(tx, { companyId: other }, viewer)).counts.all).toBe(0);
      for (const actor of [
        { ...admin, role: "Client" as const },
        { ...admin, active: false },
        { ...viewer, teamId: null },
      ]) {
        await expect(query(tx, {}, actor)).rejects.toThrow(/Forbidden/);
      }
    });
  });
  it("keeps cancelled items scoped to the right case or renewal period even when the payload is gone", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        first = await filing(tx, id);
      await filing(tx, id, 2027, "2026-12-20");
      const renewal = crypto.randomUUID(),
        outbox = crypto.randomUUID();
      await tx`insert into service_subscriptions(id,company_id,service_type,fee,renewal_date)
      values(${renewal},${id},'secretary',100,'2026-12-10')`;
      await tx`insert into notification_outbox(id,company_id,channel,notification_type,idempotency_key,status,redacted_at)
      values(${outbox},${id},'email','annual_return_reminder_1_week',${outbox},'cancelled',now())`;
      await tx`insert into timeline_events(company_id,case_id,actor_type,event_type,description,metadata)
      values(${id},${first},'system','annual_return_reminder_queued','Test',${tx.json({ outboxId: outbox })})`;
      const cancelled = async (
        date: string,
      ) => tx`insert into notification_outbox(company_id,channel,notification_type,idempotency_key,status,recipient,payload)
      values(${id},'email','service_subscription_reminder_1_week',${"service-subscription-reminder:" + renewal + ":" + date + ":1_week:email:a@example.test"},'cancelled','a@example.test',${tx.json({ subscriptionId: renewal, renewalDate: date, milestone: "1_week" })})`;
      await cancelled("2025-12-10");
      expect((await query(tx, { filter: "cancelled" })).rows.map((r) => r.id)).toEqual([first]);
      await cancelled("2026-12-10");
      const page = await query(tx, { filter: "cancelled" });
      expect(page.rows.map((r) => r.id)).toEqual([renewal, first]);
      expect(page.rows[0].kind).toBe("renewal");
      expect(JSON.stringify(page)).not.toContain("@");
      expect(JSON.stringify(page)).not.toContain(outbox);
    });
  });
  it("tracks quarantine without exposing object metadata, invalid addresses, or an invented deadline", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        caseId = await filing(tx, id),
        empty = await company(tx, "Empty");
      await tx`insert into company_contacts(company_id,name,role,email,is_primary) values(${id},'Fake','Director','broken-address',true)`;
      await tx`insert into document_upload_intents(company_id,case_id,requested_by_auth_user_id,category,file_name,content_type,expected_size_bytes,checksum_sha256,object_key,status,expires_at)
      values(${id},${caseId},'example','annual_return','private.pdf','application/pdf',20,repeat('a',64),'private-key','quarantined',now()+interval '1 day')`;
      const page = await query(tx, { filter: "quarantine" });
      expect(page.rows.map((r) => r.id)).toEqual([caseId]);
      expect(page.rows[0].issues).toContain("contact");
      expect(JSON.stringify(page)).not.toMatch(/private|broken-address/);
      expect((await query(tx)).rows.at(-1)).toMatchObject({
        companyId: empty,
        kind: "company",
        dueDate: null,
        daysRemaining: null,
        ready: false,
      });
      const document = crypto.randomUUID(),
        replacement = crypto.randomUUID();
      await tx`insert into documents(id,company_id,case_id,file_type,file_name,storage_url,upload_source)
      values(${document},${id},${caseId},'Other','private.pdf','new-location','staff')`;
      await tx`update document_upload_intents set document_id=${document} where company_id=${id}`;
      await tx`insert into document_versions(id,document_id,version_number,file_name,storage_url)
      values(${replacement},${document},2,'private.pdf','new-location')`;
      await tx`insert into document_versions(document_id,version_number,file_name,storage_url,intent_id,superseded_by_version_id,superseded_at)
      select ${document},1,'private.pdf',object_key,id,${replacement},now() from document_upload_intents where company_id=${id}`;
      expect((await query(tx, { filter: "quarantine" })).total).toBe(0);
    });
  });
  it("scopes manager workload and month completions to the Hong Kong calendar", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        other = crypto.randomUUID();
      await tx`insert into teams(id,name) values(${other},${other})`;
      const outside = await company(tx, "Outside", other);
      const recent = await filing(tx, id, 2025),
        old = await filing(tx, id, 2024),
        hidden = await filing(tx, outside);
      await tx`update annual_return_cases set current_status='Completed',completed_at='2026-11-30T16:00Z' where id in (${recent},${hidden})`;
      await tx`update annual_return_cases set current_status='Completed',completed_at='2026-11-30T15:59Z' where id=${old}`;
      const open = await filing(tx, id);
      const manager = { ...admin, role: "Manager" as const };
      const p = await query(tx, { filter: "completed" }, manager);
      expect(p.counts).toMatchObject({ completed: 1, overview: 1, all: 1, overdue: 1 });
      expect(p.rows).toMatchObject([{ id: recent, completedOn: "2026-12-01", issues: [] }]);
      expect(p.workload).toMatchObject([{ ownerId: owner, total: 1, overdue: 1 }]);
      expect(
        (await query(tx, { filter: "all", ownerId: owner }, manager)).rows.map((r) => r.id),
      ).toEqual([open]);
      await filing(tx, id, 2027, "2027-01-12");
      const workloadPastDue = await query(tx, { filter: "overdue", ownerId: owner }, manager);
      expect(workloadPastDue.total).toBe(1);
      expect(workloadPastDue.rows.map((r) => r.id)).toEqual([open]);
      expect(workloadPastDue.workload).toMatchObject([{ ownerId: owner, total: 2, overdue: 1 }]);
      expect((await query(tx, { filter: "completed" })).total).toBe(2);
      const staff = { ...admin, role: "Staff" as const };
      expect((await query(tx, {}, staff)).workload).toBeUndefined();
      await expect(query(tx, { filter: "completed" }, staff)).rejects.toThrow(/Forbidden/);
      await expect(query(tx, { ownerId: owner, filter: "all" }, staff)).rejects.toThrow(
        /Forbidden/,
      );
    });
  });
  it("tracks internal work without mutating filings, notifications, contacts or assignments", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        filingId = await filing(tx, id);
      const source = { kind: "filing" as const, id: filingId, companyId: id };
      const makeActor = async (role: "Staff" | "Manager", teamId = team) => {
        const uid = crypto.randomUUID();
        await tx`insert into users(id,name,email,role,team_id) values(${uid},${role},${uid + "@example.test"},${role},${teamId})`;
        await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id) values(${uid},${uid},${role},${teamId})`;
        return { userId: uid, authUserId: uid, role, teamId, active: true };
      };
      const worker = await makeActor("Staff"),
        lead = await makeActor("Manager"),
        stranger = await makeActor("Staff");
      const outside = crypto.randomUUID();
      await tx`insert into teams(id,name) values(${outside},${outside})`;
      const otherManager = await makeActor("Manager", outside);
      await tx`update annual_return_cases set reviewer_id=${worker.userId} where id=${filingId}`;
      const before = await snapshot(tx);
      const initial = await readFollowUp(tx, lead, source);
      expect(initial.current).toBeNull();
      expect(initial.people.some((p) => p.id === worker.userId)).toBe(true);
      expect(initial.people.some((p) => p.id === stranger.userId)).toBe(false);
      const start = {
        source,
        expectedTeamId: team,
        revision: 0,
        action: "start" as const,
        assigneeId: worker.userId,
        note: "Internal only",
        due: "2026-12-10",
      };
      for (const bad of [
        otherManager,
        stranger,
        { ...lead, authUserId: "stale" },
        { ...lead, role: "Admin" as const },
      ]) {
        await expect(readFollowUp(tx, bad, source)).rejects.toThrow();
        await expect(recordFollowUp(tx, bad, start)).rejects.toThrow();
      }
      await expect(
        recordFollowUp(tx, lead, { ...start, assigneeId: stranger.userId }),
      ).rejects.toThrow();
      await recordFollowUp(tx, lead, start);
      await expect(recordFollowUp(tx, lead, start)).rejects.toThrow();
      await expect(
        recordFollowUp(tx, lead, {
          source,
          expectedTeamId: team,
          action: "acknowledge",
          revision: 1,
        }),
      ).rejects.toThrow();
      const pending = await query(tx, { filter: "handover" }, worker);
      expect(pending.rows[0].followUp).toMatchObject({
        status: "open",
        pending: true,
        due: start.due,
      });
      expect(pending.counts).toMatchObject({ followUp: 1, followUpDue: 1, mine: 1, handover: 1 });
      expect(JSON.stringify(pending)).not.toContain("Internal only");
      expect((await query(tx, { filter: "handover" }, stranger)).total).toBe(0);
      await recordFollowUp(tx, worker, {
        source,
        expectedTeamId: team,
        action: "acknowledge",
        revision: 1,
      });
      await recordFollowUp(tx, worker, {
        source,
        expectedTeamId: team,
        action: "block",
        revision: 2,
        note: "Waiting",
      });
      expect((await query(tx, { filter: "blocked" }, lead)).total).toBe(1);
      await recordFollowUp(tx, worker, {
        source,
        expectedTeamId: team,
        action: "resume",
        revision: 3,
        note: "Received",
      });
      await recordFollowUp(tx, worker, {
        source,
        expectedTeamId: team,
        action: "requestReview",
        revision: 4,
        note: "Check",
      });
      expect((await query(tx, { filter: "supervisor" }, lead)).total).toBe(1);
      await expect(
        recordFollowUp(tx, worker, {
          source,
          expectedTeamId: team,
          action: "complete",
          revision: 5,
          note: "self",
        }),
      ).rejects.toThrow();
      // Losing the reviewer assignment must revoke their access and flag the
      // orphaned follow-up, without trapping a supervisor in the review state.
      await tx`update annual_return_cases set reviewer_id=null where id=${filingId}`;
      await expect(readFollowUp(tx, worker, source)).rejects.toThrow();
      const orphan = await query(tx, { filter: "supervisor" }, lead);
      expect(orphan.rows[0].followUp?.assignee).toBeNull();
      await recordFollowUp(tx, lead, {
        source,
        expectedTeamId: team,
        action: "complete",
        revision: 5,
        note: "Reviewed",
      });
      await tx`update annual_return_cases set reviewer_id=${worker.userId} where id=${filingId}`;
      const detail = await readFollowUp(tx, worker, source);
      expect(detail.current?.status).toBe("done");
      expect(detail.history.map((e) => e.action)).toEqual([
        "complete",
        "requestReview",
        "resume",
        "block",
        "acknowledge",
        "start",
      ]);
      expect((await query(tx, { filter: "followUp" }, lead)).total).toBe(0);
      expect(await snapshot(tx)).toEqual(before);
      expect(
        (await tx`select current_status,owner_id from annual_return_cases where id=${filingId}`)[0],
      ).toMatchObject({ current_status: "Documents pending", owner_id: owner });
      await tx`update staff_profiles set active=false where user_id=${worker.userId}`;
      await expect(readFollowUp(tx, worker, source)).rejects.toThrow();
      await tx`update annual_return_cases set locked_at=now() where id=${filingId}`;
      await expect(recordFollowUp(tx, lead, { ...start, revision: 6 })).rejects.toThrow();
    });
  });
  it("separates renewal periods and falls back safely before the follow-up rollout", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        renewal = crypto.randomUUID();
      await tx`insert into service_subscriptions(id,company_id,service_type,fee,renewal_date) values(${renewal},${id},'secretary',100,'2026-12-10')`;
      const [identity] = await tx`select auth_user_id from staff_profiles where user_id=${owner}`;
      const person = { ...admin, authUserId: identity.auth_user_id };
      const source = { kind: "renewal" as const, id: renewal, companyId: id, period: "2026-12-10" };
      const input = {
        source,
        expectedTeamId: team,
        action: "start" as const,
        assigneeId: owner,
        revision: 0,
        due: "2026-12-10",
        note: "Review later",
      };
      await recordFollowUp(tx, person, input);
      await tx`update service_subscriptions set renewal_date='2027-12-10' where id=${renewal}`;
      expect((await query(tx, { filter: "followUp" })).total).toBe(0);
      await expect(readFollowUp(tx, person, source)).rejects.toThrow();
      expect(
        (await readFollowUp(tx, person, { ...source, period: "2027-12-10" })).history,
      ).toHaveLength(0);
      await tx`delete from schema_migrations where id='0088_portfolio_follow_ups.sql'`;
      expect((await query(tx)).followUpsEnabled).toBe(false);
      await expect(query(tx, { filter: "followUp" })).rejects.toThrow();
      await expect(
        recordFollowUp(tx, person, { ...input, source: { ...source, period: "2027-12-10" } }),
      ).rejects.toThrow();
    });
  });
  it("uses the team seen by an admin as a concurrency guard even before the first event", async () => {
    await fixture(async (tx) => {
      const id = await company(tx),
        teamB = crypto.randomUUID();
      const source = { kind: "company" as const, id, companyId: id };
      const [identity] = await tx`select auth_user_id from staff_profiles where user_id=${owner}`;
      const person = { ...admin, authUserId: identity.auth_user_id };
      await tx`insert into teams(id,name) values(${teamB},${teamB})`;
      const original = await readFollowUp(tx, person, source);
      expect(original.teamId).toBe(team);
      const first = {
        source,
        expectedTeamId: team,
        revision: 0,
        action: "start" as const,
        assigneeId: owner,
        due: "2027-02-14",
        note: "company follow-up",
      };
      await tx`update companies set assigned_team_id=${teamB} where id=${id}`;
      await expect(recordFollowUp(tx, person, first)).rejects.toThrow();
      await recordFollowUp(tx, person, { ...first, expectedTeamId: teamB });
      await expect(
        recordFollowUp(tx, person, {
          source,
          expectedTeamId: team,
          revision: 1,
          action: "complete",
          note: "stale",
        }),
      ).rejects.toThrow();
      expect((await readFollowUp(tx, person, source)).history).toHaveLength(1);
      await tx`alter table schema_migrations rename to ledger_temporarily_absent`;
      expect((await query(tx)).followUpsEnabled).toBe(false);
    });
  });
  it("can run inside a read-only transaction using the production connection path", async () => {
    await sql!.begin("read only", async (tx) => {
      const empty = await query(tx, { q: "no-visible-company-" + crypto.randomUUID() });
      expect(empty.total).toBe(0);
      expect(empty.rows).toEqual([]);
      expect(Object.values(empty.counts).every((n) => n === 0)).toBe(true);
    });
  });
  it("paginates 100 companies without hiding totals, escaping wildcard searches and keeping paused separate", async () => {
    await fixture(async (tx) => {
      await tx`insert into companies(company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
      select 'C1Trial '||n,'C1cr'||n,'C1br'||n,'2020-01-01','2026-01-01','Sample','Sample',${owner}::uuid,${team}::uuid from generate_series(1,100)n`;
      await tx`insert into company_contacts(company_id,name,role,email,is_primary) select id,'Test','Director','example@example.test',true from companies where cr_number like 'C1cr%'`;
      await tx`insert into annual_return_cases(company_id,return_year,made_up_date,filing_due_date,current_status,owner_id)
      select id,2026,'2026-11-01','2027-04-01','Upcoming',${owner}::uuid from companies where cr_number like 'C1cr%'`;
      const a = await query(tx),
        b = await query(tx, { page: 2 });
      expect(a.counts).toMatchObject({ overview: 100, paused: 100, contact: 0, exceptions: 0 });
      expect(a.rows).toHaveLength(50);
      const [profile] = await tx`select auth_user_id from staff_profiles where user_id=${owner}`;
      const report = await readManagementReport(
        tx,
        { ...admin, authUserId: profile.auth_user_id },
        { kind: "monthly", q: "C1Trial" },
        new Date("2027-04-01T10:00Z"),
      );
      expect(report.rows).toHaveLength(100);
      expect(report.rows.at(-1)?.[0]).toMatch(/^C1Trial/);
      expect(a.workload?.[0].total).toBe(100);
      expect(new Set([...a.rows, ...b.rows].map((r) => r.id)).size).toBe(100);
      expect(JSON.stringify(a)).not.toContain("@");
      expect(await query(tx, { page: 3 })).toMatchObject({ total: 100, rows: [] });
      expect((await query(tx, { q: "C1Trial %" })).total).toBe(0);
      expect((await query(tx, { q: "C1cr100" })).total).toBe(1);
      expect((await query(tx, { filter: "exceptions" })).total).toBe(0);
    });
  });
});
