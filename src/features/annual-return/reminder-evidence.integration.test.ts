import "dotenv/config";
import { describe, expect, it } from "vitest";

import { createSqlClient } from "@/server/db/client";
import { createAnnualReturnRepository, REMINDER_EVIDENCE_OUTBOX_LIMIT } from "./repository";

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!databaseUrl)("reminder delivery evidence window", () => {
  it("returns the newest reminder identities with all their queue and acceptance records", async () => {
    const sql = createSqlClient(databaseUrl!, { max: 1 });
    const rollback = new Error("roll back evidence window fixture");
    try {
      await sql.begin(async (tx) => {
        const [target] = await tx<{ id: string; company_id: string }[]>`
          select id, company_id from annual_return_cases order by id limit 1
        `;
        if (!target) throw new Error("A seeded annual return case is required.");
        const limit = REMINDER_EVIDENCE_OUTBOX_LIMIT;
        const ids = Array.from({ length: limit + 2 }, () => crypto.randomUUID());
        await tx`
          insert into timeline_events(company_id, case_id, event_type, actor_type, description, metadata, created_at)
          select ${target.company_id}, ${target.id}, e.event_type, 'system', 'Reminder evidence fixture',
            jsonb_build_object('outboxId', o.id, 'milestone', '1_month', 'channel', 'email') ||
              case when e.accepted then jsonb_build_object('providerMessageId', 'receipt-' || o.n) else '{}'::jsonb end,
            now() + interval '1 year' + o.n * interval '1 second' + e.accepted::int * interval '1 millisecond'
          from unnest(${ids}::uuid[]) with ordinality as o(id, n)
          cross join (values ('annual_return_reminder_queued', false), ('annual_return_reminder_sent', true)) as e(event_type, accepted)
        `;
        const events = await createAnnualReturnRepository({ sql: tx }).listReminderDeliveryEvents(
          target.id,
        );
        const identities = [...new Set(events.map((event) => event.metadata?.outboxId))];
        expect(identities).toEqual(ids.slice(2));
        expect(events).toHaveLength(limit * 2);
        for (const [index, id] of ids.slice(2).entries()) {
          const siblings = events.filter((event) => event.metadata?.outboxId === id);
          expect(siblings.map((event) => event.eventType)).toEqual([
            "annual_return_reminder_queued",
            "annual_return_reminder_sent",
          ]);
          expect(siblings[1].metadata?.providerMessageId).toBe(`receipt-${index + 3}`);
        }
        throw rollback;
      });
    } catch (error) {
      if (error !== rollback) throw error;
    } finally {
      await sql.end();
    }
  });
});
