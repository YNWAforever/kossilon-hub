import type { Sql, TransactionSql } from "postgres";
import type {
  NormalizedRequestAccess,
  RequestAccessDecision,
  RequestAccessQueueInput,
  RequestAccessQueuePage,
  RequestAccessQueueRow,
} from "./types";

const QUEUE_PAGE_SIZE = 50;

type RequestAccessRow = {
  id: string;
  created_at: string;
  name: string;
  email: string;
  firm: string;
  team: string | null;
  message: string | null;
  status: RequestAccessQueueRow["status"];
};

/** Repositories are actor-free. The server functions authorize all queue reads and decisions. */
export function createRequestAccessRepository(options: {
  sql: Sql | TransactionSql;
  ownsClient?: boolean;
}) {
  const { sql } = options;

  return {
    async tableExists() {
      const [row] = await sql<{ present: boolean }[]>`
        select to_regclass('public.request_access_requests') is not null as present
      `;
      return row?.present === true;
    },

    async completionAvailable() {
      const [row] = await sql<{ present: boolean }[]>`
        select count(*) = 2 as present
        from pg_attribute
        where attrelid = to_regclass('public.request_access_requests')
          and attnum > 0 and not attisdropped
          and ((attname = 'onboarding_completed_at' and atttypid = 'timestamptz'::regtype)
            or (attname = 'onboarding_completed_by' and atttypid = 'text'::regtype))
      `;
      return row?.present === true;
    },

    async create(input: NormalizedRequestAccess) {
      try {
        const rows = await sql<{ id: string }[]>`
          insert into request_access_requests (name, email, firm, team, message)
          values (${input.name}, ${input.email}, ${input.firm}, ${input.team}, ${input.message})
          returning id
        `;
        return { id: rows[0]?.id ?? null, duplicate: false };
      } catch (error) {
        // request_access_pending_email_uidx: one pending request per address.
        if ((error as { code?: string }).code === "23505") return { id: null, duplicate: true };
        throw error;
      }
    },

    async listPage(
      input: RequestAccessQueueInput,
      completionAvailable: boolean,
    ): Promise<Pick<RequestAccessQueuePage, "rows" | "nextCursor">> {
      const state = input.queue === "pending" ? sql`status = 'pending'` : sql`status = 'approved'`;
      const incomplete =
        input.queue === "awaiting-onboarding" && completionAvailable
          ? sql`and onboarding_completed_at is null`
          : sql``;
      const after = input.cursor
        ? sql`and (created_at, id) > (${input.cursor.createdAt}::text::timestamptz, ${input.cursor.id}::uuid)`
        : sql``;
      const result = await sql<RequestAccessRow[]>`
        select id, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at,
          name, email, firm, team, message, status
        from request_access_requests
        where ${state} ${incomplete} ${after}
        order by request_access_requests.created_at asc, id asc
        limit ${QUEUE_PAGE_SIZE + 1}
      `;
      const page = result.slice(0, QUEUE_PAGE_SIZE);
      const last = page.at(-1);
      return {
        rows: page.map((row) => ({
          id: row.id,
          createdAt: row.created_at,
          name: row.name,
          email: row.email,
          firm: row.firm,
          team: row.team,
          message: row.message,
          status: row.status,
        })),
        nextCursor:
          last && result.length > QUEUE_PAGE_SIZE
            ? { createdAt: last.created_at, id: last.id }
            : null,
      };
    },

    async decide(input: RequestAccessDecision & { reviewer: string }) {
      const [row] = await sql<{ id: string }[]>`
        update request_access_requests
        set status = ${input.status}, reviewed_by = ${input.reviewer}, reviewed_at = now()
        where id = ${input.id} and status = 'pending'
        returning id
      `;
      return row ?? null;
    },

    async completeOnboarding(id: string, actor: string): Promise<boolean> {
      const [updated] = await sql<{ id: string }[]>`
        update request_access_requests
        set onboarding_completed_at = greatest(clock_timestamp(), reviewed_at),
            onboarding_completed_by = ${actor}
        where id = ${id} and status = 'approved' and onboarding_completed_at is null
        returning id
      `;
      if (updated) return true;
      const [existing] = await sql<{ id: string }[]>`
        select id from request_access_requests
        where id = ${id} and status = 'approved' and onboarding_completed_at is not null
      `;
      return Boolean(existing);
    },

    async close() {
      if (options.ownsClient && "end" in sql) await sql.end({ timeout: 5 });
    },
  };
}
