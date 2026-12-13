import "dotenv/config";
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

  it("retries a skipped contact, routes to email, and records a separate milestone for each renewal year", async () => {
    const sql = sqlForTests();
    const rollback = new Error("rollback subscription reminder fixture");
    try {
      await expect(
        sql.begin(async (tx) => {
          const repository = createServiceSubscriptionRepository({
            sql: tx,
            reminderChannels: { email: true, whatsapp: false },
          });
          const [company] = await tx<
            { id: string }[]
          >`select id from companies order by id limit 1`;
          const [owner] = await tx<{ id: string }[]>`select id from users where active limit 1`;
          await tx`update companies set data_origin='client' where id=${company.id}`;
          await tx`update company_contacts set is_primary=false where company_id=${company.id}`;
          const subscription = await repository.addSubscription({
            companyId: company.id,
            serviceType: "secretary",
            fee: 2800,
            renewalDate: "2026-09-12",
            actorId: owner.id,
          });
          const periods = () =>
            tx`select renewal_date::text as date, milestone, outcome from service_subscription_reminder_periods where subscription_id=${subscription.id} order by renewal_date`;
          const messages = () =>
            tx`select channel,recipient from notification_outbox where payload->>'subscriptionId'=${subscription.id}`;
          const run = (date: string) => repository.evaluateReminders(date);
          // Reproduce the migrated state for a provably unsent pre-0086 row.
          // Its legacy event and old outbox key survive, while its period is eligible.
          const oldKey = `service-subscription-reminder:${subscription.id}:2026-09-12:1_month:email:contact@example.test`;
          await tx`insert into notification_outbox(company_id,channel,notification_type,recipient,idempotency_key,status,payload)
            values(${company.id},'email','service_subscription_reminder_1_month','contact@example.test',${oldKey},'cancelled','{}'::jsonb)`;
          await tx`delete from service_subscription_reminder_periods where subscription_id=${subscription.id}`;
          await run("2026-08-13");
          await run("2026-08-13");
          expect(await periods()).toEqual([]);
          expect(
            await tx`select id from timeline_events where metadata->>'subscriptionId'=${subscription.id} and metadata->>'reason'='no_primary_contact'`,
          ).toHaveLength(1);
          await tx`insert into company_contacts(company_id,name,role,email,phone,is_primary) values(${company.id},'Reminder contact','Director','contact@example.test','+85255550123',true)`;
          await tx`update companies set reminder_activation_id=gen_random_uuid() where id=${company.id}`;
          await run("2026-08-13");
          await run("2026-08-13");
          expect(await messages()).toEqual([
            { channel: "email", recipient: "contact@example.test" },
          ]);
          await repository.renewSubscription({
            subscriptionId: subscription.id,
            companyId: company.id,
            actorId: owner.id,
            expectedRenewalDate: "2026-09-12",
          });
          await run("2027-08-13");
          expect(await periods()).toEqual([
            { date: "2026-09-12", milestone: "1_month", outcome: "queued" },
            { date: "2027-09-12", milestone: "1_month", outcome: "queued" },
          ]);
          expect(await messages()).toHaveLength(2);
          await repository.cancelSubscription({
            subscriptionId: subscription.id,
            companyId: company.id,
            actorId: owner.id,
          });
          await run("2027-08-29");
          expect(await messages()).toHaveLength(2);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await sql.end();
    }
  });
});
