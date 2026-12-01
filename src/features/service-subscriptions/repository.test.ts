import "dotenv/config";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createServiceSubscriptionRepository } from "./repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

function sqlForTests(): SqlClient {
  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for service subscription integration tests.");
  }
  return createSqlClient(databaseUrl, { max: 1 });
}

type InstalledReminderEventLayout = "fresh" | "historic";

async function installedReminderEventLayout(sql: SqlClient): Promise<InstalledReminderEventLayout> {
  const [row] = await sql<{ has_renewal_date: boolean }[]>`
    select exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'service_subscription_reminder_events'
        and column_name = 'renewal_date'
    ) as has_renewal_date
  `;
  return row.has_renewal_date ? "historic" : "fresh";
}

async function hasReminderPeriodTable(sql: SqlClient): Promise<boolean> {
  const [row] = await sql<{ present: boolean }[]>`
    select to_regclass('public.service_subscription_reminder_periods') is not null as present
  `;
  return row.present;
}

describe.skipIf(!databaseUrl)("service subscriptions integration", () => {
  it("adds a subscription with the given fee and renewal date", async () => {
    const sql = sqlForTests();

    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });

          const [company] = await tx<{ id: string }[]>`select id from companies limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;

          const created = await repository.addSubscription({
            companyId: company.id,
            serviceType: "secretary",
            fee: 2800,
            renewalDate: "2027-01-01",
            actorId: owner.id,
          });

          expect(created.status).toBe("Active");
          expect(created.fee).toBe(2800);
          expect(created.renewalDate).toBe("2027-01-01");
          expect(created.cancelledAt).toBeNull();

          throw new Error("rollback service subscription integration fixture");
        }),
      ).rejects.toThrow("rollback service subscription integration fixture");
    } finally {
      await sql.end();
    }
  });

  it("rejects adding a second active subscription for the same service type", async () => {
    const sql = sqlForTests();

    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });

          const [company] = await tx<{ id: string }[]>`select id from companies limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;

          await repository.addSubscription({
            companyId: company.id,
            serviceType: "registered_office",
            fee: 2800,
            renewalDate: "2027-01-01",
            actorId: owner.id,
          });

          await expect(
            repository.addSubscription({
              companyId: company.id,
              serviceType: "registered_office",
              fee: 2800,
              renewalDate: "2027-06-01",
              actorId: owner.id,
            }),
          ).rejects.toThrow("此公司已有該服務的有效訂閱。");

          throw new Error("rollback service subscription integration fixture");
        }),
      ).rejects.toThrow("rollback service subscription integration fixture");
    } finally {
      await sql.end();
    }
  });

  it("renews by advancing exactly one year from the current renewal date", async () => {
    const sql = sqlForTests();

    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });

          const [company] = await tx<{ id: string }[]>`select id from companies limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;

          const created = await repository.addSubscription({
            companyId: company.id,
            serviceType: "director_correspondence_address",
            fee: 1000,
            renewalDate: "2026-08-01",
            actorId: owner.id,
          });

          const period = {
            expectedRenewalDate: created.renewalDate,
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
          };
          const renewed = await repository.renewSubscription(period);
          expect(renewed.renewalDate).toBe("2027-08-01");
          expect((await repository.renewSubscription(period)).renewalDate).toBe("2027-08-01");
          await expect(
            repository.renewSubscription({ ...period, expectedRenewalDate: "2024-08-01" }),
          ).rejects.toThrow("date has changed");

          throw new Error("rollback service subscription integration fixture");
        }),
      ).rejects.toThrow("rollback service subscription integration fixture");
    } finally {
      await sql.end();
    }
  });

  it("cancels a subscription and rejects renewing or cancelling it again", async () => {
    const sql = sqlForTests();

    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });

          const [company] = await tx<{ id: string }[]>`select id from companies limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;

          const created = await repository.addSubscription({
            companyId: company.id,
            serviceType: "designated_representative",
            fee: 2000,
            renewalDate: "2027-01-01",
            actorId: owner.id,
          });

          const cancelled = await repository.cancelSubscription({
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
          });

          expect(cancelled.status).toBe("Cancelled");
          expect(cancelled.cancelledAt).not.toBeNull();

          await expect(
            repository.cancelSubscription({
              subscriptionId: created.id,
              companyId: company.id,
              actorId: owner.id,
            }),
          ).rejects.toThrow("Cannot cancel a subscription that is not Active.");

          await expect(
            repository.renewSubscription({
              expectedRenewalDate: created.renewalDate,
              subscriptionId: created.id,
              companyId: company.id,
              actorId: owner.id,
            }),
          ).rejects.toThrow("Cannot renew a subscription that is not Active.");

          throw new Error("rollback service subscription integration fixture");
        }),
      ).rejects.toThrow("rollback service subscription integration fixture");
    } finally {
      await sql.end();
    }
  });

  it("reactivates a cancelled subscription in place rather than inserting a second row", async () => {
    const sql = sqlForTests();

    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });

          const [company] = await tx<{ id: string }[]>`select id from companies limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;

          const created = await repository.addSubscription({
            companyId: company.id,
            serviceType: "secretary",
            fee: 2800,
            renewalDate: "2027-01-01",
            actorId: owner.id,
          });

          await repository.cancelSubscription({
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
          });

          const reactivated = await repository.addSubscription({
            companyId: company.id,
            serviceType: "secretary",
            fee: 2900,
            renewalDate: "2028-01-01",
            actorId: owner.id,
          });

          expect(reactivated.id).toBe(created.id);
          expect(reactivated.status).toBe("Active");
          expect(reactivated.fee).toBe(2900);
          expect(reactivated.renewalDate).toBe("2028-01-01");
          expect(reactivated.cancelledAt).toBeNull();

          const all = await repository.listSubscriptions(company.id);
          expect(all.filter((row) => row.serviceType === "secretary")).toHaveLength(1);

          throw new Error("rollback service subscription integration fixture");
        }),
      ).rejects.toThrow("rollback service subscription integration fixture");
    } finally {
      await sql.end();
    }
  });

  it("serializes concurrent cancellations so exactly one succeeds", async () => {
    const setupSql = sqlForTests();
    let subscriptionId: string | undefined;

    try {
      const repository = createServiceSubscriptionRepository({ sql: setupSql });
      const [company] = await setupSql<{ id: string }[]>`select id from companies limit 1`;
      const [owner] = await setupSql<{ id: string }[]>`select id from users where active limit 1`;

      const created = await repository.addSubscription({
        companyId: company.id,
        serviceType: "secretary",
        fee: 2800,
        renewalDate: "2027-01-01",
        actorId: owner.id,
      });
      subscriptionId = created.id;

      // Two independent connections racing to cancel the SAME subscription
      // concurrently — this is what actually exercises the `for update` lock
      // added to cancelSubscription/renewSubscription. A single shared
      // transaction calling cancelSubscription twice sequentially would never
      // race at all, since there is nothing to serialize against — the same
      // tautological-test mistake documented in incorporation's "serializes
      // concurrent completions" test (P1-5's first attempt at the
      // secretary-appointment race test).
      const sqlA = createSqlClient(databaseUrl!, { max: 1 });
      const sqlB = createSqlClient(databaseUrl!, { max: 1 });

      let results: PromiseSettledResult<unknown>[];
      try {
        results = await Promise.allSettled([
          createServiceSubscriptionRepository({ sql: sqlA }).cancelSubscription({
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
          }),
          createServiceSubscriptionRepository({ sql: sqlB }).cancelSubscription({
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
          }),
        ]);
      } finally {
        await sqlA.end();
        await sqlB.end();
      }

      const fulfilled = results.filter(
        (result): result is PromiseFulfilledResult<unknown> => result.status === "fulfilled",
      );
      const rejected = results.filter(
        (result): result is PromiseRejectedResult => result.status === "rejected",
      );

      // Exactly one call wins and cancels the row; the other loses the race
      // (blocked by the `for update` lock, then sees the already-committed
      // 'Cancelled' status and throws) rather than both succeeding.
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect(rejected[0].reason).toBeInstanceOf(Error);
      expect((rejected[0].reason as Error).message).toContain(
        "Cannot cancel a subscription that is not Active.",
      );

      const final = await repository.listSubscriptions(company.id);
      const finalRow = final.find((row) => row.id === created.id);
      expect(finalRow?.status).toBe("Cancelled");
    } finally {
      if (subscriptionId) {
        await setupSql`delete from service_subscriptions where id = ${subscriptionId}`;
      }
      await setupSql.end();
    }
  });

  it("fires a reminder once per milestone and never again after cancellation", async () => {
    const setupSql = sqlForTests();
    let subscriptionId: string | undefined;

    try {
      const repository = createServiceSubscriptionRepository({ sql: setupSql });
      const [company] = await setupSql<{ id: string }[]>`select id from companies limit 1`;
      const [owner] = await setupSql<{ id: string }[]>`select id from users where active limit 1`;

      const created = await repository.addSubscription({
        companyId: company.id,
        serviceType: "secretary",
        fee: 2800,
        renewalDate: "2026-09-12",
        actorId: owner.id,
      });
      subscriptionId = created.id;

      await repository.evaluateReminders("2026-08-13");

      const fired = await setupSql<{ milestone: string }[]>`
        select milestone from service_subscription_reminder_events where subscription_id = ${created.id}
      `;
      await repository.evaluateReminders("2026-08-13");
      const firedAfterSecond = await setupSql<{ milestone: string }[]>`
        select milestone from service_subscription_reminder_events where subscription_id = ${created.id}
      `;
      expect(firedAfterSecond).toHaveLength(fired.length);

      await repository.cancelSubscription({
        subscriptionId: created.id,
        companyId: company.id,
        actorId: owner.id,
      });

      await repository.evaluateReminders("2026-08-29");
      const firedAfterCancel = await setupSql<{ milestone: string }[]>`
        select milestone from service_subscription_reminder_events where subscription_id = ${created.id}
      `;
      expect(firedAfterCancel).toHaveLength(fired.length);
    } finally {
      if (subscriptionId) {
        await setupSql`delete from service_subscription_reminder_events where subscription_id = ${subscriptionId}`;
        await setupSql`delete from service_subscriptions where id = ${subscriptionId}`;
      }
      await setupSql.end();
    }
  });

  it("keeps reminder history compatible with both event layouts and the next annual period", async () => {
    const setupSql = sqlForTests();
    const rollback = new Error("rollback reminder compatibility fixture");

    try {
      let rolledBack = false;
      try {
        await setupSql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({ sql: tx });
          const layout = await installedReminderEventLayout(tx as unknown as SqlClient);
          const hasPeriods = await hasReminderPeriodTable(tx as unknown as SqlClient);

          // Test-owned company with one reachable primary contact. Nothing is
          // read from or written to a seeded row, and the whole fixture is
          // rolled back, so the sweep cannot leak delivery side effects.
          const [owner] = await tx<{ id: string }[]>`
            select id from users where active order by created_at asc limit 1
          `;
          const [team] = await tx<{ id: string }[]>`
            select id from teams order by created_at asc limit 1
          `;
          const [company] = await tx<{ id: string }[]>`
            insert into companies (
              company_name, cr_number, br_number, incorporation_date,
              annual_return_basis_date, registered_office, company_secretary,
              assigned_owner_id, assigned_team_id
            ) values (
              ${`Reminder compatibility ${randomUUID()}`},
              ${`CR-${randomUUID()}`}, ${`BR-${randomUUID()}`},
              '2020-01-01', '2021-01-01', 'Fixture office', 'Fixture secretary',
              ${owner.id}, ${team.id}
            )
            returning id
          `;
          await tx`
            insert into company_contacts (company_id, name, role, email, is_primary)
            values (
              ${company.id}, 'Fixture contact', 'director',
              ${`reminders-${randomUUID()}@example.test`}, true
            )
          `;

          const created = await repository.addSubscription({
            companyId: company.id,
            serviceType: "secretary",
            fee: 2800,
            renewalDate: "2030-09-12",
            actorId: owner.id,
          });

          type ReminderEventRow = { milestone: string; renewal_date: string | null };
          const readEvents = (): Promise<ReminderEventRow[]> =>
            layout === "historic"
              ? tx<ReminderEventRow[]>`
                  select milestone, renewal_date::text
                  from service_subscription_reminder_events
                  where subscription_id = ${created.id}
                  order by occurred_at asc, milestone asc
                `
              : tx<ReminderEventRow[]>`
                  select milestone, null::text as renewal_date
                  from service_subscription_reminder_events
                  where subscription_id = ${created.id}
                  order by occurred_at asc, milestone asc
                `;
          const reminderOutboxCount = async (milestone: string): Promise<number> => {
            const [row] = await tx<{ count: number }[]>`
              select count(*)::int as count
              from notification_outbox
              where payload->>'subscriptionId' = ${created.id}
                and notification_type = ${`service_subscription_reminder_${milestone}`}
            `;
            return row.count;
          };
          const readPeriods = (): Promise<
            { renewal_date: string; milestone: string; outcome: string }[]
          > =>
            tx<{ renewal_date: string; milestone: string; outcome: string }[]>`
              select renewal_date::text, milestone, outcome
              from service_subscription_reminder_periods
              where subscription_id = ${created.id}
              order by renewal_date asc, milestone asc
            `;

          await repository.evaluateReminders("2030-08-13");

          let events = await readEvents();
          expect(events.map((row) => row.milestone)).toEqual(["1_month"]);
          if (layout === "historic") {
            // The historic layout keys history by the renewal date locked with
            // the subscription, so the row carries the exact period it belongs
            // to.
            expect(events[0].renewal_date).toBe("2030-09-12");
          } else {
            expect(events[0].renewal_date).toBeNull();
          }
          expect(await reminderOutboxCount("1_month")).toBe(1);
          if (hasPeriods) {
            // The outbox insert fires the mirror/period trigger; the
            // compatibility runtime must leave exactly the queued period the
            // trigger recorded.
            await expect(readPeriods()).resolves.toEqual([
              { renewal_date: "2030-09-12", milestone: "1_month", outcome: "queued" },
            ]);
          }

          // Re-running the same business date is idempotent on both layouts.
          await repository.evaluateReminders("2030-08-13");
          expect((await readEvents()).map((row) => row.milestone)).toEqual(["1_month"]);
          expect(await reminderOutboxCount("1_month")).toBe(1);

          if (layout === "historic") {
            // An undated send from before period keying is a legacy row: it
            // must be read conservatively and suppress the less-urgent
            // milestone without making the runtime write a duplicate dated row.
            await tx`
              insert into service_subscription_reminder_events (subscription_id, milestone, occurred_at)
              values (${created.id}, '2_week', now())
            `;
            await repository.evaluateReminders("2030-08-29");
            expect((await readEvents()).map((row) => row.milestone).sort()).toEqual([
              "1_month",
              "2_week",
            ]);
            expect(await reminderOutboxCount("2_week")).toBe(0);
          }

          const renewed = await repository.renewSubscription({
            subscriptionId: created.id,
            companyId: company.id,
            actorId: owner.id,
            expectedRenewalDate: "2030-09-12",
          });
          expect(renewed.renewalDate).toBe("2031-09-12");

          await repository.evaluateReminders("2031-08-13");
          events = await readEvents();
          const firstMonthRows = events.filter((row) => row.milestone === "1_month");
          if (layout === "historic") {
            // The partial unique index only covers dated rows, so the next
            // annual period gets its own reminder instead of collapsing onto
            // last year's.
            expect(firstMonthRows.map((row) => row.renewal_date)).toEqual([
              "2030-09-12",
              "2031-09-12",
            ]);
            expect(await reminderOutboxCount("1_month")).toBe(2);
            if (hasPeriods) {
              await expect(readPeriods()).resolves.toEqual([
                { renewal_date: "2030-09-12", milestone: "1_month", outcome: "queued" },
                { renewal_date: "2031-09-12", milestone: "1_month", outcome: "queued" },
              ]);
            }
          } else {
            // Fresh installs keep their original two-column uniqueness: a
            // milestone already recorded for the subscription stays spent
            // across renewal.
            expect(firstMonthRows).toHaveLength(1);
            expect(await reminderOutboxCount("1_month")).toBe(1);
          }

          throw rollback;
        });
      } catch (error) {
        if (error === rollback) rolledBack = true;
        else throw error;
      }
      expect(rolledBack).toBe(true);
    } finally {
      await setupSql.end();
    }
  });
});
