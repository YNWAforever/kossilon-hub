import { buildAnnualCaseGuidance } from "@/features/annual-return/case-guidance";
import { annualReturnStatusLabel } from "@/features/annual-return/labels";
import type { AnnualReturnCase } from "@/features/annual-return/types";
import { COMPANY_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/features/clients/labels";
import type { ClientSummary } from "@/features/clients/types";
import {
  CORPORATE_CHANGE_STATUS_LABELS,
  CORPORATE_CHANGE_TYPE_LABELS,
} from "@/features/corporate-changes/labels";
import { primaryCorporateChangeValue } from "@/features/corporate-changes/presentation";
import type {
  CorporateChangeRequestDetail,
  CorporateChangeRequestSummary,
  CorporateChangeStatus,
} from "@/features/corporate-changes/types";
import { INCORPORATION_STATUS_LABELS } from "@/features/incorporation/labels";
import type { IncorporationCaseSummary, IncorporationStatus } from "@/features/incorporation/types";
import { labelValue } from "@/lib/format-label";
import type { DocumentSummary } from "@/features/documents/repository";
import { buildDocumentSearchHref, buildQuickSearchHref } from "./search-links";
import type { QuickSearchContext, QuickSearchResult } from "./types";

const INCORPORATION_NEXT_STEP: Record<IncorporationStatus, string> = {
  Intake: "確認文件需求",
  "Documents pending": "核對所需文件",
  "Ready to file": "遞交公司註冊處",
  "Filed with Registrar": "完成並建立公司紀錄",
  Completed: "公司註冊已完成",
};

const CORPORATE_CHANGE_NEXT_STEP: Record<CorporateChangeStatus, string> = {
  Requested: "確認所需文件",
  "Documents pending": "核對所需文件",
  "Ready to file": "遞交公司註冊處",
  "Filed with Registrar": "完成公司變更申請",
  Completed: "公司變更已完成",
  Cancelled: "申請已取消",
};

const DOCUMENT_REVIEW_LABELS = {
  pending: "待覆核",
  verified: "已核實",
  rejected: "已退回",
} as const;

function paymentNextStep(client: Pick<ClientSummary, "paymentStatus">): string {
  if (
    client.paymentStatus &&
    ["Overdue", "Payment pending", "Not invoiced"].includes(client.paymentStatus)
  ) {
    return `付款待跟進：${PAYMENT_STATUS_LABELS[client.paymentStatus]}`;
  }
  return "查看公司檔案及最新工作";
}

export function companyQuickResult(
  client: ClientSummary,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `company:${client.id}`,
    kind: "company",
    id: client.id,
    title: client.companyName,
    subtitle: `CR ${client.crNumber} · BR ${client.brNumber}`,
    status: COMPANY_STATUS_LABELS[client.status],
    ownerName: client.ownerName,
    dueDate: client.arDueDate,
    nextStep: paymentNextStep(client),
    href: buildQuickSearchHref("company", client.id, context),
  };
}

export function annualReturnQuickResult(
  case_: AnnualReturnCase,
  context: QuickSearchContext,
): QuickSearchResult {
  const guidance = buildAnnualCaseGuidance(case_);
  return {
    key: `annual-return:${case_.id}`,
    kind: "annual-return",
    id: case_.id,
    title: case_.companyName,
    subtitle: `${case_.returnYear} 周年申報`,
    status: annualReturnStatusLabel(case_.currentStatus),
    ownerName: case_.ownerName,
    dueDate: case_.filingDueDate,
    nextStep: guidance.title,
    href: buildQuickSearchHref("annual-return", case_.id, context),
  };
}

export function incorporationQuickResult(
  case_: Pick<
    IncorporationCaseSummary,
    | "id"
    | "proposedCompanyNameEn"
    | "proposedCompanyNameZh"
    | "status"
    | "ownerName"
    | "targetCompletionDate"
  >,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `incorporation:${case_.id}`,
    kind: "incorporation",
    id: case_.id,
    title: case_.proposedCompanyNameEn,
    subtitle: case_.proposedCompanyNameZh ?? "公司註冊",
    status: INCORPORATION_STATUS_LABELS[case_.status],
    ownerName: case_.ownerName,
    dueDate: case_.targetCompletionDate,
    nextStep: INCORPORATION_NEXT_STEP[case_.status],
    href: buildQuickSearchHref("incorporation", case_.id, context),
  };
}

export function corporateChangeQuickResult(
  request: CorporateChangeRequestSummary,
  context: QuickSearchContext,
): QuickSearchResult {
  return {
    key: `corporate-change:${request.id}`,
    kind: "corporate-change",
    id: request.id,
    title: request.companyName,
    subtitle: CORPORATE_CHANGE_TYPE_LABELS[request.changeType] ?? request.changeType,
    status: CORPORATE_CHANGE_STATUS_LABELS[request.status] ?? request.status,
    ownerName: request.ownerName ?? null,
    dueDate: request.dueDate ?? null,
    nextStep: CORPORATE_CHANGE_NEXT_STEP[request.status],
    href: buildQuickSearchHref("corporate-change", request.id, context),
  };
}

export function corporateChangeDetailQuickResult(
  request: CorporateChangeRequestDetail,
  context: QuickSearchContext,
): QuickSearchResult {
  const primaryValue = primaryCorporateChangeValue(request);
  return {
    key: `corporate-change:${request.id}`,
    kind: "corporate-change",
    id: request.id,
    title: `公司變更 · ${CORPORATE_CHANGE_TYPE_LABELS[request.changeType] ?? request.changeType}`,
    subtitle: primaryValue ?? "查看申請資料",
    status: CORPORATE_CHANGE_STATUS_LABELS[request.status] ?? request.status,
    ownerName: null,
    dueDate: null,
    nextStep: CORPORATE_CHANGE_NEXT_STEP[request.status],
    href: buildQuickSearchHref("corporate-change", request.id, context),
  };
}

export function documentQuickResult(
  document: DocumentSummary,
  _context: QuickSearchContext,
): QuickSearchResult {
  const source =
    document.uploadSource === "client"
      ? "客戶上載"
      : document.uploadSource === "staff"
        ? "同事上載"
        : document.uploadSource === "system"
          ? "系統產生"
          : "文件";
  return {
    key: `document:${document.id}`,
    kind: "document",
    id: document.id,
    title: document.fileName || "未命名文件",
    subtitle: `${labelValue(document.category)} · ${source}`,
    status: DOCUMENT_REVIEW_LABELS[document.reviewStatus],
    ownerName: null,
    dueDate: null,
    nextStep: "開啟文件夾核對檔案",
    href: buildDocumentSearchHref({
      caseId: document.caseId,
      fileName: document.fileName,
    }),
  };
}
