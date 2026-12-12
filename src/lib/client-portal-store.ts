import { useSyncExternalStore } from "react";

import { type AnnualReturnCase, getPacketStatus } from "./annual-return-store";
import { demoDate } from "./demo-calendar";

export type ClientPortalDocumentCategory =
  | "identity"
  | "registry"
  | "signature"
  | "payment"
  | "packet"
  | "submission"
  | "receipt"
  | "other";

export type ClientPortalDocumentSource =
  | "client-portal"
  | "staff-packet"
  | "filing-submission"
  | "filing-receipt";

export type ClientPortalDocumentStatus =
  | "required"
  | "uploaded"
  | "superseded"
  | "accepted"
  | "rejected"
  | "generated";

export type ClientPortalActionType =
  | "upload-document"
  | "replace-document"
  | "acknowledge-payment"
  | "approve-packet"
  | "view-receipt"
  | "accept-document"
  | "reject-document"
  | "send-document-review-follow-up"
  | "upload-payment-proof"
  | "attach-payment-proof"
  | "accept-payment-proof"
  | "reject-payment-proof"
  | "send-payment-proof-review-follow-up";

export type ClientPortalDocumentReviewDecision = "accepted" | "rejected";

export const clientPortalReviewReasons = [
  { code: "wrong-file", label: "上載了錯誤的文件" },
  { code: "expired", label: "文件已過期或並非最新版本" },
  { code: "unclear-scan", label: "掃描不清晰或不完整" },
  { code: "name-mismatch", label: "姓名或公司資料不符" },
  { code: "missing-signature", label: "缺少必要簽署" },
  { code: "missing-page", label: "缺少必要頁面或附件" },
  { code: "other", label: "其他問題" },
] as const;

export type ClientPortalReviewReasonCode = (typeof clientPortalReviewReasons)[number]["code"];

export type ClientPortalDocumentReviewRequest =
  | {
      decision: "accepted";
      actor?: string;
    }
  | {
      decision: "rejected";
      reasonCode?: ClientPortalReviewReasonCode;
      note?: string;
      actor?: string;
    };

export type ClientPortalPaymentProofOrigin = "client-portal" | "staff-payments";

export type ClientPortalPaymentProofStatus =
  | "pending-review"
  | "accepted"
  | "rejected"
  | "superseded";

export const clientPortalPaymentProofReviewReasons = [
  { code: "unreadable", label: "證明不清晰、被裁切或不完整" },
  { code: "amount-mismatch", label: "付款金額不符" },
  { code: "payer-mismatch", label: "付款人或公司資料不符" },
  { code: "missing-reference", label: "缺少交易參考編號" },
  { code: "wrong-case", label: "證明屬於另一間公司或另一宗申報" },
  { code: "duplicate-proof", label: "證明與已覆核的交易重複" },
  { code: "other", label: "其他問題" },
] as const;

// The follow-up message previews below are the client-facing WhatsApp copy and
// stay in English; the review reason labels above are UI copy and are not. The
// messages therefore read the reason from this English phrase map, keyed by the
// stable reason code, rather than interpolating the Chinese label.
const followUpReasonPhrases: Record<string, string> = {
  "wrong-file": "Wrong document uploaded",
  expired: "Document is expired or outdated",
  "unclear-scan": "Scan is unreadable or incomplete",
  "name-mismatch": "Name or company details do not match",
  "missing-signature": "Required signature is missing",
  "missing-page": "Required page or attachment is missing",
  unreadable: "Proof is unclear, cropped, or incomplete",
  "amount-mismatch": "Paid amount does not match",
  "payer-mismatch": "Payer or company details do not match",
  "missing-reference": "Transaction reference is missing",
  "wrong-case": "Proof belongs to another company or filing",
  "duplicate-proof": "Proof repeats a reviewed transaction",
  other: "Other issue",
};

function followUpReasonPhrase(code: string | undefined, label: string | undefined) {
  return (code ? followUpReasonPhrases[code] : undefined) ?? label;
}

export type ClientPortalPaymentProofReviewReasonCode =
  (typeof clientPortalPaymentProofReviewReasons)[number]["code"];

export type ClientPortalPaymentProof = {
  id: string;
  caseId: string;
  companyName: string;
  contactName: string;
  filename: string;
  origin: ClientPortalPaymentProofOrigin;
  status: ClientPortalPaymentProofStatus;
  uploadedBy: string;
  uploadedAt: string;
  supersedesProofId?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewSummary?: string;
  reviewReasonCode?: ClientPortalPaymentProofReviewReasonCode;
  reviewReasonLabel?: string;
  reviewNote?: string;
};

export type ClientPortalPaymentProofAiContext = {
  status: ClientPortalPaymentProofStatus | "not-uploaded";
  filename?: string;
  origin?: ClientPortalPaymentProofOrigin;
  reasonLabel?: string;
  note?: string;
};

export type ClientPortalPaymentProofReviewRequest = {
  reasonCode?: ClientPortalPaymentProofReviewReasonCode;
  note?: string;
  actor?: string;
};

export type ClientPortalActionStatus = "completed" | "blocked";

export type ClientPortalDocument = {
  id: string;
  caseId: string;
  requirementId?: string;
  companyName: string;
  contactName: string;
  title: string;
  filename: string;
  category: ClientPortalDocumentCategory;
  source: ClientPortalDocumentSource;
  status: ClientPortalDocumentStatus;
  actor: string;
  createdAt: string;
  supersedesDocumentId?: string;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewSummary?: string;
  reviewReasonCode?: ClientPortalReviewReasonCode;
  reviewReasonLabel?: string;
  reviewNote?: string;
};

export type ClientPortalAction = {
  id: string;
  caseId: string;
  type: ClientPortalActionType;
  actor: string;
  status: ClientPortalActionStatus;
  summary: string;
  createdAt: string;
  documentId?: string;
  proofId?: string;
  draftId?: string;
};

export type ClientPortalArchiveRow = {
  id: string;
  documentId?: string;
  caseId: string;
  requirementId?: string;
  companyName: string;
  contactName: string;
  title: string;
  filename: string;
  category: ClientPortalDocumentCategory;
  source: ClientPortalDocumentSource;
  status: ClientPortalDocumentStatus;
  actor: string;
  createdAt: string;
  readonly: boolean;
  reviewable: boolean;
  reviewedBy?: string;
  reviewedAt?: string;
  reviewSummary?: string;
  reviewReasonCode?: ClientPortalReviewReasonCode;
  reviewReasonLabel?: string;
  reviewNote?: string;
};

export type ClientPortalRequiredActionStatus = "open" | "complete" | "blocked" | "pending-review";

export type ClientPortalRequiredAction = {
  id: string;
  caseId: string;
  kind: "document" | "payment" | "payment-proof" | "packet" | "receipt";
  label: string;
  status: ClientPortalRequiredActionStatus;
  detail: string;
  requirementId?: string;
  documentAction?: "upload" | "replace";
  paymentProofAction?: "upload" | "replace";
};

export type ClientPortalProgress = {
  completed: number;
  total: number;
  percentage: number;
  nextAction: string;
  isReadOnly: boolean;
};

export type ClientPortalDocumentReviewFollowUpStatus = "draft" | "sent" | "blocked";

export type ClientPortalDocumentReviewFollowUpDraft = {
  id: string;
  caseId: string;
  documentId: string;
  requirementId?: string;
  companyName: string;
  recipientName: string;
  phone: string;
  documentTitle: string;
  reasonCode: ClientPortalReviewReasonCode;
  reasonLabel: string;
  note?: string;
  suggestedTiming: string;
  messagePreview: string;
  status: ClientPortalDocumentReviewFollowUpStatus;
  blockedReason?: string;
  sentAt?: string;
};

export type ClientPortalDocumentReviewFollowUpSend = {
  id: string;
  draftId: string;
  documentId: string;
  caseId: string;
  actor: string;
  sentAt: string;
};

export type ClientPortalPaymentProofFollowUpDraft = {
  id: string;
  caseId: string;
  proofId: string;
  companyName: string;
  recipientName: string;
  phone: string;
  reasonCode: ClientPortalPaymentProofReviewReasonCode;
  reasonLabel: string;
  note?: string;
  suggestedTiming: string;
  messagePreview: string;
  status: "draft" | "sent" | "blocked";
  blockedReason?: string;
  sentAt?: string;
};

export type ClientPortalPaymentProofFollowUpSend = {
  id: string;
  draftId: string;
  proofId: string;
  caseId: string;
  actor: string;
  sentAt: string;
};

export type ClientPortalSnapshot = {
  documents: ClientPortalDocument[];
  paymentProofs: ClientPortalPaymentProof[];
  actions: ClientPortalAction[];
  documentReviewFollowUps: ClientPortalDocumentReviewFollowUpSend[];
  paymentProofFollowUps: ClientPortalPaymentProofFollowUpSend[];
};

// The portal snapshot used to start empty and was filled in only by the store's
// write functions. Those were unreachable from the app well before they were
// deleted, so in practice the demo portal has shown no documents and no payment
// proofs at all. These fixtures put the review states back on screen — rejected,
// accepted and superseded — so the portal and payments screens demonstrate the
// range they were built for, and so the derivations over them stay covered
// without a write path.
const initialSnapshot: ClientPortalSnapshot = {
  documents: [
    {
      id: "doc-delta-signed-nar1-rejected",
      caseId: "ar-delta",
      requirementId: "signed-nar1",
      companyName: "Delta Bloom Ventures Limited",
      contactName: "Joanna Poon",
      title: "Signed NAR1",
      filename: "signed-nar1.pdf",
      category: "signature",
      source: "client-portal",
      status: "rejected",
      actor: "Joanna Poon",
      createdAt: `${demoDate(-2)}T02:15:00.000Z`,
      reviewedBy: "Operations",
      reviewedAt: `${demoDate(-2)}T06:40:00.000Z`,
      reviewSummary: "Operations 已退回",
      reviewReasonCode: "missing-signature",
      reviewReasonLabel: "缺少必要簽署",
      reviewNote: "Director signature is missing on page 2.",
    },
    {
      id: "doc-delta-scr-accepted",
      caseId: "ar-delta",
      requirementId: "scr",
      companyName: "Delta Bloom Ventures Limited",
      contactName: "Joanna Poon",
      title: "Updated significant controller register",
      filename: "updated-scr.pdf",
      category: "registry",
      source: "client-portal",
      status: "accepted",
      actor: "Joanna Poon",
      createdAt: `${demoDate(-2)}T02:18:00.000Z`,
      reviewedBy: "Operations",
      reviewedAt: `${demoDate(-2)}T06:42:00.000Z`,
      reviewSummary: "Operations 已接納",
    },
  ],
  paymentProofs: [
    {
      id: "proof-delta-superseded",
      caseId: "ar-delta",
      companyName: "Delta Bloom Ventures Limited",
      contactName: "Joanna Poon",
      filename: "fps-receipt-blurred.png",
      origin: "client-portal",
      status: "superseded",
      uploadedBy: "Joanna Poon",
      uploadedAt: `${demoDate(-1)}T01:05:00.000Z`,
      reviewedBy: "Operations",
      reviewedAt: `${demoDate(-1)}T03:20:00.000Z`,
      reviewSummary: "Operations 已退回",
      reviewReasonCode: "unreadable",
      reviewReasonLabel: "證明不清晰、被裁切或不完整",
      reviewNote: "The reference number is not legible.",
    },
    {
      id: "proof-delta-current",
      caseId: "ar-delta",
      companyName: "Delta Bloom Ventures Limited",
      contactName: "Joanna Poon",
      filename: "fps-receipt.png",
      origin: "client-portal",
      status: "accepted",
      uploadedBy: "Joanna Poon",
      uploadedAt: `${demoDate(-1)}T04:10:00.000Z`,
      supersedesProofId: "proof-delta-superseded",
      reviewedBy: "Operations",
      reviewedAt: `${demoDate(-1)}T05:00:00.000Z`,
      reviewSummary: "Operations 已接納",
    },
  ],
  actions: [],
  documentReviewFollowUps: [],
  paymentProofFollowUps: [],
};

let snapshot: ClientPortalSnapshot = cloneSnapshot(initialSnapshot);
const listeners = new Set<() => void>();

function cloneSnapshot(value: ClientPortalSnapshot): ClientPortalSnapshot {
  return {
    documents: value.documents.map((document) => ({ ...document })),
    paymentProofs: value.paymentProofs.map((proof) => ({ ...proof })),
    actions: value.actions.map((action) => ({ ...action })),
    documentReviewFollowUps: value.documentReviewFollowUps.map((followUp) => ({ ...followUp })),
    paymentProofFollowUps: value.paymentProofFollowUps.map((followUp) => ({ ...followUp })),
  };
}

function nowStamp(): string {
  return new Date().toISOString();
}

function emit(): void {
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshotInternal(): ClientPortalSnapshot {
  return snapshot;
}

export function useClientPortalSnapshot(): ClientPortalSnapshot {
  return useSyncExternalStore(subscribe, getSnapshotInternal, getSnapshotInternal);
}

export function getClientPortalSnapshot(): ClientPortalSnapshot {
  return cloneSnapshot(snapshot);
}

export function getClientPortalReviewReason(
  code: ClientPortalReviewReasonCode | string | undefined,
): { code: ClientPortalReviewReasonCode; label: string } | undefined {
  return clientPortalReviewReasons.find((reason) => reason.code === code);
}

export function resetClientPortalStoreForTest(): void {
  snapshot = cloneSnapshot(initialSnapshot);
  emit();
}

export function subscribeClientPortalStoreForTest(listener: () => void): () => void {
  return subscribe(listener);
}

function isReadOnlyCase(caseItem: AnnualReturnCase): boolean {
  return caseItem.status === "filed" || getPacketStatus(caseItem) === "accepted";
}

function hasCompletedAction(
  caseId: string,
  type: ClientPortalActionType,
  currentSnapshot = snapshot,
): boolean {
  return currentSnapshot.actions.some(
    (action) => action.caseId === caseId && action.type === type && action.status === "completed",
  );
}

export function getCurrentClientDocument(
  caseId: string,
  requirementId: string,
  currentSnapshot = snapshot,
): ClientPortalDocument | undefined {
  return currentSnapshot.documents
    .filter(
      (document) =>
        document.caseId === caseId &&
        document.requirementId === requirementId &&
        document.source === "client-portal" &&
        document.status !== "superseded",
    )
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
}

export function getCurrentPaymentProof(
  caseId: string,
  currentSnapshot = snapshot,
): ClientPortalPaymentProof | undefined {
  return currentSnapshot.paymentProofs
    .filter((proof) => proof.caseId === caseId && proof.status !== "superseded")
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0];
}

export function getPaymentProofAiContext(
  caseId: string,
  currentSnapshot = snapshot,
): ClientPortalPaymentProofAiContext {
  const proof = getCurrentPaymentProof(caseId, currentSnapshot);
  return proof
    ? {
        status: proof.status,
        filename: proof.filename,
        origin: proof.origin,
        reasonLabel: proof.reviewReasonLabel,
        note: proof.reviewNote,
      }
    : { status: "not-uploaded" };
}

export function getPaymentProofsForCase(
  caseId: string,
  currentSnapshot = snapshot,
): ClientPortalPaymentProof[] {
  return currentSnapshot.paymentProofs.filter((proof) => proof.caseId === caseId);
}

function isAcceptedClientDocument(
  caseId: string,
  requirementId: string,
  currentSnapshot = snapshot,
): boolean {
  return getCurrentClientDocument(caseId, requirementId, currentSnapshot)?.status === "accepted";
}

function documentActionForCurrentDocument(
  document: ClientPortalDocument | undefined,
): "upload" | "replace" | undefined {
  if (!document) return "upload";
  if (document.status === "rejected") return "replace";
  return undefined;
}

function requiredDocumentLabel(documentLabel: string, document?: ClientPortalDocument): string {
  if (!document) return `上載 ${documentLabel}`;
  if (document.status === "rejected") return `更換 ${documentLabel}`;
  return documentLabel;
}

function requiredDocumentDetail(documentLabel: string, document?: ClientPortalDocument): string {
  if (!document) {
    return `須先提供 ${documentLabel}，周年申報才可繼續遞交。`;
  }
  if (document.status === "uploaded") {
    return `${document.filename} 已上載，等待我們覆核。`;
  }
  if (document.status === "accepted") {
    const review = document.reviewSummary ? `（${document.reviewSummary}）` : "";
    return `${document.filename} 已獲接納${review}。`;
  }
  if (document.status === "rejected") {
    const reason = document.reviewReasonLabel ? `原因：${document.reviewReasonLabel}。` : "";
    const note = document.reviewNote ? `備註：${document.reviewNote}` : "";
    return `${document.filename} 已被退回。${reason}${note}請重新上載。`;
  }
  return `須先提供 ${documentLabel}，周年申報才可繼續遞交。`;
}

function paymentProofActionForCurrentProof(
  proof: ClientPortalPaymentProof | undefined,
): "upload" | "replace" | undefined {
  if (!proof) return "upload";
  if (proof.status === "rejected") return "replace";
  return undefined;
}

function requiredPaymentProofLabel(proof?: ClientPortalPaymentProof): string {
  if (!proof) return "上載付款證明";
  if (proof.status === "rejected") return "更換付款證明";
  return "付款證明";
}

function requiredPaymentProofDetail(proof?: ClientPortalPaymentProof): string {
  if (!proof) {
    return "請上載付款證明，以便我們在遞交前核對轉賬。";
  }
  if (proof.status === "pending-review") {
    return `${proof.filename} 已上載，等待我們覆核。`;
  }
  if (proof.status === "accepted") {
    return `${proof.filename} 已於 ${proof.reviewedAt ?? "記錄的覆核時間"} 由 ${proof.reviewedBy ?? "同事"} 接納。`;
  }
  if (proof.status === "rejected") {
    const reason = proof.reviewReasonLabel ? `原因：${proof.reviewReasonLabel}。` : "";
    const note = proof.reviewNote ? `備註：${proof.reviewNote}` : "";
    return `${proof.filename} 已由 ${proof.reviewedBy ?? "同事"} 退回。${reason}${note}請重新上載。`;
  }
  return `${proof.filename} 已不再是目前的付款證明。`;
}

export function getClientPortalActivity(
  caseId: string,
  currentSnapshot = snapshot,
): ClientPortalAction[] {
  return currentSnapshot.actions.filter((action) => action.caseId === caseId);
}

export function getClientPortalRequiredActions(
  caseItem: AnnualReturnCase,
  currentSnapshot = snapshot,
): ClientPortalRequiredAction[] {
  const documentActions = caseItem.documents
    .filter((document) => document.required)
    .map((document) => {
      const currentDocument = getCurrentClientDocument(caseItem.id, document.id, currentSnapshot);
      const status: ClientPortalRequiredActionStatus = isReadOnlyCase(caseItem)
        ? "blocked"
        : currentDocument?.status === "accepted"
          ? "complete"
          : currentDocument?.status === "uploaded"
            ? "pending-review"
            : "open";
      const documentAction = documentActionForCurrentDocument(currentDocument);

      return {
        id: `action-${caseItem.id}-document-${document.id}`,
        caseId: caseItem.id,
        kind: "document" as const,
        label: requiredDocumentLabel(document.label, currentDocument),
        status,
        detail: requiredDocumentDetail(document.label, currentDocument),
        requirementId: document.id,
        ...(documentAction ? { documentAction } : {}),
      };
    });

  const paymentAction = hasCompletedAction(caseItem.id, "acknowledge-payment", currentSnapshot)
    ? []
    : [
        {
          id: `action-${caseItem.id}-payment-acknowledgement`,
          caseId: caseItem.id,
          kind: "payment" as const,
          label: "確認付款指示",
          status: isReadOnlyCase(caseItem) ? ("blocked" as const) : ("open" as const),
          detail: "請確認您已閱覽付款指示。付款狀態仍由我們的同事更新。",
        },
      ];

  const currentPaymentProof = getCurrentPaymentProof(caseItem.id, currentSnapshot);
  const paymentProofAction = isReadOnlyCase(caseItem)
    ? undefined
    : paymentProofActionForCurrentProof(currentPaymentProof);
  const paymentProofRequiredAction = [
    {
      id: `action-${caseItem.id}-payment-proof`,
      caseId: caseItem.id,
      kind: "payment-proof" as const,
      label: requiredPaymentProofLabel(currentPaymentProof),
      status: isReadOnlyCase(caseItem)
        ? ("blocked" as const)
        : currentPaymentProof?.status === "accepted"
          ? ("complete" as const)
          : currentPaymentProof?.status === "pending-review"
            ? ("pending-review" as const)
            : ("open" as const),
      detail: requiredPaymentProofDetail(currentPaymentProof),
      ...(paymentProofAction ? { paymentProofAction } : {}),
    },
  ];

  const packetAction = hasCompletedAction(caseItem.id, "approve-packet", currentSnapshot)
    ? []
    : [
        {
          id: `action-${caseItem.id}-packet-approval`,
          caseId: caseItem.id,
          kind: "packet" as const,
          label: "批核交件套件",
          status:
            isReadOnlyCase(caseItem) ||
            getPacketApprovalBlockers(caseItem, currentSnapshot).length > 0
              ? ("blocked" as const)
              : ("open" as const),
          detail:
            getPacketApprovalBlockers(caseItem, currentSnapshot).length > 0
              ? "所需文件或付款證明仍待覆核或更換，完成後才可批核交件套件。"
              : "請確認您已細閱我們擬備的交件套件內容。",
        },
      ];

  const receiptAction =
    caseItem.receipt && !hasCompletedAction(caseItem.id, "view-receipt", currentSnapshot)
      ? [
          {
            id: `action-${caseItem.id}-receipt-view`,
            caseId: caseItem.id,
            kind: "receipt" as const,
            label: "查看遞交收據",
            status: "open" as const,
            detail: `收據 ${caseItem.receipt.receiptNumber} 已可查看。`,
          },
        ]
      : [];

  return [
    ...documentActions,
    ...paymentAction,
    ...paymentProofRequiredAction,
    ...packetAction,
    ...receiptAction,
  ];
}

export function getClientPortalProgress(
  caseItem: AnnualReturnCase,
  currentSnapshot = snapshot,
): ClientPortalProgress {
  const requiredDocuments = caseItem.documents.filter((document) => document.required);
  const completedDocuments = requiredDocuments.filter((document) =>
    isAcceptedClientDocument(caseItem.id, document.id, currentSnapshot),
  ).length;
  const paymentComplete = hasCompletedAction(caseItem.id, "acknowledge-payment", currentSnapshot);
  const paymentProofComplete =
    getCurrentPaymentProof(caseItem.id, currentSnapshot)?.status === "accepted";
  const packetComplete = hasCompletedAction(caseItem.id, "approve-packet", currentSnapshot);
  const receiptComplete =
    Boolean(caseItem.receipt) && hasCompletedAction(caseItem.id, "view-receipt", currentSnapshot);
  const total = requiredDocuments.length + 4;
  const completed =
    completedDocuments +
    (paymentComplete ? 1 : 0) +
    (paymentProofComplete ? 1 : 0) +
    (packetComplete ? 1 : 0) +
    (receiptComplete ? 1 : 0);
  const requiredActions = getClientPortalRequiredActions(caseItem, currentSnapshot);
  const nextAction = requiredActions.find(
    (action) => action.status === "open" || action.status === "pending-review",
  );

  return {
    completed,
    total,
    percentage: total === 0 ? 100 : Math.round((completed / total) * 100),
    nextAction:
      nextAction?.status === "pending-review"
        ? "等待我們覆核"
        : (nextAction?.label ?? "毋須客戶採取行動"),
    isReadOnly: isReadOnlyCase(caseItem),
  };
}

export function rowFromDocument(
  document: ClientPortalDocument,
  caseItem?: AnnualReturnCase,
): ClientPortalArchiveRow {
  const reviewable =
    caseItem !== undefined &&
    document.source === "client-portal" &&
    document.status === "uploaded" &&
    !isReadOnlyCase(caseItem);

  return {
    id: `archive-${document.id}`,
    documentId: document.id,
    caseId: document.caseId,
    requirementId: document.requirementId,
    companyName: document.companyName,
    contactName: document.contactName,
    title: document.title,
    filename: document.filename,
    category: document.category,
    source: document.source,
    status: document.status,
    actor: document.actor,
    createdAt: document.createdAt,
    readonly: !reviewable,
    reviewable,
    reviewedBy: document.reviewedBy,
    reviewedAt: document.reviewedAt,
    reviewSummary: document.reviewSummary,
    reviewReasonCode: document.reviewReasonCode,
    reviewReasonLabel: document.reviewReasonLabel,
    reviewNote: document.reviewNote,
  };
}

function generatedRowsForCase(
  caseItem: AnnualReturnCase,
  currentSnapshot: ClientPortalSnapshot,
): ClientPortalArchiveRow[] {
  const rows: ClientPortalArchiveRow[] = caseItem.packetRequirements
    .filter((requirement) => requirement.complete)
    .map((requirement) => ({
      id: `archive-${caseItem.id}-packet-${requirement.id}`,
      caseId: caseItem.id,
      requirementId: requirement.id,
      companyName: caseItem.companyName,
      contactName: caseItem.contactName,
      title: requirement.label,
      filename: `${caseItem.id}-${requirement.id}.pdf`,
      category: "packet" as const,
      source: "staff-packet" as const,
      status: "generated" as const,
      actor: caseItem.owner || "Operations",
      createdAt: `${caseItem.dueDate}T09:00:00.000Z`,
      readonly: true,
      reviewable: false,
    }));

  if (hasCompletedAction(caseItem.id, "approve-packet", currentSnapshot)) {
    const approvalAction = getClientPortalActivity(caseItem.id, currentSnapshot).find(
      (action) => action.type === "approve-packet",
    );
    rows.push({
      id: `archive-${caseItem.id}-client-packet-approval`,
      caseId: caseItem.id,
      companyName: caseItem.companyName,
      contactName: caseItem.contactName,
      title: "客戶批核交件套件",
      filename: `${caseItem.id}-client-packet-approval.txt`,
      category: "packet",
      source: "client-portal",
      status: "generated",
      actor: approvalAction?.actor ?? caseItem.contactName,
      createdAt: approvalAction?.createdAt ?? nowStamp(),
      readonly: true,
      reviewable: false,
    });
  }

  if (caseItem.submission) {
    rows.push({
      id: `archive-${caseItem.id}-submission`,
      caseId: caseItem.id,
      companyName: caseItem.companyName,
      contactName: caseItem.contactName,
      title: "遞交參考編號",
      filename: `${caseItem.submission.reference}.txt`,
      category: "submission",
      source: "filing-submission",
      status: "generated",
      actor: caseItem.submission.submittedBy,
      createdAt: caseItem.submission.submittedAt,
      readonly: true,
      reviewable: false,
    });
  }

  if (caseItem.receipt) {
    rows.push({
      id: `archive-${caseItem.id}-receipt`,
      caseId: caseItem.id,
      companyName: caseItem.companyName,
      contactName: caseItem.contactName,
      title: "公司註冊處收據",
      filename: `${caseItem.receipt.receiptNumber}.pdf`,
      category: "receipt",
      source: "filing-receipt",
      status: "accepted",
      actor: caseItem.receipt.acceptedBy,
      createdAt: caseItem.receipt.acceptedAt,
      readonly: true,
      reviewable: false,
    });
  }

  return rows;
}

export function getDocumentArchiveRows(
  cases: AnnualReturnCase[],
  currentSnapshot = snapshot,
): ClientPortalArchiveRow[] {
  const casesById = new Map(cases.map((caseItem) => [caseItem.id, caseItem] as const));
  const caseIds = new Set(casesById.keys());

  return [
    ...currentSnapshot.documents
      .filter((document) => caseIds.has(document.caseId))
      .map((document) => rowFromDocument(document, casesById.get(document.caseId))),
    ...cases.flatMap((caseItem) => generatedRowsForCase(caseItem, currentSnapshot)),
  ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

function documentReviewFollowUpId(documentId: string): string {
  return `document-review-follow-up-${documentId}`;
}

function isCurrentRejectedDocument(
  document: ClientPortalDocument,
  currentSnapshot = snapshot,
): boolean {
  if (document.status !== "rejected") return false;
  if (!document.requirementId) return false;
  return (
    getCurrentClientDocument(document.caseId, document.requirementId, currentSnapshot)?.id ===
    document.id
  );
}

function documentReviewFollowUpMessage(
  caseItem: AnnualReturnCase,
  document: ClientPortalDocument,
): string {
  const reasonPhrase = followUpReasonPhrase(document.reviewReasonCode, document.reviewReasonLabel);
  const reason = reasonPhrase
    ? `the ${reasonPhrase.charAt(0).toLowerCase()}${reasonPhrase.slice(1)}`
    : "the document needs changes";
  const note = document.reviewNote ? ` Note: ${document.reviewNote}` : "";

  return `Hi ${caseItem.contactName}, we reviewed ${document.title} for ${caseItem.companyName} and need a replacement because ${reason}.${note} Please upload a corrected file in the portal.`;
}

function followUpBlockedReason(caseItem: AnnualReturnCase): string | undefined {
  return isReadOnlyCase(caseItem) ? "已遞交的案件不能發送跟進" : undefined;
}

export function getDocumentReviewFollowUpDrafts(
  cases: AnnualReturnCase[],
  currentSnapshot = snapshot,
): ClientPortalDocumentReviewFollowUpDraft[] {
  const casesById = new Map(cases.map((caseItem) => [caseItem.id, caseItem] as const));
  const sentByDraftId = new Map(
    currentSnapshot.documentReviewFollowUps.map(
      (followUp) => [followUp.draftId, followUp] as const,
    ),
  );

  return currentSnapshot.documents
    .filter((document) => {
      if (document.source !== "client-portal") return false;
      if (!document.reviewReasonCode || !document.reviewReasonLabel) return false;
      if (!casesById.has(document.caseId)) return false;
      return isCurrentRejectedDocument(document, currentSnapshot);
    })
    .map((document): ClientPortalDocumentReviewFollowUpDraft => {
      const caseItem = casesById.get(document.caseId);
      if (!caseItem || !document.reviewReasonCode || !document.reviewReasonLabel) {
        throw new Error("Expected rejected document follow-up inputs to be complete");
      }

      const id = documentReviewFollowUpId(document.id);
      const sent = sentByDraftId.get(id);
      const blockedReason = sent ? undefined : followUpBlockedReason(caseItem);

      return {
        id,
        caseId: caseItem.id,
        documentId: document.id,
        requirementId: document.requirementId,
        companyName: caseItem.companyName,
        recipientName: caseItem.contactName,
        phone: caseItem.phone,
        documentTitle: document.title,
        reasonCode: document.reviewReasonCode,
        reasonLabel: document.reviewReasonLabel,
        note: document.reviewNote,
        suggestedTiming: "立即發送",
        messagePreview: documentReviewFollowUpMessage(caseItem, document),
        status: sent ? "sent" : blockedReason ? "blocked" : "draft",
        blockedReason,
        sentAt: sent?.sentAt,
      };
    })
    .sort((a, b) => a.companyName.localeCompare(b.companyName));
}

function paymentProofFollowUpId(proofId: string): string {
  return `payment-proof-review-follow-up-${proofId}`;
}

function isCurrentRejectedPaymentProof(
  proof: ClientPortalPaymentProof,
  currentSnapshot = snapshot,
): boolean {
  return (
    proof.status === "rejected" &&
    getCurrentPaymentProof(proof.caseId, currentSnapshot)?.id === proof.id
  );
}

function paymentProofFollowUpMessage(
  caseItem: AnnualReturnCase,
  proof: ClientPortalPaymentProof,
): string {
  const reasonPhrase = followUpReasonPhrase(proof.reviewReasonCode, proof.reviewReasonLabel);
  const reason = reasonPhrase
    ? `${reasonPhrase.charAt(0).toLowerCase()}${reasonPhrase.slice(1)}`
    : "the payment proof needs changes";
  const note = proof.reviewNote ? ` Note: ${proof.reviewNote}` : "";

  return `Hi ${caseItem.contactName}, we reviewed the payment proof for ${caseItem.companyName} and need a replacement because ${reason}.${note} Please upload clearer proof in the portal.`;
}

export function getPaymentProofFollowUpDrafts(
  cases: AnnualReturnCase[],
  currentSnapshot = snapshot,
): ClientPortalPaymentProofFollowUpDraft[] {
  const casesById = new Map(cases.map((caseItem) => [caseItem.id, caseItem] as const));
  const sentByDraftId = new Map(
    currentSnapshot.paymentProofFollowUps.map((followUp) => [followUp.draftId, followUp] as const),
  );

  return currentSnapshot.paymentProofs
    .filter((proof) => {
      if (!proof.reviewReasonCode || !proof.reviewReasonLabel) return false;
      if (!casesById.has(proof.caseId)) return false;
      return (
        isCurrentRejectedPaymentProof(proof, currentSnapshot) ||
        sentByDraftId.has(paymentProofFollowUpId(proof.id))
      );
    })
    .map((proof): ClientPortalPaymentProofFollowUpDraft => {
      const caseItem = casesById.get(proof.caseId);
      if (!caseItem || !proof.reviewReasonCode || !proof.reviewReasonLabel) {
        throw new Error("Expected rejected payment proof follow-up inputs to be complete");
      }

      const id = paymentProofFollowUpId(proof.id);
      const sent = sentByDraftId.get(id);
      const blockedReason = sent ? undefined : followUpBlockedReason(caseItem);

      return {
        id,
        caseId: caseItem.id,
        proofId: proof.id,
        companyName: caseItem.companyName,
        recipientName: caseItem.contactName,
        phone: caseItem.phone,
        reasonCode: proof.reviewReasonCode,
        reasonLabel: proof.reviewReasonLabel,
        note: proof.reviewNote,
        suggestedTiming: "立即發送",
        messagePreview: paymentProofFollowUpMessage(caseItem, proof),
        status: sent ? "sent" : blockedReason ? "blocked" : "draft",
        blockedReason,
        sentAt: sent?.sentAt,
      };
    })
    .sort((a, b) => a.companyName.localeCompare(b.companyName));
}

function getPacketApprovalBlockers(
  caseItem: AnnualReturnCase,
  currentSnapshot = snapshot,
): string[] {
  const documentBlockers = caseItem.documents
    .filter((document) => document.required)
    .flatMap((document) => {
      const current = getCurrentClientDocument(caseItem.id, document.id, currentSnapshot);
      if (!current) return [document.label];
      if (current.status === "uploaded") return [`${document.label} 待覆核`];
      if (current.status === "rejected") return [`${document.label} 已退回`];
      if (current.status !== "accepted") return [document.label];
      return [];
    });
  const currentPaymentProof = getCurrentPaymentProof(caseItem.id, currentSnapshot);
  const paymentProofBlocker = !currentPaymentProof
    ? "須提供付款證明"
    : currentPaymentProof.status === "pending-review"
      ? "付款證明待覆核"
      : currentPaymentProof.status === "rejected"
        ? "付款證明已退回"
        : undefined;

  return paymentProofBlocker ? [...documentBlockers, paymentProofBlocker] : documentBlockers;
}
