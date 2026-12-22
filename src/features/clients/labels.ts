import { annualReturnStatusLabel, paymentStatusLabels } from "@/features/annual-return/labels";
import {
  CORPORATE_CHANGE_STATUS_LABELS,
  CORPORATE_CHANGE_TYPE_LABELS,
} from "@/features/corporate-changes/labels";
import { INCORPORATION_STATUS_LABELS } from "@/features/incorporation/labels";
import type { CompanyWorkItem } from "./company-work";
import type {
  ClientPaymentStatus,
  CompanyStatus,
  ControlBasis,
  IdentificationType,
  OfficerType,
} from "./types";

// Display labels for client-register enum values. The keys are database values and
// must stay in English; only the right-hand side is shown to staff (docs/ui-language.md).

export const COMPANY_STATUS_LABELS: Record<CompanyStatus, string> = {
  active: "有效",
  inactive: "已停用",
};

/** The same payment reads the same on the client page and on its case. */
export const PAYMENT_STATUS_LABELS: Record<ClientPaymentStatus, string> = paymentStatusLabels;

/** A work item's status, in the wording its own case page uses. Unknown values stay visible. */
export function companyWorkStatusLabel(item: Pick<CompanyWorkItem, "kind" | "status">): string {
  if (item.kind === "annual_return") return annualReturnStatusLabel(item.status);
  const labels: Record<string, string> =
    item.kind === "incorporation" ? INCORPORATION_STATUS_LABELS : CORPORATE_CHANGE_STATUS_LABELS;
  return labels[item.status] ?? item.status;
}

/** A corporate change has no name of its own: its stored title is the change type. */
export function companyWorkTitle(item: Pick<CompanyWorkItem, "kind" | "title">): string {
  if (item.kind !== "corporate_change") return item.title;
  return (CORPORATE_CHANGE_TYPE_LABELS as Record<string, string>)[item.title] ?? item.title;
}

export const OFFICER_TYPE_LABELS: Record<OfficerType, string> = {
  director: "董事",
  secretary: "公司秘書",
  designated_representative: "指定代表",
};

export const IDENTIFICATION_TYPE_LABELS: Record<IdentificationType, string> = {
  hkid: "香港身份證",
  passport: "護照",
  br_number: "BR 號碼（法人）",
};

export const CONTROL_BASIS_LABELS: Record<ControlBasis, string> = {
  shares_over_25pct: "持有超過 25% 股份",
  votes_over_25pct: "持有超過 25% 表決權",
  board_appointment_right: "有權委任或罷免董事會大多數成員",
  significant_influence: "行使重大影響力或控制權",
};

export const DOCUMENT_VERIFICATION_LABELS: Record<"pending" | "verified" | "rejected", string> = {
  pending: "待核對",
  verified: "已核對",
  rejected: "已退回",
};
