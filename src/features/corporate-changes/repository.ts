import type postgres from "postgres";
import {
  createSqlClient,
  getSqlClient,
  type CreateSqlClientOptions,
  type SqlClient,
} from "@/server/db/client";
import { createClientRepository } from "@/features/clients/repository";
import { rethrowClientWriteError } from "@/features/clients/errors";
import { lockStaffLifecycleShared } from "@/features/auth/staff-lifecycle";
import { lockActiveStaffUser } from "@/features/auth/staff-state";
import { ensureWorkItemForEvent } from "@/features/work-items/repository";
import { CorporateChangeRequestNotFoundError } from "./errors";
import { createCorporateChangeRequestSchema } from "./create-input";
import type { IncorporationReadScope } from "@/features/incorporation/authorization";
import {
  caseListSearchPattern,
  finishCaseListPage,
  type PreparedCaseListQuery,
  type CaseListPage,
} from "@/features/incorporation/case-list-query";
import { checklistLabelsFor, isAllowedCorporateChangeStatusTransition } from "./workflow";
import type {
  CancelRequestInput,
  CompleteRequestInput,
  CorporateChangeChecklistItem,
  CorporateChangeRequest,
  CorporateChangeRequestDetail,
  CorporateChangeRequestSummary,
  CorporateChangeType,
  CreateCorporateChangeRequestInput,
  IdentificationType,
  ListCorporateChangeRequestsFilter,
  TransitionStatusInput,
  UpdateChecklistItemStatusInput,
} from "./types";

// `QueryClient` is not exported from `@/server/db/client` — every sibling repository
// (clients/repository.ts, work-items/repository.ts) defines this union locally instead
// of importing it. Follow that established convention here.
type QueryClient = SqlClient | postgres.TransactionSql;

type TransactionSqlClient = postgres.TransactionSql;

function withTransaction<T>(
  client: QueryClient,
  handler: (tx: TransactionSqlClient) => Promise<T>,
): Promise<T> {
  const admitted = async (tx: TransactionSqlClient): Promise<T> => {
    await lockStaffLifecycleShared(tx);
    return handler(tx);
  };
  if ("begin" in client) {
    return client.begin(admitted) as Promise<T>;
  }

  return admitted(client);
}

type RequestRow = {
  id: string;
  company_id: string;
  change_type: CorporateChangeType;
  status: CorporateChangeRequest["status"];
  owner_id: string;
  quoted_fee: string;
  current_name_en: string | null;
  current_name_zh: string | null;
  new_name_en: string | null;
  new_name_zh: string | null;
  transferor_shareholding_id: string | null;
  transferee_shareholding_id: string | null;
  transferee_new_shareholder_name: string | null;
  transferee_new_shareholder_address: string | null;
  shares_transferred: number | null;
  consideration: string | null;
  stamp_duty_amount: string | null;
  officer_id: string | null;
  officer_action: CorporateChangeRequest["officerAction"];
  new_officer_type: CorporateChangeRequest["newOfficerType"];
  new_officer_name: string | null;
  new_officer_identification_type: CorporateChangeRequest["newOfficerIdentificationType"];
  new_officer_identification_number: string | null;
  new_officer_address: string | null;
  effective_date: string | Date | null;
  current_registered_office: string | null;
  new_registered_office: string | null;
  completed_at: string | Date | null;
  created_at: string | Date;
  updated_at: string | Date;
};

type ActiveShareholdingRow = {
  id: string;
  company_id: string;
  number_of_shares: number;
  share_class: string;
  cessation_date: string | null;
};

type ChecklistRow = {
  id: string;
  request_id: string;
  item_label: string;
  required: boolean;
  status: CorporateChangeChecklistItem["status"];
  note: string | null;
  received_at: string | Date | null;
  verified_at: string | Date | null;
};

type RequestSummaryRow = Pick<
  RequestRow,
  "id" | "company_id" | "change_type" | "status" | "owner_id" | "quoted_fee" | "created_at"
> & { company_name: string };

function iso(value: string | Date): string {
  return typeof value === "string" ? value : value.toISOString();
}

function dateOnly(value: string | Date): string {
  return iso(value).slice(0, 10);
}

function mapRequest(row: RequestRow): CorporateChangeRequest {
  return {
    id: row.id,
    companyId: row.company_id,
    changeType: row.change_type,
    status: row.status,
    ownerId: row.owner_id,
    quotedFee: Number(row.quoted_fee),
    currentNameEn: row.current_name_en,
    currentNameZh: row.current_name_zh,
    newNameEn: row.new_name_en,
    newNameZh: row.new_name_zh,
    transferorShareholdingId: row.transferor_shareholding_id,
    transfereeShareholdingId: row.transferee_shareholding_id,
    transfereeNewShareholderName: row.transferee_new_shareholder_name,
    transfereeNewShareholderAddress: row.transferee_new_shareholder_address,
    sharesTransferred: row.shares_transferred,
    consideration: row.consideration === null ? null : Number(row.consideration),
    stampDutyAmount: row.stamp_duty_amount === null ? null : Number(row.stamp_duty_amount),
    officerId: row.officer_id,
    officerAction: row.officer_action,
    newOfficerType: row.new_officer_type,
    newOfficerName: row.new_officer_name,
    newOfficerIdentificationType: row.new_officer_identification_type,
    newOfficerIdentificationNumber: row.new_officer_identification_number,
    newOfficerAddress: row.new_officer_address,
    effectiveDate: row.effective_date ? dateOnly(row.effective_date) : null,
    currentRegisteredOffice: row.current_registered_office,
    newRegisteredOffice: row.new_registered_office,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

function mapChecklistItem(row: ChecklistRow): CorporateChangeChecklistItem {
  return {
    id: row.id,
    requestId: row.request_id,
    itemLabel: row.item_label,
    required: row.required,
    status: row.status,
    note: row.note,
    receivedAt: row.received_at ? iso(row.received_at) : null,
    verifiedAt: row.verified_at ? iso(row.verified_at) : null,
  };
}

const REQUEST_COLUMNS = `
  id, company_id, change_type, status, owner_id, quoted_fee,
  current_name_en, current_name_zh, new_name_en, new_name_zh,
  transferor_shareholding_id, transferee_shareholding_id,
  transferee_new_shareholder_name, transferee_new_shareholder_address,
  shares_transferred, consideration, stamp_duty_amount,
  officer_id, officer_action, new_officer_type, new_officer_name,
  new_officer_identification_type, new_officer_identification_number, new_officer_address,
  effective_date, current_registered_office, new_registered_office,
  completed_at, created_at, updated_at
`;

export interface CorporateChangeRequestRepository {
  listRequestPage(
    scope: IncorporationReadScope,
    query: PreparedCaseListQuery,
  ): Promise<CaseListPage<CorporateChangeRequestSummary>>;
  listRequests(filter: ListCorporateChangeRequestsFilter): Promise<CorporateChangeRequestSummary[]>;
  getRequest(requestId: string): Promise<CorporateChangeRequestDetail>;
  createRequest(input: CreateCorporateChangeRequestInput): Promise<CorporateChangeRequestDetail>;
  updateChecklistItemStatus(
    input: UpdateChecklistItemStatusInput,
  ): Promise<CorporateChangeRequestDetail>;
  transitionStatus(input: TransitionStatusInput): Promise<CorporateChangeRequestDetail>;
  cancelRequest(input: CancelRequestInput): Promise<CorporateChangeRequestDetail>;
  completeRequest(input: CompleteRequestInput): Promise<CorporateChangeRequestDetail>;
  getCompanyTeamId(companyId: string): Promise<string>;
  close(): Promise<void>;
}

export type CreateCorporateChangeRequestRepositoryOptions = CreateSqlClientOptions & {
  sql?: QueryClient;
};

export function createCorporateChangeRequestRepository(
  databaseUrl?: string,
  options: CreateCorporateChangeRequestRepositoryOptions = {},
): CorporateChangeRequestRepository {
  const sql = options.sql ?? (databaseUrl ? createSqlClient(databaseUrl, options) : getSqlClient());
  const ownsClient = !options.sql && Boolean(databaseUrl);

  async function listRequestPage(scope: IncorporationReadScope, query: PreparedCaseListQuery) {
    const expression = sql.unsafe(
      query.sort === "company"
        ? 'lower(p.company_name) collate "C"'
        : query.sort === "due"
          ? "coalesce(p.due_date::text, '9999-12-31')"
          : `to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
    );
    const direction = sql.unsafe(query.sort === "created" ? "desc" : "asc");
    const comparison = sql.unsafe(query.sort === "created" ? "<" : ">");
    const pattern = caseListSearchPattern(query.q);
    const rows = await sql<
      (RequestSummaryRow & { sort_value: string; owner_name: string; due_date: string | null })[]
    >`
      select p.*, ${expression} sort_value from (
        select r.id, r.company_id, r.change_type, r.status, r.owner_id, r.quoted_fee, r.created_at,
          c.company_name, u.name owner_name,
          (select (min(w.sla_due_at) at time zone 'Asia/Hong_Kong')::date from work_items w
            where w.corporate_change_request_id = r.id and w.status in ('open', 'in_progress', 'blocked')
              and (${scope.kind === "all"} or w.team_id = ${scope.teamId ?? null}::uuid)) due_date
        from corporate_change_requests r join companies c on c.id = r.company_id join users u on u.id = r.owner_id
        where (${scope.kind === "all"} or c.assigned_team_id = ${scope.teamId ?? null}::uuid)
      ) p
      where (${query.status ?? null}::text is null or p.status = ${query.status ?? null})
        and (${query.changeType ?? null}::text is null or p.change_type = ${query.changeType ?? null})
        and (${query.ownerId ?? null}::uuid is null or p.owner_id = ${query.ownerId ?? null}::uuid)
        and (${pattern}::text is null or p.company_name ilike ${pattern} escape '\\')
        and (${query.dueFrom ?? null}::date is null or p.due_date >= ${query.dueFrom ?? null}::date)
        and (${query.dueTo ?? null}::date is null or p.due_date <= ${query.dueTo ?? null}::date)
        and (${query.cursor === null} or (${expression}, p.id) ${comparison} (${query.cursor?.value ?? null}::text, ${query.cursor?.id ?? null}::uuid))
      order by ${expression} ${direction}, p.id ${direction} limit ${query.limit + 1}
    `;
    return finishCaseListPage(rows, query, (row) => ({
      id: row.id,
      companyId: row.company_id,
      changeType: row.change_type,
      status: row.status,
      ownerId: row.owner_id,
      quotedFee: Number(row.quoted_fee),
      createdAt: iso(row.created_at),
      companyName: row.company_name,
      ownerName: row.owner_name,
      dueDate: row.due_date ? dateOnly(row.due_date) : null,
    }));
  }

  async function hydrateOrThrow(
    tx: TransactionSqlClient,
    requestId: string,
  ): Promise<CorporateChangeRequestDetail> {
    const rows = await tx<(RequestRow & { company_name: string })[]>`
      select ${sql.unsafe(REQUEST_COLUMNS)},
        (select company_name from companies where companies.id = company_id) company_name
      from corporate_change_requests where id = ${requestId}
    `;
    const [row] = rows;
    if (!row) throw new CorporateChangeRequestNotFoundError();

    const checklistRows = await tx<ChecklistRow[]>`
      select id, request_id, item_label, required, status, note, received_at, verified_at
      from corporate_change_checklist_items
      where request_id = ${requestId}
      order by created_at asc
    `;

    return {
      ...mapRequest(row),
      companyName: row.company_name,
      checklistItems: checklistRows.map(mapChecklistItem),
    };
  }

  async function listRequests(
    filter: ListCorporateChangeRequestsFilter,
  ): Promise<CorporateChangeRequestSummary[]> {
    const rows = await sql<RequestSummaryRow[]>`
      select r.id, r.company_id, r.change_type, r.status, r.owner_id, r.quoted_fee, r.created_at,
             c.company_name
      from corporate_change_requests r
      join companies c on c.id = r.company_id
      where (${filter.changeType ?? null}::text is null or r.change_type = ${filter.changeType ?? null})
        and (${filter.status ?? null}::text is null or r.status = ${filter.status ?? null})
        and (${filter.teamId ?? null}::uuid is null or c.assigned_team_id = ${filter.teamId ?? null})
      order by r.created_at desc
    `;

    return rows.map((row) => ({
      id: row.id,
      companyId: row.company_id,
      changeType: row.change_type,
      status: row.status,
      ownerId: row.owner_id,
      quotedFee: Number(row.quoted_fee),
      createdAt: iso(row.created_at),
      companyName: row.company_name,
    }));
  }

  async function getRequest(requestId: string): Promise<CorporateChangeRequestDetail> {
    return withTransaction(sql, (tx) => hydrateOrThrow(tx, requestId));
  }

  async function getCompanyTeamId(companyId: string): Promise<string> {
    const rows = await sql<{ assigned_team_id: string }[]>`
      select assigned_team_id from companies where id = ${companyId}
    `;
    if (!rows[0]) throw new Error("Company not found.");
    return rows[0].assigned_team_id;
  }

  /**
   * A share transfer names its holdings by ID only, and the FK on
   * corporate_change_requests does not tie them to the request's company. Without
   * this, a request for company A could name company B's holding and completing it
   * would rewrite B's register. A ceased holding has no shares left to transfer: its
   * row keeps the historical count, so it must not be spent again.
   */
  async function readActiveShareholding(
    tx: TransactionSqlClient,
    companyId: string,
    shareholdingId: string,
    role: "Transferor" | "Transferee",
    options: { forUpdate: boolean },
  ) {
    const rows = options.forUpdate
      ? await tx<ActiveShareholdingRow[]>`
          select id, company_id, number_of_shares, share_class, cessation_date::text
          from shareholdings where id = ${shareholdingId} for update`
      : await tx<ActiveShareholdingRow[]>`
          select id, company_id, number_of_shares, share_class, cessation_date::text
          from shareholdings where id = ${shareholdingId}`;
    const row = rows[0];
    if (!row) throw new Error(`${role} shareholding not found.`);
    if (row.company_id !== companyId) {
      throw new Error(`${role} shareholding does not belong to this company.`);
    }
    if (row.cessation_date !== null) throw new Error(`${role} shareholding has ceased.`);
    return row;
  }

  async function createRequest(
    input: CreateCorporateChangeRequestInput,
  ): Promise<CorporateChangeRequestDetail> {
    // Internal callers also use this repository without the RPC validator.
    // Reject malformed transfers before a transaction can create any children.
    if (input.changeType === "share_transfer") {
      input = { ...createCorporateChangeRequestSchema.parse(input), actorId: input.actorId };
    }
    try {
      return await withTransaction(sql, async (tx) => {
        // The actor is also the request and initial work-item owner.
        await lockActiveStaffUser(tx, input.actorId);
        const companyRows = await tx<{ id: string; assigned_team_id: string }[]>`
          select id, assigned_team_id from companies where id = ${input.companyId} for update
        `;
        const company = companyRows[0];
        if (!company) throw new Error("Company not found.");

        let insertedId: string;

        if (input.changeType === "name_change") {
          const rows = await tx<{ id: string }[]>`
            insert into corporate_change_requests (
              company_id, change_type, owner_id, quoted_fee, new_name_en, new_name_zh
            ) values (
              ${input.companyId}, 'name_change', ${input.actorId}, ${input.quotedFee},
              ${input.newNameEn}, ${input.newNameZh}
            ) returning id
          `;
          insertedId = rows[0].id;
        } else if (input.changeType === "share_transfer") {
          await readActiveShareholding(
            tx,
            input.companyId,
            input.transferorShareholdingId,
            "Transferor",
            { forUpdate: false },
          );
          if (input.transfereeShareholdingId) {
            await readActiveShareholding(
              tx,
              input.companyId,
              input.transfereeShareholdingId,
              "Transferee",
              { forUpdate: false },
            );
          }
          const rows = await tx<{ id: string }[]>`
            insert into corporate_change_requests (
              company_id, change_type, owner_id, quoted_fee,
              transferor_shareholding_id, transferee_shareholding_id,
              transferee_new_shareholder_name, transferee_new_shareholder_address,
              shares_transferred, consideration, stamp_duty_amount
            ) values (
              ${input.companyId}, 'share_transfer', ${input.actorId}, ${input.quotedFee},
              ${input.transferorShareholdingId}, ${input.transfereeShareholdingId},
              ${input.transfereeNewShareholderName}, ${input.transfereeNewShareholderAddress},
              ${input.sharesTransferred}, ${input.consideration}, ${input.stampDutyAmount}
            ) returning id
          `;
          insertedId = rows[0].id;
        } else if (input.changeType === "officer_change") {
          const rows = await tx<{ id: string }[]>`
            insert into corporate_change_requests (
              company_id, change_type, owner_id, quoted_fee,
              officer_id, officer_action, new_officer_type, new_officer_name,
              new_officer_identification_type, new_officer_identification_number,
              new_officer_address, effective_date
            ) values (
              ${input.companyId}, 'officer_change', ${input.actorId}, ${input.quotedFee},
              ${input.officerId}, ${input.officerAction}, ${input.newOfficerType}, ${input.newOfficerName},
              ${input.newOfficerIdentificationType}, ${input.newOfficerIdentificationNumber},
              ${input.newOfficerAddress}, ${input.effectiveDate}
            ) returning id
          `;
          insertedId = rows[0].id;
        } else {
          const rows = await tx<{ id: string }[]>`
            insert into corporate_change_requests (
              company_id, change_type, owner_id, quoted_fee, new_registered_office
            ) values (
              ${input.companyId}, 'address_change', ${input.actorId}, ${input.quotedFee},
              ${input.newRegisteredOffice}
            ) returning id
          `;
          insertedId = rows[0].id;
        }

        for (const label of checklistLabelsFor(input.changeType)) {
          await tx`
            insert into corporate_change_checklist_items (request_id, item_label)
            values (${insertedId}, ${label})
          `;
        }

        await ensureWorkItemForEvent(tx, {
          companyId: input.companyId,
          caseType: "corporate_change_request",
          corporateChangeRequestId: insertedId,
          sourceEventKey: `corporate-change:${insertedId}:created`,
          sourceEventType: "corporate_change_request_created",
          workType: "corporate_change_request",
          title: `Process ${input.changeType.replace("_", " ")} request`,
          ownerId: input.actorId,
          teamId: company.assigned_team_id,
        });

        return hydrateOrThrow(tx, insertedId);
      });
    } catch (error) {
      rethrowClientWriteError(error);
    }
  }

  async function updateChecklistItemStatus(
    input: UpdateChecklistItemStatusInput,
  ): Promise<CorporateChangeRequestDetail> {
    return withTransaction(sql, async (tx) => {
      // A finished request's checklist is its record; it does not change after
      // the request is Completed or Cancelled.
      const requests = await tx<{ status: CorporateChangeRequest["status"] }[]>`
        select status from corporate_change_requests where id = ${input.requestId} for update
      `;
      if (!requests[0]) throw new Error("Corporate change request not found.");
      if (requests[0].status === "Completed" || requests[0].status === "Cancelled") {
        throw new Error(
          "Checklist items cannot change after the request is Completed or Cancelled.",
        );
      }
      const rows = await tx<{ id: string }[]>`
        update corporate_change_checklist_items
        set status = ${input.status},
            note = ${input.note},
            received_at = case when ${input.status} = 'Received' then now() else received_at end,
            verified_at = case when ${input.status} = 'Verified' then now() else verified_at end,
            updated_at = now()
        where id = ${input.itemId} and request_id = ${input.requestId}
        returning id
      `;
      if (rows.length === 0) {
        throw new Error("Checklist item not found for this corporate change request.");
      }
      return hydrateOrThrow(tx, input.requestId);
    });
  }

  /**
   * The single cancellation path (M11): the request and its SLA work item close
   * together, whether reached via cancelRequest or transitionStatus.
   */
  async function cancelInTransaction(tx: QueryClient, requestId: string) {
    await tx`
      update corporate_change_requests set status = 'Cancelled', updated_at = now()
      where id = ${requestId}
    `;
    await tx`
      update work_items set status = 'cancelled', updated_at = now()
      where corporate_change_request_id = ${requestId}
    `;
  }

  async function transitionStatus(
    input: TransitionStatusInput,
  ): Promise<CorporateChangeRequestDetail> {
    // Completion applies the change to the company record (name, office,
    // officers, shareholdings) and closes the work item; only completeRequest
    // does that. A bare status flip used to hit a raw DB constraint instead.
    if (input.toStatus === "Completed") {
      throw new Error(
        "Complete a corporate change with completeRequest, which applies it to the company record; a status transition cannot complete it.",
      );
    }
    return withTransaction(sql, async (tx) => {
      const rows = await tx<{ status: CorporateChangeRequest["status"] }[]>`
        select status from corporate_change_requests where id = ${input.requestId} for update
      `;
      const current = rows[0];
      if (!current) throw new Error("Corporate change request not found.");
      if (!isAllowedCorporateChangeStatusTransition(current.status, input.toStatus)) {
        throw new Error(`Cannot transition from ${current.status} to ${input.toStatus}.`);
      }

      if (input.toStatus === "Cancelled") {
        await cancelInTransaction(tx, input.requestId);
        return hydrateOrThrow(tx, input.requestId);
      }

      await tx`
        update corporate_change_requests set status = ${input.toStatus}, updated_at = now()
        where id = ${input.requestId}
      `;

      return hydrateOrThrow(tx, input.requestId);
    });
  }

  async function cancelRequest(input: CancelRequestInput): Promise<CorporateChangeRequestDetail> {
    return withTransaction(sql, async (tx) => {
      const rows = await tx<{ status: CorporateChangeRequest["status"] }[]>`
        select status from corporate_change_requests where id = ${input.requestId} for update
      `;
      const current = rows[0];
      if (!current) throw new Error("Corporate change request not found.");
      if (!isAllowedCorporateChangeStatusTransition(current.status, "Cancelled")) {
        throw new Error(`Cannot transition from ${current.status} to Cancelled.`);
      }

      await cancelInTransaction(tx, input.requestId);

      return hydrateOrThrow(tx, input.requestId);
    });
  }

  async function completeRequest(
    input: CompleteRequestInput,
  ): Promise<CorporateChangeRequestDetail> {
    return withTransaction(sql, async (tx) => {
      await tx`select id from corporate_change_requests where id = ${input.requestId} for update`;
      const current = await hydrateOrThrow(tx, input.requestId);

      if (current.status !== "Filed with Registrar") {
        throw new Error(
          `Cannot complete a request from status ${current.status}; it must be Filed with Registrar.`,
        );
      }
      // Completion rewrites the company record, so the document check cannot
      // rest on the screen that offers the button.
      const unverified = current.checklistItems.filter(
        (item) => item.required && item.status !== "Verified",
      ).length;
      if (unverified > 0) throw new Error(`尚有 ${unverified} 項所需文件未核對，未能完成申請。`);

      if (current.changeType === "name_change") {
        await tx`
          update companies set company_name = ${current.newNameEn}, updated_at = now()
          where id = ${current.companyId}
        `;
      } else if (current.changeType === "address_change") {
        await tx`
          update companies set registered_office = ${current.newRegisteredOffice}, updated_at = now()
          where id = ${current.companyId}
        `;
      } else if (current.changeType === "officer_change") {
        const clientsRepository = createClientRepository(undefined, { sql: tx });
        if (current.officerAction === "appoint") {
          await clientsRepository.appointOfficer({
            companyId: current.companyId,
            officerType: current.newOfficerType!,
            name: current.newOfficerName!,
            identificationType: current.newOfficerIdentificationType,
            identificationNumber: current.newOfficerIdentificationNumber,
            address: current.newOfficerAddress,
            appointmentDate: current.effectiveDate!,
            actorId: input.actorId,
          });
        } else if (current.officerAction === "resign") {
          await clientsRepository.ceaseOfficer({
            companyId: current.companyId,
            officerId: current.officerId!,
            cessationDate: current.effectiveDate!,
            actorId: input.actorId,
          });
        } else if (current.officerAction === "detail_change") {
          // The request stores only the fields the requester chose to change; a null field
          // means "leave as-is", not "overwrite with null". Read the officer's current values
          // so unspecified fields survive the update instead of being nulled out.
          const existingOfficerRows = await tx<
            {
              name: string;
              identification_type: IdentificationType | null;
              identification_number: string | null;
              address: string | null;
            }[]
          >`
            select name, identification_type, identification_number, address
            from officers where id = ${current.officerId}
          `;
          const existingOfficer = existingOfficerRows[0];
          if (!existingOfficer) {
            throw new Error("Officer not found for detail_change completion.");
          }

          await clientsRepository.updateOfficerDetails({
            companyId: current.companyId,
            officerId: current.officerId!,
            name: current.newOfficerName ?? existingOfficer.name,
            identificationType:
              current.newOfficerIdentificationType ?? existingOfficer.identification_type,
            identificationNumber:
              current.newOfficerIdentificationNumber ?? existingOfficer.identification_number,
            address: current.newOfficerAddress ?? existingOfficer.address,
            actorId: input.actorId,
          });
        } else {
          throw new Error(`Unhandled officer action: ${String(current.officerAction)}`);
        }
      } else if (current.changeType === "share_transfer") {
        const clientsRepository = createClientRepository(undefined, { sql: tx });

        // Lock both rows in a consistent (lexicographic) order regardless of which is the
        // transferor and which is the transferee: two concurrently-completing share_transfer
        // requests that move shares in opposite directions between the same two holdings would
        // otherwise lock transferor-then-transferee in opposite orders and deadlock.
        // Ownership and activity are re-checked under the lock: the create-time check
        // cannot see a transfer completed in between that ceased this holding.
        const transferorId = current.transferorShareholdingId!;
        const transfereeId = current.transfereeShareholdingId;
        const locked = new Map<string, ActiveShareholdingRow>();
        for (const id of transfereeId ? [transferorId, transfereeId].sort() : [transferorId]) {
          locked.set(
            id,
            await readActiveShareholding(
              tx,
              current.companyId,
              id,
              id === transferorId ? "Transferor" : "Transferee",
              { forUpdate: true },
            ),
          );
        }
        const transferor = locked.get(transferorId)!;

        const remaining = transferor.number_of_shares - current.sharesTransferred!;
        if (remaining < 0)
          throw new Error("Cannot transfer more shares than the transferor holds.");

        if (remaining === 0) {
          // shareholdings.number_of_shares has a `> 0` check constraint (0015), and
          // ceaseShareholding (clients/repository.ts) already establishes the pattern for a
          // fully-divested holding: keep the historical share count and only record when it
          // ceased. Mirror that here instead of zeroing the column, which would violate the
          // constraint and erase the record of how many shares this holder used to have.
          await tx`
            update shareholdings
            set cessation_date = ${current.effectiveDate ?? current.updatedAt.slice(0, 10)},
                updated_at = now()
            where id = ${current.transferorShareholdingId}
          `;
        } else {
          await tx`
            update shareholdings set number_of_shares = ${remaining}, updated_at = now()
            where id = ${current.transferorShareholdingId}
          `;
        }

        if (current.transfereeShareholdingId) {
          await tx`
            update shareholdings
            set number_of_shares = number_of_shares + ${current.sharesTransferred}, updated_at = now()
            where id = ${current.transfereeShareholdingId}
          `;
        } else {
          await clientsRepository.recordShareholding({
            companyId: current.companyId,
            shareholderName: current.transfereeNewShareholderName!,
            shareholderAddress: current.transfereeNewShareholderAddress,
            shareClass: transferor.share_class,
            numberOfShares: current.sharesTransferred!,
            allotmentDate: current.effectiveDate ?? current.updatedAt.slice(0, 10),
            actorId: input.actorId,
          });
        }
      }

      await tx`
        update corporate_change_requests
        set status = 'Completed', completed_at = now(), updated_at = now()
        where id = ${input.requestId}
      `;
      await tx`
        update work_items set status = 'completed', completed_at = now(), updated_at = now()
        where corporate_change_request_id = ${input.requestId}
      `;

      return hydrateOrThrow(tx, input.requestId);
    });
  }

  return {
    listRequestPage,
    listRequests,
    getRequest,
    getCompanyTeamId,
    createRequest,
    updateChecklistItemStatus,
    transitionStatus,
    cancelRequest,
    completeRequest,
    async close() {
      if (ownsClient && "end" in sql) await sql.end();
    },
  };
}
