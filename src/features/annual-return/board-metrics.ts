import type { AnnualReturnCase, PaymentStatus } from "./types";
import { daysBetween, hasRequiredChecklistEvidence } from "./workflow";

/**
 * No "assigned to me" tile. The board is already scoped to the actor, and the
 * client holds an auth user id rather than the staff uuid that `ownerId` carries,
 * so the count could not be derived here honestly.
 */
export type AnnualReturnBoardMetrics = {
  dueIn7: number;
  dueIn30: number;
  overdue: number;
  highRisk: number;
  missingDocuments: number;
  paymentPending: number;
};

/**
 * Filed and Completed cases are finished work and are excluded from every tile —
 * matching repository.dashboardMetrics, and necessary because riskForCase returns
 * "red" for a filed case past its due date whenever completionBlockers is
 * non-empty. Counting those as overdue would report finished work as outstanding.
 */
function isOpen(case_: AnnualReturnCase): boolean {
  return case_.currentStatus !== "Filed" && case_.currentStatus !== "Completed";
}

/**
 * The one definition of 待付款 (payment pending), shared by this board and the
 * dashboard SQL (case-scope.ts paymentPendingSql). The two used to disagree: the
 * dashboard counted every case without a received payment, including
 * "Not invoiced" (未發單) and cases with no payment row, so the same label showed
 * two numbers. 待付款 is the label of "Payment pending", and an overdue invoice
 * is still awaiting the client's payment; a case the firm has not billed yet is
 * billing work, not a payment the client owes.
 */
export const PAYMENT_PENDING_STATUSES = [
  "Payment pending",
  "Overdue",
] as const satisfies readonly PaymentStatus[];

export function isPaymentPending(status: PaymentStatus | null | undefined): boolean {
  return (PAYMENT_PENDING_STATUSES as readonly PaymentStatus[]).includes(status as PaymentStatus);
}

function isMissingRequiredEvidence(case_: AnnualReturnCase): boolean {
  return case_.checklist.some((item) => item.required && !hasRequiredChecklistEvidence(item));
}

export function boardMetrics(
  cases: readonly AnnualReturnCase[],
  today: string,
): AnnualReturnBoardMetrics {
  const metrics: AnnualReturnBoardMetrics = {
    dueIn7: 0,
    dueIn30: 0,
    overdue: 0,
    highRisk: 0,
    missingDocuments: 0,
    paymentPending: 0,
  };

  for (const case_ of cases) {
    if (!isOpen(case_)) continue;

    const daysRemaining = daysBetween(today, case_.filingDueDate);

    if (daysRemaining < 0) metrics.overdue += 1;
    if (daysRemaining >= 0 && daysRemaining <= 7) metrics.dueIn7 += 1;
    if (daysRemaining >= 0 && daysRemaining <= 30) metrics.dueIn30 += 1;
    if (case_.riskLevel === "red" || case_.riskLevel === "orange") metrics.highRisk += 1;
    if (isMissingRequiredEvidence(case_)) metrics.missingDocuments += 1;
    if (isPaymentPending(case_.payment?.status)) metrics.paymentPending += 1;
  }

  return metrics;
}
