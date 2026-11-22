import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";

import { parseEntityId } from "@/lib/entity-id";
import type { AnnualReturnRepository } from "./repository";
import type { AnnualReturnCase, AnnualReturnStatus, PaymentStatus } from "./types";
import { awaitingInternalReview, outstandingForClient } from "./outstanding";

/**
 * The client-facing half of the annual return.
 *
 * Everything else in this feature resolves a staff actor: `getCurrentAnnualReturnActor`
 * calls `requireStaffActor`, so a Client sign-in was refused by every read. The
 * documents feature already serves Client actors — `authorizeCompany` routes them
 * through `requireClientCompanyAccess` — but a client had no way to discover a case
 * id, so the one surface built for them was unreachable.
 *
 * Scope comes from `client_company_memberships` and nothing else. A caller cannot
 * name a company; the membership list is resolved from the request and used as the
 * filter, so there is no id for a client to tamper with.
 */
export type ClientPortalCaseSummary = {
  id: string;
  companyId: string;
  companyName: string;
  returnYear: number;
  filingDueDate: string;
  currentStatus: AnnualReturnStatus;
  outstandingRequiredItems: number;
  /** Sent by the client, waiting on us. Never counted as outstanding. */
  awaitingOurReviewItems: number;
  paymentStatus: PaymentStatus | null;
};

/** What a client may see of their own filing. No staff assignment, no risk grade. */
export type ClientPortalCaseDetail = {
  id: string;
  companyId: string;
  companyName: string;
  returnYear: number;
  madeUpDate: string;
  filingDueDate: string;
  currentStatus: AnnualReturnStatus;
  filingReference: string | null;
  completedAt: string | null;
  checklist: Array<{
    id: string;
    itemLabel: string;
    required: boolean;
    status: AnnualReturnCase["checklist"][number]["status"];
    dueDate: string;
  }>;
  payment: {
    invoiceNumber: string;
    amount: number;
    currency: "HKD";
    status: PaymentStatus;
    dueDate: string;
  } | null;
};

export type ClientPortalCasePage = {
  cases: ClientPortalCaseSummary[];
  nextCursor: string | null;
};

const CLIENT_PORTAL_PAGE_SIZE = 50;
const caseListInput = z.object({ cursor: z.string().min(1).max(4096).optional() }).strict();

export type ClientPortalDependencies = {
  repository: Pick<AnnualReturnRepository, "listCases" | "listCasePage">;
  listCompanyIds(): Promise<string[]>;
};

function toSummary(case_: AnnualReturnCase): ClientPortalCaseSummary {
  return {
    id: case_.id,
    companyId: case_.companyId,
    companyName: case_.companyName,
    returnYear: case_.returnYear,
    filingDueDate: case_.filingDueDate,
    currentStatus: case_.currentStatus,
    // Excludes Received: a document the client has sent is our work now, and
    // counting it here is what produced "we are still waiting on N documents
    // from you" for documents already in hand.
    outstandingRequiredItems: outstandingForClient(case_.checklist).length,
    awaitingOurReviewItems: awaitingInternalReview(case_.checklist).length,
    paymentStatus: case_.payment?.status ?? null,
  };
}

export async function listClientPortalCasesForActor(
  dependencies: ClientPortalDependencies,
  cursor?: string,
): Promise<ClientPortalCasePage> {
  const companyIds = await dependencies.listCompanyIds();
  if (companyIds.length === 0) return { cases: [], nextCursor: null };

  const { cases, nextCursor } = await dependencies.repository.listCasePage({
    companyIds,
    ...(cursor ? { cursor } : {}),
    limit: CLIENT_PORTAL_PAGE_SIZE,
  });
  return { cases: cases.map(toSummary), nextCursor };
}

export async function getClientPortalCaseForActor(
  input: { caseId: string },
  dependencies: ClientPortalDependencies,
): Promise<ClientPortalCaseDetail | null> {
  const companyIds = await dependencies.listCompanyIds();
  if (companyIds.length === 0) return null;

  // Filtered by membership rather than fetched by id and checked afterwards, so a
  // case outside the client's companies is not read at all.
  const [case_] = await dependencies.repository.listCases({
    companyIds,
    caseIds: [input.caseId],
    limit: 1,
  });
  return case_ ? toClientDetail(case_) : null;
}

/**
 * Projected rather than returned whole.
 *
 * AnnualReturnCase is the internal staff record: it carries ownerId/ownerName,
 * reviewerId/reviewerName and riskLevel — who inside the firm is handling the
 * file and how badly the firm thinks it is going. An earlier version of this
 * handed that object straight to the client because the staff detail view
 * happened to take the same type. A client sees their filing, not the firm's
 * internal assignment and grading of it.
 */
function toClientDetail(case_: AnnualReturnCase): ClientPortalCaseDetail {
  return {
    id: case_.id,
    companyId: case_.companyId,
    companyName: case_.companyName,
    returnYear: case_.returnYear,
    madeUpDate: case_.madeUpDate,
    filingDueDate: case_.filingDueDate,
    currentStatus: case_.currentStatus,
    filingReference: case_.filingReference,
    completedAt: case_.completedAt,
    checklist: case_.checklist.map((item) => ({
      id: item.id,
      itemLabel: item.itemLabel,
      required: item.required,
      status: item.status,
      dueDate: item.dueDate,
    })),
    payment: case_.payment
      ? {
          invoiceNumber: case_.payment.invoiceNumber,
          amount: case_.payment.amount,
          currency: case_.payment.currency,
          status: case_.payment.status,
          dueDate: case_.payment.dueDate,
        }
      : null,
  };
}

const loadClientPortalDependencies = createServerOnlyFn(async (cursor?: string) => {
  const [
    { getRequest },
    { listActiveClientCompanyIds },
    { createAnnualReturnRepository, decodeCaseCursor },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("./repository"),
  ]);
  if (cursor !== undefined) {
    const position = decodeCaseCursor(cursor);
    if (
      !position ||
      !parseEntityId(position.id) ||
      position.dueDate.startsWith("0000") ||
      !z.iso.date().safeParse(position.dueDate).success
    ) {
      throw new Error("Invalid client portal page cursor.");
    }
  }
  const request = getRequest();
  return {
    repository: createAnnualReturnRepository(),
    listCompanyIds: () => listActiveClientCompanyIds(request),
  };
});

async function withClientPortalDependencies<T>(
  handler: (dependencies: ClientPortalDependencies) => Promise<T>,
  cursor?: string,
): Promise<T> {
  const dependencies = await loadClientPortalDependencies(cursor);

  try {
    return await handler(dependencies);
  } finally {
    await dependencies.repository.close();
  }
}

export const listClientPortalCases = createServerFn({ method: "GET" })
  .validator(caseListInput.optional())
  .handler(({ data }) =>
    withClientPortalDependencies(
      (dependencies) => listClientPortalCasesForActor(dependencies, data?.cursor),
      data?.cursor,
    ),
  );

export const getClientPortalCase = createServerFn({ method: "GET" })
  .validator(z.object({ caseId: z.string().guid() }).strict())
  .handler(({ data }) =>
    withClientPortalDependencies((dependencies) => getClientPortalCaseForActor(data, dependencies)),
  );
