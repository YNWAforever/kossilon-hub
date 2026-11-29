import "dotenv/config";
import { afterAll, describe, expect, it } from "vitest";

import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createAnnualReturnRepository } from "./repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const INTEGRATION_TEST_TIMEOUT_MS = 30_000;

let testSql: SqlClient | undefined;
function sqlForTests(): SqlClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required.");
  testSql ??= createSqlClient(databaseUrl, { max: 1 });
  return testSql;
}

/**
 * The preview exists so that enabling the reminder sweep after months of it
 * never running is a decision rather than an experiment: someone reads a number
 * and chooses. That only holds if reading it changes nothing, so this suite is
 * about the absence of writes and the internal consistency of the counts, not
 * about any particular number, which depends on seeded fixtures.
 */
describe.skipIf(!databaseUrl)("reminder sweep preview", () => {
  afterAll(async () => {
    await testSql?.end();
  });

  const businessDate = "2026-11-29";

  it(
    "counts candidates without touching reminder events or the outbox",
    async () => {
      const sql = sqlForTests();
      const countOf = async (table: "annual_return_reminder_events" | "notification_outbox") => {
        const [row] = await sql<{ n: number }[]>`select count(*)::int as n from ${sql(table)}`;
        return row.n;
      };

      const eventsBefore = await countOf("annual_return_reminder_events");
      const outboxBefore = await countOf("notification_outbox");

      const repository = createAnnualReturnRepository();
      try {
        const preview = await repository.previewReminderSweep(businessDate);

        expect(preview.candidates).toBe(
          preview.byMilestone["1_month"] +
            preview.byMilestone["2_week"] +
            preview.byMilestone["1_week"],
        );
        expect(await countOf("annual_return_reminder_events")).toBe(eventsBefore);
        expect(await countOf("notification_outbox")).toBe(outboxBefore);
      } finally {
        await repository.close();
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "gives the same answer twice, so an operator can re-read it",
    async () => {
      const repository = createAnnualReturnRepository();
      try {
        const first = await repository.previewReminderSweep(businessDate);
        const second = await repository.previewReminderSweep(businessDate);
        expect(second).toEqual(first);
      } finally {
        await repository.close();
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "treats a past business date differently from a future one",
    async () => {
      const repository = createAnnualReturnRepository();
      try {
        const far = await repository.previewReminderSweep("2020-01-01");
        expect(far.candidates).toBe(0);
      } finally {
        await repository.close();
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
