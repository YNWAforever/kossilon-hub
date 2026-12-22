import { daysBetween } from "@/lib/date-math";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { outstandingForClient } from "./outstanding";
import {
  ANNUAL_RETURN_STATUSES,
  type AnnualReturnCase,
  type AnnualReturnChecklistItem,
  type AnnualReturnStatus,
  type CompletionBlocker,
  type RiskLevel,
} from "./types";

export { ANNUAL_RETURN_STATUSES };
export { daysBetween };
// Lives in src/lib/hong-kong-time.ts, not here — the service-subscriptions
// reminder sweep needs the identical "firm's operational today" computation,
// and this re-export keeps every existing import of hongKongBusinessDate
// from "./workflow" working unchanged.
export { hongKongBusinessDate };

function parseDateOnly(date: string): Date {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function hasText(value: string | null): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

export function hasRequiredChecklistEvidence(item: AnnualReturnChecklistItem): boolean {
  return (
    item.status === "Verified" &&
    hasText(item.receivedAt) &&
    hasText(item.verifiedAt) &&
    hasText(item.documentId)
  );
}

/** Positive `days` moves forward, negative moves backward. */
export function offsetDateOnly(date: string, days: number): string {
  const value = parseDateOnly(date);
  value.setUTCDate(value.getUTCDate() + days);
  return formatDateOnly(value);
}

export function calculateFilingDueDate(annualReturnBasisDate: string): string {
  return offsetDateOnly(annualReturnBasisDate, 42);
}

/**
 * The made-up date of the next annual return a company owes.
 *
 * `companies.annual_return_basis_date` is written once (client creation,
 * incorporation, import) and never rolled forward, but the return recurs on
 * every anniversary of it. So the next one is the stored date's anniversary in
 * the year after the company's latest case, and never earlier than the stored
 * date itself (a historical import for an older year does not pull it back).
 *
 * Each anniversary is computed from the stored date, not chained year by year,
 * with the same `Date.UTC` roll-over as `oneYearLater`: a 29 February basis
 * lands on 1 March in a common year and back on 29 February in a leap year.
 */
export function nextAnnualReturnBasisDate(
  storedBasisDate: string,
  latestCaseReturnYear: number | null,
): string {
  const [year, month, day] = storedBasisDate.slice(0, 10).split("-").map(Number);
  const targetYear =
    latestCaseReturnYear === null ? year : Math.max(year, latestCaseReturnYear + 1);
  return formatDateOnly(new Date(Date.UTC(targetYear, month - 1, day)));
}

export function shouldGenerateCase(filingDueDate: string, today: string): boolean {
  return daysBetween(today, filingDueDate) <= 90;
}

export function riskForCase(case_: AnnualReturnCase, today: string): RiskLevel {
  const daysLeft = daysBetween(today, case_.filingDueDate);
  const isFiledOrCompleted = case_.currentStatus === "Filed" || case_.currentStatus === "Completed";

  if (isFiledOrCompleted && completionBlockers(case_).length === 0) {
    return "green";
  }

  const missingRequired = case_.checklist.some(
    (item) => item.required && !hasRequiredChecklistEvidence(item),
  );
  const paymentIncomplete = case_.payment?.status !== "Payment received";
  const filingIncomplete =
    !hasText(case_.filingReference) || !hasText(case_.confirmationDocumentId);

  if (daysLeft < 0) return "red";
  if (daysLeft <= 7 && (missingRequired || paymentIncomplete || filingIncomplete)) return "red";
  if (daysLeft <= 14 && missingRequired) return "orange";
  if (daysLeft <= 30 && (missingRequired || paymentIncomplete)) return "yellow";
  return "green";
}

export function isAllowedStatusTransition(
  from: AnnualReturnStatus,
  to: AnnualReturnStatus,
): boolean {
  const fromIndex = ANNUAL_RETURN_STATUSES.indexOf(from);
  const toIndex = ANNUAL_RETURN_STATUSES.indexOf(to);

  // indexOf returns -1 for a status outside the enum, which made `toIndex ===
  // fromIndex + 1` true for an unknown `from` and the very first status — moving
  // a case with a drifted status backwards to the start of the workflow.
  if (fromIndex < 0 || toIndex < 0) return false;

  return toIndex === fromIndex + 1;
}

const STEP_BACK: Partial<Record<AnnualReturnStatus, AnnualReturnStatus>> = {
  "Signature pending": "NAR1 prepared",
  "Ready to file": "Signature pending",
};

/**
 * Where a case may be returned to when the prepared return is rejected before
 * filing. Nothing earlier is reversible here, and a filed return never is.
 */
export function stepBackTarget(from: AnnualReturnStatus): AnnualReturnStatus | null {
  return STEP_BACK[from] ?? null;
}

export function completionBlockers(case_: AnnualReturnCase): CompletionBlocker[] {
  const blockers: CompletionBlocker[] = [];
  const unverifiedRequired = case_.checklist.filter(
    (item) => item.required && !hasRequiredChecklistEvidence(item),
  );

  if (unverifiedRequired.length > 0) {
    blockers.push({
      code: "required_checklist_unverified",
      message: `${unverifiedRequired.length} required checklist item${
        unverifiedRequired.length === 1 ? " is" : "s are"
      } not verified.`,
    });
  }

  if (case_.payment?.status !== "Payment received") {
    blockers.push({
      code: "payment_not_received",
      message: "Payment must be marked as received.",
    });
  } else if (!hasText(case_.payment.paymentProofDocumentId)) {
    blockers.push({
      code: "payment_proof_missing",
      message: "Verified payment proof document is required.",
    });
  }

  if (!hasText(case_.filingReference)) {
    blockers.push({
      code: "filing_reference_missing",
      message: "Filing reference is required.",
    });
  }

  if (!hasText(case_.confirmationDocumentId)) {
    blockers.push({
      code: "confirmation_document_missing",
      message: "Filing confirmation document is required.",
    });
  }

  return blockers;
}

/**
 * The only case fields the reminder text is allowed to read.
 *
 * Callers hand in a locked filing date and the checklist they already mapped,
 * rather than the broad hydrated snapshot: a reminder composed from a stale
 * snapshot could quote a due date or outstanding items that a concurrent write
 * has since changed.
 */
export type ReminderDraftCase = Pick<
  AnnualReturnCase,
  "companyName" | "filingDueDate" | "checklist"
>;

export function buildReminderDraft(
  case_: ReminderDraftCase,
  contactName: string,
  today: string,
  /**
   * Absolute, sign-in-gated link to the client portal filing
   * (`clientPortalFilingUrl` in `@/features/auth/portal-link`). Omitted when the
   * deployment has no `APP_BASE_URL`; the draft then carries no link rather than
   * a relative one.
   */
  portalLink?: string | null,
): string {
  // Not `status !== "Verified"`. That set includes every document the client has
  // already sent and staff have not yet reviewed, so the reminder asked for them
  // again.
  const missingItems = outstandingForClient(case_.checklist);
  const daysRemaining = daysBetween(today, case_.filingDueDate);
  const daysRemainingText =
    daysRemaining >= 0 ? `距離現時尚餘 ${daysRemaining} 天` : `已逾期 ${-daysRemaining} 天`;

  const missingSection =
    case_.checklist.length === 0
      ? // No checklist rows recorded yet. That is an unknown state, not evidence
        // that everything arrived: saying "documents are complete" here tells the
        // client to stop, when the firm may still be waiting on the file.
        "我們尚未收到貴公司的文件清單。請登入客戶專區查看申報詳情，或與我們聯絡確認所需文件。"
      : missingItems.length > 0
        ? [
            "我們已為貴公司準備申報文件，現需要您提供以下資料以便如期遞交：",
            ...missingItems.map((item) => `- ${item.itemLabel}`),
            "",
            "如所有文件已齊備，我們會即時安排遞交，並在完成後把回條發送給您。",
          ].join("\n")
        : "貴公司提供的文件已經齊備，我們將繼續為貴公司準備及跟進申報事宜。";

  const portalSection = portalLink
    ? ["您可登入客戶專區查看申報進度及提交所需文件：", portalLink]
    : [];

  return [
    `${contactName} 您好，我是高仕輪企業服務。`,
    `提提您，${case_.companyName} 的周年申報表（NAR1）申報限期為 ${case_.filingDueDate}，${daysRemainingText}。`,
    missingSection,
    ...portalSection,
    "請留意：若周年申報表在申報日起計 42 天後才遞交，會按逾期時間產生罰款，最低 HK$870，最高 HK$3,480。",
    "如有任何疑問，歡迎隨時聯絡我們。",
    "高仕輪企業服務",
  ].join("\n\n");
}

/** Once filed, the statutory deadline is met: it is no longer late or due. */
export function hasOpenFilingDeadline(status: AnnualReturnStatus): boolean {
  return status !== "Filed" && status !== "Completed";
}
