import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import {
  currentOperatingProfile,
  resolveEmergencyPauses,
} from "@/features/runtime/operating-profile";
import {
  createClientResponseRequestSchema,
  clientResponseTokenSchema,
  hashClientResponseToken,
  normalizeClientResponseSubmission,
  publicRequestState,
  snapshotForRequest,
  type ClientRequestSnapshot,
  type ClientRequestStatus,
  type ClientResponseChoice,
  type ClientResponseKind,
  type CreateClientResponseRequest,
  type StaffClientRequest,
} from "./client-requests";

type Tx = postgres.TransactionSql;
type Query = SqlClient | Tx;

function linksPaused() {
  return !currentOperatingProfile().valid || resolveEmergencyPauses(process.env).client_links;
}

export type CreatedClientResponse = {
  id: string;
  token: string;
  kind: ClientResponseKind;
  expiresAt: string;
};

async function migrationAvailable(tx: Query) {
  const [row] =
    await tx`select to_regclass('public.client_response_requests') is not null as present`;
  return row?.present === true;
}

function generateToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function createClientResponseRepository(sql: Query = getSqlClient()) {
  function runAdmin<T>(
    actor: AuthenticatedActor,
    write: boolean,
    operation: (tx: Tx, userId: string) => Promise<T>,
  ): Promise<T> {
    const execute = async (tx: Tx) => {
      if (!actor.active || actor.role !== "Admin" || !actor.userId)
        throw new Error("Forbidden: Admin required");
      const admin = await requireCurrentNarAdmin(tx, actor, write);
      if (write) await assertApplicationWriteSchema(tx);
      return operation(tx, admin.userId);
    };
    return (
      "begin" in sql
        ? sql.begin(
            write ? "isolation level read committed" : "isolation level repeatable read read only",
            execute,
          )
        : sql.savepoint(execute)
    ) as Promise<T>;
  }

  return {
    create(actor: AuthenticatedActor, value: CreateClientResponseRequest) {
      return runAdmin<CreatedClientResponse | null>(actor, true, async (tx, userId) => {
        if (linksPaused()) return null;
        if (!(await migrationAvailable(tx))) return null;
        const input = createClientResponseRequestSchema.parse(value);
        const [company] = await tx<
          {
            id: string;
            company_name: string;
            registered_office: string;
            company_secretary: string;
          }[]
        >`select id,company_name,registered_office,company_secretary from companies
          where cr_number=${input.companyCr} and status='active'`;
        if (!company) throw new Error("Company unavailable");
        let snapshot: ClientRequestSnapshot;
        let title: string;
        if (input.kind === "details_confirmation") {
          snapshot = snapshotForRequest("details_confirmation", {
            companyName: company.company_name,
            registeredOffice: company.registered_office,
            companySecretary: company.company_secretary,
          });
          title = "請確認公司登記資料";
        } else {
          const [filing] = await tx<{ return_year: number; filing_due_date: string }[]>`
            select return_year,filing_due_date::text as filing_due_date from annual_return_cases
            where company_id=${company.id} and completed_at is null
              and current_status not in ('Filed','Completed')
            order by filing_due_date asc,id asc limit 1`;
          if (!filing) throw new Error("No open filing deadline");
          snapshot = snapshotForRequest("deadline_acknowledgement", {
            companyName: company.company_name,
            returnYear: filing.return_year,
            filingDueDate: filing.filing_due_date,
          });
          title = `請確認 ${filing.return_year} 年度周年申報期限`;
        }
        const token = generateToken();
        if (!clientResponseTokenSchema.safeParse(token).success)
          throw new Error("Token generation failed");
        const [created] = await tx<{ id: string; expires_at: Date }[]>`
          insert into client_response_requests(
            company_id,token_hash,kind,title,snapshot,expires_at,created_by
          ) values(
            ${company.id},${await hashClientResponseToken(token)},${input.kind},${title},
            ${tx.json(snapshot)},clock_timestamp() + (${input.expiresInHours}::int * interval '1 hour'),${userId}
          ) returning id,expires_at`;
        return {
          id: created.id,
          token,
          kind: input.kind,
          expiresAt: new Date(created.expires_at).toISOString(),
        };
      });
    },

    list(actor: AuthenticatedActor) {
      return runAdmin<StaffClientRequest[] | null>(actor, false, async (tx) => {
        if (!(await migrationAvailable(tx))) return null;
        const rows = await tx<
          {
            id: string;
            company_id: string;
            company_name: string;
            kind: ClientResponseKind;
            title: string;
            snapshot: ClientRequestSnapshot;
            status: ClientRequestStatus;
            expires_at: Date;
            created_at: Date;
            submitted_at: Date | null;
            response_name: string | null;
            response_choice: ClientResponseChoice | null;
            response_note: string | null;
          }[]
        >`select r.id,r.company_id,c.company_name,r.kind,r.title,r.snapshot,r.status,
            r.expires_at,r.created_at,r.submitted_at,r.response_name,r.response_choice,r.response_note
          from client_response_requests r join companies c on c.id=r.company_id
          order by r.created_at desc,r.id limit 100`;
        return rows.map((row) => ({
          id: row.id,
          companyId: row.company_id,
          companyName: row.company_name,
          kind: row.kind,
          title: row.title,
          snapshot: row.snapshot,
          status: row.status,
          createdAt: new Date(row.created_at).toISOString(),
          expiresAt: new Date(row.expires_at).toISOString(),
          submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
          responseName: row.response_name,
          responseChoice: row.response_choice,
          responseNote: row.response_note,
        }));
      });
    },

    revoke(actor: AuthenticatedActor, id: string) {
      return runAdmin<boolean | null>(actor, true, async (tx, userId) => {
        if (!(await migrationAvailable(tx))) return null;
        if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
        const rows = await tx<{ id: string }[]>`
          update client_response_requests
          set status='revoked',revoked_at=clock_timestamp(),revoked_by=${userId}
          where id=${id} and status='open' and expires_at > clock_timestamp()
          returning id`;
        return rows.length === 1;
      });
    },

    async getPublic(token: string, now: string) {
      if (linksPaused() || !clientResponseTokenSchema.safeParse(token).success)
        return { state: "unavailable" as const };
      if (!(await migrationAvailable(sql))) return { state: "unavailable" as const };
      const hash = await hashClientResponseToken(token);
      const [row] = await sql<
        {
          id: string;
          kind: ClientResponseKind;
          title: string;
          snapshot: ClientRequestSnapshot;
          status: ClientRequestStatus;
          expires_at: Date;
        }[]
      >`select id,kind,title,snapshot,status,expires_at
        from client_response_requests where token_hash=${hash}`;
      if (!row) return { state: "unavailable" as const };
      return publicRequestState(
        {
          id: row.id,
          kind: row.kind,
          title: row.title,
          snapshot: row.snapshot,
          status: row.status,
          expiresAt: new Date(row.expires_at).toISOString(),
        },
        now,
      );
    },

    submit(token: string, input: unknown, now: string): Promise<boolean> {
      const execute = async (tx: Tx) => {
        if (
          linksPaused() ||
          !clientResponseTokenSchema.safeParse(token).success ||
          !Number.isFinite(Date.parse(now))
        )
          return false;
        await assertApplicationWriteSchema(tx);
        if (!(await migrationAvailable(tx))) return false;
        const hash = await hashClientResponseToken(token);
        const [row] = await tx<
          {
            id: string;
            company_id: string;
            kind: ClientResponseKind;
            status: ClientRequestStatus;
            expires_at: Date;
          }[]
        >`select id,company_id,kind,status,expires_at from client_response_requests
          where token_hash=${hash} for update`;
        if (!row || row.status !== "open" || new Date(row.expires_at).getTime() <= Date.parse(now))
          return false;
        const response = normalizeClientResponseSubmission(input, row.kind);
        const updated = await tx<{ id: string }[]>`
          update client_response_requests set status='submitted',submitted_at=${now}::timestamptz,
            response_name=${response.name},response_choice=${response.choice},response_note=${response.note}
          where id=${row.id} and status='open' and expires_at > ${now}::timestamptz
          returning id`;
        if (updated.length !== 1) return false;
        await tx`insert into timeline_events(company_id,event_type,actor_type,actor_id,description,metadata)
          values(${row.company_id},'client_response_submitted','system',null,
            '客戶已透過安全連結回覆公司資料或期限確認。',
            ${tx.json({ requestId: row.id, kind: row.kind, choice: response.choice })})`;
        return true;
      };
      return (
        "begin" in sql
          ? sql.begin("isolation level read committed", execute)
          : sql.savepoint(execute)
      ) as Promise<boolean>;
    },
  };
}
