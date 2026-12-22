import { parseEntityId } from "@/lib/entity-id";
import { daysBetween } from "@/lib/date-math";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import type { ActionUrgency } from "@/features/workspace/action-model";
import type { CaseWorkspaceStep } from "@/features/workspace/case-workspace";
import { annualReturnStatusLabel, paymentStatusLabel } from "./labels";
import { readinessForCase, type ReadinessBlocker } from "./readiness";
import {
  ANNUAL_RETURN_STATUSES,
  type AnnualReturnCase,
  type AnnualReturnChecklistItem,
  type AnnualReturnStatus,
} from "./types";
import { hasOpenFilingDeadline } from "./workflow";

export type AnnualGuidanceKind =
  | "none"
  | "documents"
  | "payment"
  | "packet"
  | "receipt"
  | "review"
  | "status";

export type AnnualCaseGuidance = {
  kind: AnnualGuidanceKind;
  title: string;
  description: string;
  steps: CaseWorkspaceStep[];
  dueLabel: string;
  urgency: ActionUrgency;
  pendingRequired: AnnualReturnChecklistItem[];
  paymentIncomplete: boolean;
  blockers: ReadinessBlocker[];
  docBlockers: ReadinessBlocker[];
  packetReady: boolean;
  receiptComplete: boolean;
  receiptStarted: boolean;
  receiptPartial: boolean;
};

const STATUS_INDEX = new Map<AnnualReturnStatus, number>(
  ANNUAL_RETURN_STATUSES.map((status, index) => [status, index]),
);
const NAR1_PREPARED_INDEX = STATUS_INDEX.get("NAR1 prepared")!;
const READY_TO_FILE_INDEX = STATUS_INDEX.get("Ready to file")!;
const FILED_INDEX = STATUS_INDEX.get("Filed")!;

function isPaymentBlocker(blocker: ReadinessBlocker): boolean {
  return blocker.code.startsWith("payment_");
}

function blockerSummary(blockers: ReadinessBlocker[], fallback: string): string {
  const first = blockers[0]?.message ?? fallback;
  return blockers.length > 1 ? `${first}（另有 ${blockers.length - 1} 項）` : first;
}

function relevantBlockers(
  blockers: ReadinessBlocker[],
  codes: readonly string[],
): ReadinessBlocker[] {
  return blockers.filter((blocker) => codes.includes(blocker.code));
}

export function buildAnnualCaseGuidance(
  caseItem: AnnualReturnCase,
  options: { today?: string } = {},
): AnnualCaseGuidance {
  const readiness = readinessForCase(caseItem);
  const locked = Boolean(
    caseItem.lockedAt || caseItem.completedAt || caseItem.currentStatus === "Completed",
  );
  const pendingRequired = caseItem.checklist.filter(
    (item) => item.required && item.status !== "Verified",
  );
  const receiptStarted =
    caseItem.filingReference !== null || caseItem.confirmationDocumentId !== null;
  const receiptComplete = Boolean(
    caseItem.filingReference?.trim() &&
    caseItem.confirmationDocumentId &&
    parseEntityId(caseItem.confirmationDocumentId) !== null,
  );
  const receiptPartial = receiptStarted && !receiptComplete;
  const unknownReadiness = readiness.blockers.some(
    (blocker) => blocker.code === "readiness_unknown",
  );
  const docBlockers = readiness.blockers.filter(
    (blocker) =>
      blocker.stage === "prepare" &&
      !isPaymentBlocker(blocker) &&
      !["case_closed_or_locked", "readiness_unknown"].includes(blocker.code),
  );
  const paymentBlockers = readiness.blockers.filter(isPaymentBlocker);
  const paymentIncomplete =
    caseItem.payment?.status !== "Payment received" || paymentBlockers.length > 0;
  const packetReady = readiness.readyToPrepare && Boolean(readiness.sourceVersion);
  const docsDone =
    !unknownReadiness &&
    pendingRequired.length === 0 &&
    docBlockers.length === 0 &&
    caseItem.checklist.length > 0;
  const paymentDone =
    caseItem.payment?.status === "Payment received" &&
    paymentBlockers.length === 0 &&
    !unknownReadiness;
  const statusIndex = STATUS_INDEX.get(caseItem.currentStatus) ?? -1;
  const statusLabel = annualReturnStatusLabel(caseItem.currentStatus);

  const days = daysBetween(options.today ?? hongKongBusinessDate(), caseItem.filingDueDate);
  const finished = !hasOpenFilingDeadline(caseItem.currentStatus);
  const urgency: ActionUrgency =
    finished || days > 7 ? "normal" : days < 0 ? "overdue" : days === 0 ? "today" : "soon";
  const dueLabel = finished
    ? ""
    : days < 0
      ? `已逾期 ${-days} 日`
      : days === 0
        ? "今日到期"
        : `尚餘 ${days} 日`;

  let kind: AnnualGuidanceKind;
  let title: string;
  let description: string;
  let blockers = readiness.blockers;

  if (locked || receiptComplete) {
    kind = "none";
    title =
      caseItem.currentStatus === "Completed"
        ? "案件已完成"
        : receiptComplete
          ? "回條已登記"
          : "案件已鎖定";
    description = receiptComplete
      ? "案件已登記完整的遞交回條資料，不能重複提交。"
      : "此案件現時只供查閱，不能繼續修改。";
    blockers = [];
  } else if (receiptPartial) {
    kind = "review";
    title = "核對回條登記";
    description =
      "案件已有部分回條資料，但未完成有效配對。請先核對已儲存的遞交編號及回條文件，不能再次提交。";
    blockers = [];
  } else if (pendingRequired.length > 0 || docBlockers.length > 0) {
    kind = "documents";
    if (pendingRequired.length > 0) {
      title = "完成所需文件";
      description = `尚有 ${pendingRequired.length} 項所需文件尚未完成覆核。`;
    } else {
      title = "核對文件及相關資料";
      description = blockerSummary(docBlockers, "文件證據尚未齊備。");
    }
  } else if (!caseItem.checklist.length) {
    kind = "documents";
    title = "確認文件需求";
    description = "案件尚未有文件清單項目，不能視為齊件。請先核對所需文件。";
  } else if (paymentIncomplete) {
    kind = "payment";
    title = "確認付款";
    description =
      paymentBlockers[0]?.message ??
      (caseItem.payment
        ? `付款狀態：${paymentStatusLabel(caseItem.payment.status)}。`
        : "案件尚未登記付款資料。");
  } else if (unknownReadiness) {
    kind = "review";
    title = "先核對最新案件證據";
    description = blockerSummary(
      readiness.blockers,
      "未取得當前付款、文件版本及適用性證據，請刷新案件。",
    );
  } else if (statusIndex >= FILED_INDEX) {
    // Receipt acceptance is only recommended once the case is marked Filed.
    kind = "receipt";
    title = "接納遞交回條";
    description = "案件已標記為已遞交，請登記遞交編號及已核對回條文件。";
    blockers = [];
  } else if (statusIndex >= NAR1_PREPARED_INDEX) {
    if (statusIndex < READY_TO_FILE_INDEX && !readiness.readyForApproval) {
      const approvalBlockers = readiness.blockers.filter((blocker) => blocker.stage === "approval");
      kind = "review";
      title = "處理交件阻礙";
      description = blockerSummary(
        approvalBlockers.length > 0 ? approvalBlockers : readiness.blockers,
        "交件套件尚未完成所需人手覆核。",
      );
      blockers = approvalBlockers;
    } else {
      const packageBlockers = relevantBlockers(readiness.blockers, [
        "package_not_approved",
        "package_approval_stale",
      ]);
      if (statusIndex === READY_TO_FILE_INDEX && packageBlockers.length > 0) {
        kind = "review";
        title = "先重新核對套件批准";
        description = blockerSummary(packageBlockers, "套件批准已過期或尚未完成。");
        blockers = packageBlockers;
      } else if (statusIndex === READY_TO_FILE_INDEX) {
        kind = "status";
        title = "完成實際遞交並更新狀態";
        description =
          "案件狀態為「可遞交」，但尚未標記為「已遞交」。完成實際遞交後，請在下方案件操作將狀態更新至「已遞交」；其後才登記回條。";
        blockers = [];
      } else {
        kind = "status";
        title = "跟進簽署及交件程序";
        description = `案件狀態為「${statusLabel}」，但尚未標記為「已遞交」。完成簽署及所需核對後，請在下方案件操作更新案件狀態；其後才登記回條。`;
        blockers = [];
      }
    }
  } else if (packetReady) {
    if (statusIndex === NAR1_PREPARED_INDEX - 1) {
      kind = "packet";
      title = "準備交件套件";
      description = "文件及付款證據已齊備，核對後可準備套件並更新至「NAR1 已擬備」。";
    } else {
      kind = "status";
      title = "更新案件狀態";
      description = `文件及付款證據已齊備，但案件狀態仍為「${statusLabel}」。請先在下方案件操作逐步更新案件狀態；到達「已付款」後再準備套件。`;
    }
  } else if (readiness.blockers.some((blocker) => blocker.stage === "prepare")) {
    kind = "review";
    title = "處理交件阻礙";
    description = blockerSummary(readiness.blockers, "案件證據尚待核對。");
  } else {
    kind = "review";
    title = "先核對最新案件證據";
    description = "文件及付款證據尚未確認可準備交件，請重新核對案件資料。";
  }

  const preFiledReady = docsDone && paymentDone;
  const packetDone = statusIndex >= READY_TO_FILE_INDEX || receiptComplete || locked;
  const awaitingFiling = !locked && statusIndex < FILED_INDEX && statusIndex >= NAR1_PREPARED_INDEX;
  const packetCurrent =
    !packetDone &&
    preFiledReady &&
    (kind === "packet" ||
      kind === "status" ||
      (awaitingFiling && statusIndex < READY_TO_FILE_INDEX));
  const receiptDone = receiptComplete || locked;
  const receiptCurrent = !receiptDone && (kind === "receipt" || receiptPartial);

  const steps: CaseWorkspaceStep[] = [
    {
      label: "收集及覆核文件",
      state: locked || docsDone ? "done" : "current",
    },
    {
      label: "確認付款",
      state:
        locked || paymentDone
          ? "done"
          : kind === "payment" || (docsDone && !unknownReadiness)
            ? "current"
            : "upcoming",
    },
    {
      label: "準備及批准套件",
      state: packetDone ? "done" : packetCurrent ? "current" : "upcoming",
    },
    {
      label: "接納回條",
      state: receiptDone ? "done" : receiptCurrent ? "current" : "upcoming",
    },
  ];

  return {
    kind,
    title,
    description,
    steps,
    dueLabel,
    urgency,
    pendingRequired,
    paymentIncomplete,
    blockers,
    docBlockers,
    packetReady,
    receiptComplete,
    receiptStarted,
    receiptPartial,
  };
}
