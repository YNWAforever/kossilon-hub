import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import {
  digestGuidedMigrationToken,
  fingerprintGuidedPreview,
  matchGuidedRows,
  type ExistingCompanyIdentity,
  type GuidedMigrationPreview,
  type GuidedMigrationRow,
  type ImportOwnerCandidate,
} from "./migration";

type Tx = postgres.TransactionSql;
type Query = SqlClient | Tx;

export type GuidedMigrationResult = {
  batchId: string;
  companiesCreated: number;
  filingsCreated: number;
};

async function migrationAvailable(tx: Query) {
  const [row] =
    await tx`select to_regclass('public.portfolio_import_batches') is not null as present`;
  return row?.present === true;
}

async function existingCompanies(
  tx: Query,
  rows: readonly GuidedMigrationRow[],
): Promise<ExistingCompanyIdentity[]> {
  const crs = [...new Set(rows.map((row) => row.cr).filter(Boolean))];
  const brs = [...new Set(rows.map((row) => row.br).filter(Boolean))];
  return tx<ExistingCompanyIdentity[]>`
    select id,cr_number as cr,br_number as br from companies
    where cr_number=any(${crs}::text[]) or br_number=any(${brs}::text[]) order by id`;
}

async function activeOwners(
  tx: Query,
  rows: readonly GuidedMigrationRow[],
): Promise<ImportOwnerCandidate[]> {
  const emails = [...new Set(rows.map((row) => row.ownerEmail).filter(Boolean))];
  const found = await tx<
    { user_id: string; email: string; role: string; team_id: string; active: boolean }[]
  >`select u.id as user_id,u.email,u.role,u.team_id,u.active
    from users u join staff_profiles sp on sp.user_id=u.id
    where lower(u.email)=any(${emails}::text[])
      and u.active and sp.active and u.role=sp.role
      and u.role in ('Admin','Manager','Staff')
      and u.team_id is not null and sp.team_id is not distinct from u.team_id
    order by u.id`;
  return found.map((owner) => ({
    userId: owner.user_id,
    email: owner.email,
    role: owner.role as ImportOwnerCandidate["role"],
    teamId: owner.team_id,
    active: owner.active,
  }));
}

async function buildPreview(
  tx: Query,
  userId: string,
  rows: GuidedMigrationRow[],
): Promise<{ preview: GuidedMigrationPreview; owners: ImportOwnerCandidate[] }> {
  const companies = await existingCompanies(tx, rows);
  const owners = await activeOwners(tx, rows);
  const items = matchGuidedRows(rows, companies, owners);
  return {
    preview: {
      items,
      readyCount: items.filter((item) => item.status === "ready").length,
      token: await fingerprintGuidedPreview(userId, rows, companies, owners),
    },
    owners,
  };
}

export function createGuidedMigrationRepository(sql: Query = getSqlClient()) {
  function run<T>(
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
    preview(actor: AuthenticatedActor, rows: GuidedMigrationRow[]) {
      return run(actor, false, async (tx, userId) =>
        (await migrationAvailable(tx)) ? (await buildPreview(tx, userId, rows)).preview : null,
      );
    },
    apply(
      actor: AuthenticatedActor,
      rows: GuidedMigrationRow[],
      selected: number[],
      token: string,
      sourceSha256: string,
    ) {
      return run<GuidedMigrationResult | null>(actor, true, async (tx, userId) => {
        if (!(await migrationAvailable(tx))) return null;
        if (!/^[a-f0-9]{64}$/.test(sourceSha256)) throw new Error("Invalid source fingerprint");
        await tx`select pg_advisory_xact_lock(hashtext('kossilon:guided-firm-import'))`;
        const fresh = await buildPreview(tx, userId, rows);
        const chosenLines = new Set(selected);
        if (chosenLines.size !== selected.length || chosenLines.size === 0)
          throw new Error("Review selection changed");
        const chosen = fresh.preview.items.filter(
          (item) => item.status === "ready" && chosenLines.has(item.line),
        );
        if (chosen.length !== selected.length || fresh.preview.token !== token)
          throw new Error("Preview changed; reload before applying");
        const ownerByEmail = new Map(
          fresh.owners.map((owner) => [owner.email.toLowerCase(), owner]),
        );
        const draft = chosen.map((item) => ({
          ...item,
          owner: ownerByEmail.get(item.ownerEmail)!,
        }));
        if (draft.some((item) => !item.owner)) throw new Error("Owner changed");
        const created = await tx<{ id: string; cr_number: string }[]>`
          insert into companies ${tx(
            draft.map((item) => ({
              company_name: item.companyName,
              cr_number: item.cr,
              br_number: item.br,
              incorporation_date: item.incorporationDate,
              annual_return_basis_date: item.basisDate,
              registered_office: item.registeredOffice,
              company_secretary: item.companySecretary,
              assigned_owner_id: item.owner.userId,
              assigned_team_id: item.owner.teamId,
            })),
          )}
          returning id,cr_number`;
        if (created.length !== draft.length) throw new Error("Company import was incomplete");
        const companyByCr = new Map(created.map((company) => [company.cr_number, company.id]));
        const filingRows = draft
          .filter((item) => item.returnYear !== null)
          .map((item) => ({
            company_id: companyByCr.get(item.cr)!,
            return_year: item.returnYear!,
            made_up_date: item.madeUpDate!,
            filing_due_date: item.filingDueDate!,
            current_status: "Upcoming",
            owner_id: item.owner.userId,
          }));
        if (filingRows.length > 0) await tx`insert into annual_return_cases ${tx(filingRows)}`;
        const [batch] = await tx<{ id: string }[]>`
          insert into portfolio_import_batches(actor_id,source_sha256,token_sha256,row_count,companies_created,filings_created)
          values(${userId},${sourceSha256},${await digestGuidedMigrationToken(token)},${draft.length},${draft.length},${filingRows.length})
          returning id`;
        await tx`insert into timeline_events ${tx(
          draft.map((item) => ({
            company_id: companyByCr.get(item.cr)!,
            event_type: "portfolio_imported",
            actor_type: "user",
            actor_id: userId,
            description: "已由引導匯入建立公司，日後提醒維持暫停。",
            metadata: tx.json({
              importBatchId: batch.id,
              filingCreated: item.returnYear !== null,
            }),
          })),
        )}`;
        return {
          batchId: batch.id,
          companiesCreated: draft.length,
          filingsCreated: filingRows.length,
        };
      });
    },
  };
}
