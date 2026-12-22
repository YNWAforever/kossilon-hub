import type postgres from "postgres";
import {
  createDocumentRepository,
  type DocumentRepository,
  type PrivateDocument,
} from "@/features/documents/repository";
import {
  canApproveDocument,
  canReturnDocument,
  documentSafetyOf,
} from "@/features/documents/safety";
import { DocumentVersionConflictError } from "@/features/documents/version-conflict";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { createAnnualReturnRepository, type AnnualReturnRepository } from "./repository";
import type { AnnualReturnAction } from "./permissions";
import type { AnnualReturnCase, AnnualReturnChecklistItem } from "./types";

type EvidenceSqlClient = SqlClient | postgres.TransactionSql;
type EvidenceTransaction = postgres.TransactionSql;

export type ReviewAnnualReturnEvidenceInput = {
  caseId: string;
  documentId: string;
  expectedDocumentVersionId: string;
  checklistItemId?: string;
  decision: "verified" | "rejected";
  reason?: string;
  actorId: string;
};

export type AnnualReturnEvidenceService = {
  reviewEvidence(input: ReviewAnnualReturnEvidenceInput): Promise<{
    document: PrivateDocument;
    caseItem: AnnualReturnCase;
  }>;
  acceptFilingReceipt(input: {
    caseId: string;
    documentId: string;
    filingReference: string;
    actorId: string;
  }): Promise<AnnualReturnCase>;
};

export type AnnualReturnEvidenceServiceDependencies = {
  sql?: EvidenceSqlClient;
  documentRepositoryFactory?: (sql: EvidenceSqlClient) => DocumentRepository;
  annualReturnRepositoryFactory?: (sql: EvidenceSqlClient) => AnnualReturnRepository;
};

const checklistEvidenceCategories = new Set(["identity", "registry", "signature", "other"]);

function withTransaction<T>(
  client: EvidenceSqlClient,
  handler: (transaction: EvidenceTransaction) => Promise<T>,
): Promise<T> {
  return "begin" in client
    ? (client.begin(handler) as Promise<T>)
    : handler(client as EvidenceTransaction);
}

function requireDocumentForCase(
  document: PrivateDocument | null,
  caseItem: AnnualReturnCase | null,
  caseId: string,
  returning = false,
): { document: PrivateDocument; caseItem: AnnualReturnCase } {
  if (!document) {
    throw new Error("Document not found.");
  }
  if (!caseItem) {
    throw new Error("Annual return case not found.");
  }
  if (document.caseId !== caseId || document.companyId !== caseItem.companyId) {
    throw new Error("Document does not belong to this annual return case.");
  }
  if (document.uploadStatus !== "available" && !(returning && canReturnDocument(document))) {
    throw new Error("Only available documents may be reviewed.");
  }

  return { document, caseItem };
}

async function withEvidenceRepositories<T>(
  client: EvidenceSqlClient,
  dependencies: Required<
    Pick<
      AnnualReturnEvidenceServiceDependencies,
      "documentRepositoryFactory" | "annualReturnRepositoryFactory"
    >
  >,
  handler: (documents: DocumentRepository, annualReturns: AnnualReturnRepository) => Promise<T>,
): Promise<T> {
  return withTransaction(client, async (transaction) => {
    const documents = dependencies.documentRepositoryFactory(transaction);
    const annualReturns = dependencies.annualReturnRepositoryFactory(transaction);

    try {
      return await handler(documents, annualReturns);
    } finally {
      await Promise.all([documents.close(), annualReturns.close()]);
    }
  });
}

export function createAnnualReturnEvidenceService(
  dependencies: AnnualReturnEvidenceServiceDependencies = {},
): AnnualReturnEvidenceService {
  const sql = dependencies.sql ?? getSqlClient();
  const repositoryFactories = {
    documentRepositoryFactory:
      dependencies.documentRepositoryFactory ??
      ((client: EvidenceSqlClient) => createDocumentRepository({ sql: client })),
    annualReturnRepositoryFactory:
      dependencies.annualReturnRepositoryFactory ??
      ((client: EvidenceSqlClient) => createAnnualReturnRepository({ sql: client })),
  };

  return {
    reviewEvidence(input) {
      return withEvidenceRepositories(
        sql,
        repositoryFactories,
        async (documents, annualReturns) => {
          const [document, caseItem] = await Promise.all([
            documents.getDocument(input.documentId),
            annualReturns.getCase(input.caseId),
          ]);

          const returning = input.decision === "rejected";
          const validated = requireDocumentForCase(document, caseItem, input.caseId, returning);
          if (
            !input.expectedDocumentVersionId ||
            validated.document.currentVersionId !== input.expectedDocumentVersionId
          )
            throw new DocumentVersionConflictError();

          if (validated.document.reviewStatus !== "pending") {
            throw new Error("Document has already been reviewed.");
          }

          /**
           * The same gate as `reviewDocument` in documents/server-fns.ts, on the
           * path that is actually used.
           *
           * That one held the only production caller of `canApproveDocument`,
           * and nothing calls it: /documents and /payments both review through
           * `reviewAnnualReturnEvidenceAction`, which lands here. So Phase A's
           * rule -- an approval is what later releases a file into a filing
           * package, and it requires genuine scan evidence -- was enforced on a
           * door nobody opens and absent from the one everybody does.
           *
           * Checked before `assertCanMutateCase` and before any write, so a
           * refusal changes nothing.
           */
          if (
            !canApproveDocument(documentSafetyOf(validated.document)) &&
            !(returning && canReturnDocument(validated.document))
          ) {
            throw new Error(
              "Document safety is unverified, so it cannot be approved or rejected until a genuine scan completes.",
            );
          }

          let action: AnnualReturnAction;
          let checklistItem: AnnualReturnChecklistItem | undefined;

          if (validated.document.category === "payment") {
            if (input.checklistItemId) {
              throw new Error("Payment evidence cannot target a checklist item.");
            }
            action = "update_payment";
          } else if (validated.document.category === "receipt") {
            if (input.checklistItemId) {
              throw new Error("Receipt evidence cannot target a checklist item.");
            }
            action = "update_filing_proof";
          } else {
            if (!checklistEvidenceCategories.has(validated.document.category)) {
              throw new Error("Document category is not reviewable annual return evidence.");
            }
            if (!input.checklistItemId) {
              throw new Error("Checklist evidence requires a checklist item.");
            }
            if (
              validated.document.checklistItemId &&
              validated.document.checklistItemId !== input.checklistItemId
            ) {
              throw new Error("Document was submitted for a different checklist item.");
            }
            checklistItem = validated.caseItem.checklist.find(
              (item) => item.id === input.checklistItemId,
            );
            if (!checklistItem) {
              throw new Error("Checklist item does not belong to this annual return case.");
            }
            action = "update_checklist";
          }

          await annualReturns.assertCanMutateCase(input.caseId, input.actorId, action);

          const lockedCaseItem = await annualReturns.getCase(input.caseId);
          if (!lockedCaseItem) {
            throw new Error("Annual return case not found.");
          }
          if (lockedCaseItem.companyId !== validated.document.companyId) {
            throw new Error("Document does not belong to this annual return case.");
          }
          if (checklistItem) {
            checklistItem = lockedCaseItem.checklist.find((item) => item.id === checklistItem?.id);
            if (!checklistItem) {
              throw new Error("Checklist item does not belong to this annual return case.");
            }
          }

          const reviewedDocument = await documents.reviewDocument({
            documentId: input.documentId,
            expectedVersionId: input.expectedDocumentVersionId,
            reviewerId: input.actorId,
            decision: input.decision,
            reason: input.reason,
          });

          let updatedCase = lockedCaseItem;
          if (validated.document.category === "payment") {
            const acceptedProofId = lockedCaseItem.payment?.paymentProofDocumentId;
            const preservesAcceptedProof =
              input.decision === "rejected" &&
              acceptedProofId !== null &&
              acceptedProofId !== undefined &&
              acceptedProofId !== input.documentId;

            // File verification establishes evidence quality. Actual amounts and
            // receipt dates are recorded/reviewed by the payment evidence service.
            if (input.decision === "rejected" && !preservesAcceptedProof) {
              updatedCase = await annualReturns.updatePayment({
                caseId: input.caseId,
                status: "Payment pending",
                paymentProofDocumentId: null,
                actorId: input.actorId,
              });
            }
          } else if (validated.document.category !== "receipt" && checklistItem) {
            const preservesAcceptedProof =
              input.decision === "rejected" &&
              checklistItem.status === "Verified" &&
              checklistItem.documentId !== null &&
              checklistItem.documentId !== input.documentId;

            if (!preservesAcceptedProof) {
              updatedCase = await annualReturns.updateChecklistItem({
                caseId: input.caseId,
                itemId: checklistItem.id,
                status: input.decision === "verified" ? "Verified" : "Rejected",
                documentId: input.documentId,
                actorId: input.actorId,
              });

              /**
               * The requirement instances on this item are satisfied here, in the
               * same transaction that accepted the document.
               *
               * Nothing wrote requirement_evidence_links outside migration 0026's
               * one-shot backfill, so every instance created at runtime after it
               * was permanently `outstanding` -- a document could be uploaded,
               * scanned and approved and the requirement still reported the
               * client as owing it.
               *
               * On the verified decision only. A rejection is not evidence, and
               * a link is the record of why a document was accepted.
               */
              if (input.decision === "verified") {
                await annualReturns.linkRequirementEvidence({
                  caseId: input.caseId,
                  checklistItemId: checklistItem.id,
                  documentId: input.documentId,
                  linkedBy: input.actorId,
                });
              }
            }
          }

          return {
            document: reviewedDocument,
            caseItem: updatedCase,
          };
        },
      );
    },

    acceptFilingReceipt(input) {
      return withEvidenceRepositories(
        sql,
        repositoryFactories,
        async (documents, annualReturns) => {
          const [document, caseItem] = await Promise.all([
            documents.getDocument(input.documentId),
            annualReturns.getCase(input.caseId),
          ]);

          const validated = requireDocumentForCase(document, caseItem, input.caseId);

          if (validated.document.category !== "receipt") {
            throw new Error("Filing confirmation must use a receipt document.");
          }
          if (validated.document.reviewStatus !== "verified") {
            throw new Error("Filing receipt must be verified before acceptance.");
          }

          const filingReference = input.filingReference.trim();
          await annualReturns.assertCanMutateCase(
            input.caseId,
            input.actorId,
            "update_filing_proof",
          );

          if (
            validated.caseItem.filingReference !== null ||
            validated.caseItem.confirmationDocumentId !== null
          ) {
            if (
              validated.caseItem.filingReference === filingReference &&
              validated.caseItem.confirmationDocumentId === input.documentId
            ) {
              return validated.caseItem;
            }

            throw new Error("Filing receipt has already been accepted.");
          }

          return annualReturns.updateFilingProof({
            caseId: input.caseId,
            filingReference,
            confirmationDocumentId: input.documentId,
            actorId: input.actorId,
          });
        },
      );
    },
  };
}
