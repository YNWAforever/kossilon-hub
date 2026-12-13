import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";
import { createSqlClient } from "@/server/db/client";
import { createAnnualReturnRepository } from "@/features/annual-return/repository";
import { createServiceSubscriptionRepository } from "@/features/service-subscriptions/repository";
import { createNotificationOutboxRepository } from "@/features/notifications/outbox";
import { createReminderPreviewRepository } from "@/features/operations/reminder-preview-repository";
import { buildReminderPreview } from "@/features/operations/reminder-preview";
import { createPortfolioRepository } from "./repository";
import { readContactRows } from "./contact-import";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url, { max: 2 }) : null;
const day = "2026-12-13";
const channels = { email: true, whatsapp: false };
const admin = {
  role: "Admin" as const,
  active: true,
  userId: "20000000-0000-0000-0000-000000000001",
  authUserId: "neon-auth-staff-amy.chan@kossilon.hk",
  teamId: "10000000-0000-0000-0000-000000000001",
};
const options = { channels, businessDate: day, portalOrigin: "https://trial.example.test" };
type Tx = postgres.TransactionSql;

async function fixture(test: (tx: Tx, id: string, filing: string) => Promise<void>) {
  const rollback = new Error("discard portfolio fixture");
  await expect(
    sql!.begin(async (tx) => {
      const id = crypto.randomUUID(),
        filing = crypto.randomUUID();
      const owner = "20000000-0000-0000-0000-000000000001";
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
      values(${id},'Trial company','F0867123','89067123','2020-01-01','2026-01-01','Test','Test',${owner},'10000000-0000-0000-0000-000000000001')`;
      await tx`insert into annual_return_cases(id,company_id,return_year,made_up_date,filing_due_date,current_status,owner_id)
      values(${filing},${id},2026,'2026-11-01','2026-12-18','Documents pending',${owner})`;
      await tx`insert into annual_return_checklist_items(case_id,item_label,required,status,due_date)
      values(${filing},'Signed NAR1',true,'Missing','2026-12-18')`;
      await tx`insert into service_subscriptions(company_id,service_type,fee,renewal_date)
      values(${id},'secretary',100,'2026-12-18')`;
      vi.stubEnv("APP_BASE_URL", "https://trial.example.test");
      await test(tx, id, filing);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}
async function contact(tx: Tx, id: string) {
  await tx`insert into company_contacts(company_id,name,role,email,is_primary)
    values(${id},'Test Owner','Director','owner@example.test',true)`;
}
async function sweep(tx: Tx) {
  await createAnnualReturnRepository({ sql: tx, reminderChannels: channels }).evaluateReminders(
    day,
  );
  await createServiceSubscriptionRepository({
    sql: tx,
    reminderChannels: channels,
  }).evaluateReminders(day);
}
async function decisions(tx: Tx, id: string) {
  const { annual, subscriptions } = await createReminderPreviewRepository({
    sql: tx,
  }).loadCandidates({
    businessDate: day,
    scope: { annualFilters: { companyIds: [id] }, companyTeamId: null },
  });
  return buildReminderPreview({
    businessDate: day,
    channels,
    portalOriginAvailable: true,
    candidates: [...annual, ...subscriptions].filter((x) => x.companyId === id),
  }).rows;
}
describe.skipIf(!url)("portfolio safety", () => {
  afterAll(async () => sql?.end());
  afterEach(() => vi.unstubAllEnvs());
  it("holds duplicate, invalid, unmapped and existing contacts and only adds approved primary rows paused", async () => {
    await fixture(async (tx, id) => {
      const repo = createPortfolioRepository(tx);
      const rows = await readContactRows({
        paste:
          "CR\tName\tRole\tEmail\nf 0867123\tCarmen\tDirector\tc@example.test\nF0867998\tA\tB\ta@example.test\nF0867999\tA\tB\ta@example.test\nF0867999\tC\tD\tbad\n123\tA\tB\ta@example.test",
      });
      const preview = await repo.previewContacts(admin, rows);
      expect(preview.items.map((i) => i.status)).toEqual([
        "ready",
        "unmapped",
        "duplicate",
        "duplicate",
        "invalid",
      ]);
      expect(await tx`select id from company_contacts where company_id=${id}`).toHaveLength(0);
      await expect(repo.applyContacts(admin, rows, [2, 3], preview.token)).rejects.toThrow();
      await expect(repo.applyContacts(admin, rows, [2, 2], preview.token)).rejects.toThrow();
      await expect(
        repo.applyContacts({ ...admin, role: "Manager" }, rows, [2], preview.token),
      ).rejects.toThrow(/Forbidden/);
      await expect(
        repo.applyContacts(
          admin,
          [{ ...rows[0], email: "other@example.test" }, ...rows.slice(1)],
          [2],
          preview.token,
        ),
      ).rejects.toThrow(/預覽/);
      const applied = await repo.applyContacts(admin, rows, [2], preview.token);
      expect(applied).toEqual([{ companyId: id, companyName: "Trial company" }]);
      await expect(repo.applyContacts(admin, rows, [2], preview.token)).rejects.toThrow(/預覽/);
      expect((await repo.previewContacts(admin, rows)).items[0].status).toBe("existing");
      expect(
        await tx`select email,is_primary from company_contacts where company_id=${id}`,
      ).toEqual([{ email: "c@example.test", is_primary: true }]);
      const audit =
        await tx`select actor_id,metadata from timeline_events where company_id=${id} and event_type='portfolio_contact_imported'`;
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_id).toBe(admin.userId);
      expect(JSON.stringify(audit)).not.toContain("@");
      await sweep(tx);
      expect(await tx`select id from notification_outbox where company_id=${id}`).toHaveLength(0);
    });
  });
  it("refuses a changed mapping, secondary address collision, historical or inactive company", async () => {
    await fixture(async (tx, id) => {
      const repo = createPortfolioRepository(tx);
      const rows = await readContactRows({
        paste: "CR\tName\tRole\tEmail\nF0867123\tCarmen\tDirector\tc@example.test",
      });
      const preview = await repo.previewContacts(admin, rows);
      await tx`update companies set company_name='New name' where id=${id}`;
      await expect(repo.applyContacts(admin, rows, [2], preview.token)).rejects.toThrow(/預覽/);
      await tx`insert into company_contacts(company_id,name,role,email,is_primary) values(${id},'CC','Staff','C@example.test',false)`;
      expect((await repo.previewContacts(admin, rows)).items[0].status).toBe("existing");
      await tx`update companies set status='inactive' where id=${id}`;
      expect((await repo.previewContacts(admin, rows)).items[0].status).toBe("unavailable");
      await tx`update companies set status='active',data_origin='historical' where id=${id}`;
      expect((await repo.previewContacts(admin, rows)).items[0].status).toBe("unavailable");
    });
  });
  it("requires the current admin, rejects stale contact or filing previews and activates only one company", async () => {
    await fixture(async (tx, id, filing) => {
      const repo = createPortfolioRepository(tx);
      await contact(tx, id);
      const before = await repo.previewActivation(admin, id, options);
      expect(before).toMatchObject({
        active: false,
        recipient: "owner@example.test",
        annual: 1,
        renewals: 1,
        blocked: null,
      });
      expect(await tx`select id from notification_outbox where company_id=${id}`).toHaveLength(0);
      await tx`update company_contacts set email='review@example.test' where company_id=${id}`;
      await expect(repo.activate(admin, id, before.token, options)).rejects.toThrow(/預覽/);
      const next = await repo.previewActivation(admin, id, options);
      await tx`update annual_return_cases set filing_due_date=filing_due_date+1 where id=${filing}`;
      await expect(repo.activate(admin, id, next.token, options)).rejects.toThrow(/預覽/);
      const fresh = await repo.previewActivation(admin, id, options);
      await expect(
        repo.activate({ ...admin, role: "Staff" }, id, fresh.token, options),
      ).rejects.toThrow(/Forbidden/);
      await expect(
        repo.activate({ ...admin, authUserId: "unverified" }, id, fresh.token, options),
      ).rejects.toThrow(/Forbidden/);
      await repo.activate(admin, id, fresh.token, options);
      await expect(repo.activate(admin, id, fresh.token, options)).rejects.toThrow(/預覽/);
      expect((await decisions(tx, id)).map((r) => r.status)).toEqual(["eligible", "eligible"]);
      const audit =
        await tx`select actor_id,created_at,metadata from timeline_events where company_id=${id} and event_type='company_reminders_activated'`;
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_id).toBe(admin.userId);
      expect(audit[0].created_at).toBeTruthy();
      expect(JSON.stringify(audit)).not.toContain("review@example.test");
      await sweep(tx);
      expect(
        await tx`select id from notification_outbox where company_id=${id} and status='pending'`,
      ).toHaveLength(2);
      await repo.pause(admin, id);
      expect(
        await tx`select id from notification_outbox where company_id=${id} and status='cancelled'`,
      ).toHaveLength(2);
      await expect(repo.activate(admin, id, fresh.token, options)).rejects.toThrow(/預覽/);
      await sweep(tx);
      expect(
        await tx`select id from notification_outbox where company_id=${id} and status='pending'`,
      ).toHaveLength(0);
    });
  });

  it("blocks activation with no contact, no configured email or an unavailable portal", async () => {
    await fixture(async (tx, id) => {
      const repo = createPortfolioRepository(tx);
      const empty = await repo.previewActivation(admin, id, options);
      expect(empty.blocked).toBeTruthy();
      await expect(repo.activate(admin, id, empty.token, options)).rejects.toThrow();
      await contact(tx, id);
      for (const input of [
        { ...options, portalOrigin: null },
        { ...options, channels: { email: false, whatsapp: false } },
      ]) {
        const preview = await repo.previewActivation(admin, id, input);
        expect(preview.blocked).toBeTruthy();
        await expect(repo.activate(admin, id, preview.token, input)).rejects.toThrow();
      }
      expect((await decisions(tx, id)).every((r) => r.reason === "automation_paused")).toBe(true);
    });
  });

  it("imports a hundred companies paused and isolates replacement, demotion, deletion and secondary changes", async () => {
    await fixture(async (tx) => {
      await tx`insert into companies(company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
        select 'Portfolio '||n,'F'||(8700000+n)::text,(98700000+n)::text,'2020-01-01','2026-01-01','Test','Test',${admin.userId}::uuid,${admin.teamId}::uuid from generate_series(1,100) n`;
      const rows = await readContactRows({
        paste: [
          "CR\tName\tRole\tEmail",
          ...Array.from(
            { length: 100 },
            (_, i) => `F${8700001 + i}\tOwner ${i}\tDirector\towner${i}@example.test`,
          ),
        ].join("\n"),
      });
      const repo = createPortfolioRepository(tx);
      const preview = await repo.previewContacts(admin, rows);
      const applied = await repo.applyContacts(
        admin,
        rows,
        rows.map((r) => r.line),
        preview.token,
      );
      expect(applied).toHaveLength(100);
      const ids = applied.map((c) => c.companyId);
      const enabled = async () =>
        (
          await tx`select id from companies where id=any(${ids}::uuid[]) and reminder_activation_id is not null`
        ).map((c) => c.id);
      expect(await enabled()).toEqual([]);
      const [id, other] = ids;
      const enable = async (companyId: string) =>
        repo.activate(
          admin,
          companyId,
          (await repo.previewActivation(admin, companyId, options)).token,
          options,
        );
      await enable(id);
      expect(await enabled()).toEqual([id]);
      await enable(other);
      await tx`update company_contacts set name=name where company_id=${id}`;
      await tx`insert into company_contacts(company_id,name,role,email,is_primary) values(${id},'Other','Director','second@example.test',false)`;
      await tx`update company_contacts set name='New' where company_id=${id} and not is_primary`;
      expect(await enabled()).toHaveLength(2);
      await tx`update company_contacts set is_primary=false where company_id=${id} and is_primary`;
      expect(await enabled()).toEqual([other]);
      await tx`update company_contacts set is_primary=true where company_id=${id} and name='New'`;
      expect(await enabled()).toEqual([other]);
      await enable(id);
      await tx`delete from company_contacts where company_id=${id} and is_primary`;
      expect(await enabled()).toEqual([other]);
      await tx`update companies set status='inactive' where id=${other}`;
      await tx`update companies set status='active' where id=${other}`;
      expect(await enabled()).toEqual([]);
    });
  });

  it("a pause after claim fences dispatch and a previous authorization cannot revive on reactivation", async () => {
    await fixture(async (tx, id) => {
      await contact(tx, id);
      const repo = createPortfolioRepository(tx);
      const outbox = createNotificationOutboxRepository({ sql: tx });
      const activate = async () =>
        repo.activate(admin, id, (await repo.previewActivation(admin, id, options)).token, options);
      await activate();
      await sweep(tx);
      const now = new Date(Date.now() + 60000).toISOString();
      const claimed = (await outbox.claimDue(now, 100)).filter((row) => row.companyId === id);
      expect(claimed).toHaveLength(2);
      const [one, two] = claimed;
      expect(await outbox.markDispatchStarted(one.id, { attemptCount: one.attemptCount })).toBe(
        true,
      );
      await repo.pause(admin, id);
      expect(await outbox.markDispatchStarted(two.id, { attemptCount: two.attemptCount })).toBe(
        false,
      );
      const blocked = await repo.previewActivation(admin, id, options);
      expect(blocked.inFlight).toBe(1);
      expect(blocked.token).toBe("");
      await outbox.markRetry(one.id, {
        errorCode: "timeout",
        errorMessage: "try later",
        attemptCount: one.attemptCount,
        now,
      });
      expect((await tx`select status from notification_outbox where id=${one.id}`)[0].status).toBe(
        "cancelled",
      );
      await expect(repo.activate(admin, id, blocked.token, options)).rejects.toThrow(/預覽/);
      expect((await repo.previewActivation(admin, id, options)).cancelled).toBe(2);
      await activate();
      const later = new Date(Date.now() + 3600000).toISOString();
      expect((await outbox.claimDue(later, 100)).filter((n) => n.companyId === id)).toHaveLength(0);
    });
  });
  it("refuses approval and import while another session edits a related row", async () => {
    const id = crypto.randomUUID();
    const repo = createPortfolioRepository(sql!);
    await sql!`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
      values(${id},'Busy portfolio','F0867228','89067228','2020-01-01','2026-01-01','Test','Test',${admin.userId},${admin.teamId})`;
    try {
      await sql!`insert into company_contacts(company_id,name,role,email,is_primary) values(${id},'Secondary','Staff','second@example.test',false)`;
      const rows = await readContactRows({
        paste: "CR\tName\tRole\tEmail\nF0867228\tTest\tDirector\ttest@example.test",
      });
      const batch = await repo.previewContacts(admin, rows);
      await sql!.begin(async (tx) => {
        await tx`select id from company_contacts where company_id=${id} for update`;
        await expect(repo.applyContacts(admin, rows, [2], batch.token)).rejects.toMatchObject({
          code: "55P03",
        });
      });
      await repo.applyContacts(admin, rows, [2], batch.token);
      await sql!`insert into service_subscriptions(company_id,service_type,fee,renewal_date) values(${id},'secretary',100,'2026-12-18')`;
      const review = await repo.previewActivation(admin, id, options);
      await sql!.begin(async (tx) => {
        await tx`select id from service_subscriptions where company_id=${id} for update`;
        await expect(repo.activate(admin, id, review.token, options)).rejects.toMatchObject({
          code: "55P03",
        });
      });
      expect((await repo.previewActivation(admin, id, options)).active).toBe(false);
    } finally {
      await sql!`delete from timeline_events where company_id=${id}`;
      await sql!`delete from companies where id=${id}`;
    }
  });
  it("adding a primary contact cannot queue a filing or renewal, or spend a milestone", async () => {
    await fixture(async (tx, id, filing) => {
      await contact(tx, id);
      await sweep(tx);
      expect(await tx`select id from notification_outbox where company_id=${id}`).toHaveLength(0);
      expect(
        await tx`select id from annual_return_reminder_events where case_id=${filing}`,
      ).toHaveLength(0);
      expect(
        await tx`select p.milestone from service_subscription_reminder_periods p join service_subscriptions s on s.id=p.subscription_id where s.company_id=${id}`,
      ).toHaveLength(0);
      expect((await decisions(tx, id)).map((r) => r.reason)).toEqual([
        "automation_paused",
        "automation_paused",
      ]);
    });
  });
  it("a primary edit cancels pending and claimed automatic reminders while preserving staff alerts", async () => {
    await fixture(async (tx, id) => {
      await contact(tx, id);
      await tx`update companies set reminder_activation_id=gen_random_uuid() where id=${id}`;
      await sweep(tx);
      const reminders = await tx`select id from notification_outbox where company_id=${id}`;
      expect(reminders).toHaveLength(2);
      const outbox = createNotificationOutboxRepository({ sql: tx });
      await tx`update notification_outbox set next_attempt_at=now()+interval '1 day' where id=${reminders[1].id}`;
      const claimed = (await outbox.claimDue(new Date(Date.now() + 60000).toISOString(), 100)).find(
        (row) => row.companyId === id,
      )!;
      expect(claimed.id).toBe(reminders[0].id);
      await tx`update company_contacts set email='new@example.test' where company_id=${id}`;
      const [policy] = await tx`select reminder_activation_id from companies where id=${id}`;
      expect(policy.reminder_activation_id).toBeNull();
      expect(
        await outbox.markDispatchStarted(claimed.id, { attemptCount: claimed.attemptCount }),
      ).toBe(false);
      expect(
        await tx`select id from notification_outbox where company_id=${id} and status='cancelled'`,
      ).toHaveLength(2);
      const alert = await outbox.enqueue({
        companyId: id,
        channel: "email",
        notificationType: "work_item_sla_warning",
        recipient: "staff@example.test",
        payload: {},
      });
      const staff = (await outbox.claimDue(new Date(Date.now() + 60000).toISOString(), 100)).find(
        (row) => row.id === alert.id,
      );
      expect(staff?.id).toBe(alert.id);
    });
  });
});
