import type postgres from "postgres";

import { getSqlClient, type SqlClient } from "@/server/db/client";
import type { ResendWebhookRepository } from "./resend-webhook";

type QueryClient = SqlClient | postgres.TransactionSql;

export function createResendWebhookRepository(
  options: { sql?: QueryClient } = {},
): ResendWebhookRepository {
  const sql = options.sql ?? getSqlClient();

  return {
    async findEmailRecipient(providerMessageId) {
      const [row] = await sql<{ recipient: string | null }[]>`
        select recipient from notification_outbox
        where provider_message_id = ${providerMessageId}
          and channel = 'email' and delivery = 'provider'
        order by created_at desc
        limit 1`;
      return row ?? null;
    },
    async recordSuppression(input) {
      await sql`
        insert into notification_email_suppressions
          (email, reason, provider_event_id, provider_message_id)
        values (lower(btrim(${input.recipient})), ${input.reason},
          ${input.providerEventId}, ${input.providerMessageId})
        on conflict (email) do update
          set reason = excluded.reason,
            provider_event_id = excluded.provider_event_id,
            provider_message_id = excluded.provider_message_id,
            updated_at = clock_timestamp()
          where excluded.reason = 'complaint'
            and notification_email_suppressions.reason <> 'complaint'`;
    },
    // The shared client outlives a request; an injected one belongs to its owner.
    async close() {},
  };
}
