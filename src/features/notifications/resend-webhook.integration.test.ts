import "dotenv/config";
import { createHmac } from "node:crypto";
import type postgres from "postgres";
import { afterAll, describe, expect, it, vi } from "vitest";

import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createNotificationOutboxRepository } from "./outbox";
import { createResendWebhookHandler } from "./resend-webhook";
import { createResendWebhookRepository } from "./resend-webhook-repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const TIMEOUT_MS = 30_000;
const KEY = Buffer.from("synthetic-local-svix-signing-key");

let ownSql: SqlClient | undefined;
afterAll(async () => {
  await ownSql?.end();
});

/** Everything happens in one transaction that never commits: the outbox is shared. */
async function rolledBack(run: (tx: postgres.TransactionSql) => Promise<void>): Promise<void> {
  const rollback = new Error("owned resend-webhook rollback");
  await expect(
    (ownSql ??= createSqlClient(databaseUrl!, { max: 1 })).begin(async (tx) => {
      await run(tx);
      throw rollback;
    }),
  ).rejects.toBe(rollback);
}

function webhook(tx: postgres.TransactionSql) {
  const handler = createResendWebhookHandler({
    webhookSecret: `whsec_${KEY.toString("base64")}`,
    createRepository: () => createResendWebhookRepository({ sql: tx }),
    assertSchemaReady: async () => undefined,
  });
  return async (
    type: string,
    emailId: string,
    options: { eventId?: string; ageMinutes?: number; bounce?: string } = {},
  ) => {
    const id = options.eventId ?? `msg_${crypto.randomUUID()}`;
    const timestamp = String(Math.floor(Date.now() / 1000));
    const body = JSON.stringify({
      type,
      created_at: new Date(Date.now() - (options.ageMinutes ?? 0) * 60_000).toISOString(),
      data: {
        email_id: emailId,
        to: ["payload-only@other-product.example"],
        ...(options.bounce ? { bounce: { type: options.bounce } } : {}),
      },
    });
    const signature = createHmac("sha256", KEY)
      .update(`${id}.${timestamp}.${body}`)
      .digest("base64");
    const response = await handler(
      new Request("https://app.test/api/webhooks/resend", {
        method: "POST",
        body,
        headers: {
          "svix-id": id,
          "svix-timestamp": timestamp,
          "svix-signature": `v1,${signature}`,
        },
      }),
    );
    return response.status;
  };
}

async function sentRow(
  tx: postgres.TransactionSql,
  input: { recipient: string; messageId: string; channel?: string; delivery?: string },
): Promise<string> {
  const [company] = await tx<{ id: string }[]>`
    select id from companies order by created_at asc limit 1`;
  const [row] = await tx<{ id: string }[]>`
    insert into notification_outbox
      (company_id, channel, notification_type, idempotency_key, recipient, payload,
       status, attempt_count, provider_message_id, delivery, sent_at)
    values (${company.id}, ${input.channel ?? "email"}, 'follow_up',
      ${`resend-webhook:${crypto.randomUUID()}`}, ${input.recipient}, '{}'::jsonb,
      'sent', 1, ${input.messageId}, ${input.delivery ?? "provider"}, now())
    returning id`;
  return row.id;
}

const suppressions = (tx: postgres.TransactionSql) =>
  tx<{ email: string; reason: string; provider_event_id: string; provider_message_id: string }[]>`
    select email, reason, provider_event_id, provider_message_id
    from notification_email_suppressions order by email`;

describe.skipIf(!databaseUrl)("Resend webhook against Postgres", () => {
  it(
    "suppresses the address from our own row, once, and stops the next email to it",
    async () => {
      await rolledBack(async (tx) => {
        const deliver = webhook(tx);
        await sentRow(tx, { recipient: " Client@Example.com ", messageId: "re_own" });

        expect(await deliver("email.bounced", "re_own", { eventId: "evt-1" })).toBe(200);
        expect(await deliver("email.bounced", "re_own", { eventId: "evt-1" })).toBe(200);
        expect([...(await suppressions(tx))]).toEqual([
          {
            email: "client@example.com",
            reason: "bounce",
            provider_event_id: "evt-1",
            provider_message_id: "re_own",
          },
        ]);

        // A complaint is the stronger fact and must survive a later bounce.
        expect(await deliver("email.complained", "re_own", { eventId: "evt-2" })).toBe(200);
        expect(await deliver("email.bounced", "re_own", { eventId: "evt-3" })).toBe(200);
        expect([...(await suppressions(tx))]).toMatchObject([
          { reason: "complaint", provider_event_id: "evt-2" },
        ]);

        const [company] = await tx<{ id: string }[]>`
          select id from companies order by created_at asc limit 1`;
        const outbox = createNotificationOutboxRepository({ sql: tx });
        const next = await outbox.enqueue({
          companyId: company.id,
          channel: "email",
          notificationType: "follow_up",
          idempotencyKey: `resend-webhook:${crypto.randomUUID()}`,
          recipient: "CLIENT@example.com",
          payload: { subject: "s", body: "b" },
        });
        await tx`update notification_outbox set next_attempt_at='2026-01-01'::timestamptz where id=${next.id}`;
        await outbox.cancelSuppressedRecipients(new Date().toISOString());
        const [settled] = await tx`
          select status, last_error_code from notification_outbox where id=${next.id}`;
        expect(settled).toEqual({ status: "cancelled", last_error_code: "recipient_suppressed" });
      });
    },
    TIMEOUT_MS,
  );

  it(
    "stores nothing for mail this app did not email through the provider",
    async () => {
      await rolledBack(async (tx) => {
        const deliver = webhook(tx);
        await sentRow(tx, {
          recipient: "a@example.com",
          messageId: "re_sim",
          delivery: "simulated",
        });
        await sentRow(tx, { recipient: "85290000001", messageId: "re_wa", channel: "whatsapp" });
        await sentRow(tx, { recipient: "soft@example.com", messageId: "re_soft" });

        for (const id of ["re_other_product", "re_sim", "re_wa"])
          expect(await deliver("email.bounced", id, { ageMinutes: 11 })).toBe(200);
        expect(await deliver("email.bounced", "re_soft", { bounce: "Transient" })).toBe(200);
        // Just sent, perhaps by us: ask Svix to come back rather than forget it.
        expect(await deliver("email.bounced", "re_other_product")).toBe(503);
        expect(await suppressions(tx)).toHaveLength(0);
      });
    },
    TIMEOUT_MS,
  );

  it(
    "refuses to acknowledge when the suppression table is not there yet",
    async () => {
      const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
      const schema = `resend_no_store_${crypto.randomUUID().replaceAll("-", "")}`;
      const rollback = new Error("owned missing-store rollback");
      await expect(
        (ownSql ??= createSqlClient(databaseUrl!, { max: 1 })).begin(async (tx) => {
          await tx.unsafe(
            `create schema ${schema}; set local search_path to ${schema}, pg_catalog`,
          );
          await tx.unsafe(
            "create table notification_outbox (like public.notification_outbox including all)",
          );
          await tx`insert into notification_outbox
            (company_id, channel, notification_type, idempotency_key, recipient, payload,
             status, attempt_count, provider_message_id, delivery)
            values (gen_random_uuid(), 'email', 'follow_up', 'k', 'client@example.com', '{}'::jsonb,
              'sent', 1, 're_own', 'provider')`;
          expect(await webhook(tx)("email.bounced", "re_own")).toBe(503);
          throw rollback;
        }),
        // The failed insert aborts this transaction, so any error ends it; what
        // matters is the status asserted above.
      ).rejects.toBe(rollback);
      expect(JSON.stringify(logged.mock.calls)).not.toContain("client@example.com");
      logged.mockRestore();
    },
    TIMEOUT_MS,
  );

  it(
    "keeps the table to lower-cased, address-shaped, known reasons",
    async () => {
      await rolledBack(async (tx) => {
        const insert = (email: string, reason: string) =>
          tx.savepoint(
            (sp) => sp`insert into notification_email_suppressions
              (email, reason, provider_event_id, provider_message_id)
              values (${email}, ${reason}, 'evt', 're')`,
          );
        await expect(insert("Upper@example.com", "bounce")).rejects.toMatchObject({
          code: "23514",
        });
        await expect(insert("not-an-address", "bounce")).rejects.toMatchObject({ code: "23514" });
        await expect(insert("ok@example.com", "annoyed")).rejects.toMatchObject({ code: "23514" });
        await insert("ok@example.com", "bounce");
        const [grants] = await tx<{ n: number }[]>`
          select count(*)::int n from information_schema.role_table_grants
          where table_name='notification_email_suppressions' and grantee='PUBLIC'`;
        expect(grants.n).toBe(0);
      });
    },
    TIMEOUT_MS,
  );
});
