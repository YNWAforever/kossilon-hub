import {
  getAnnualReturnCases,
  hongKongDaysUntil,
  type AnnualReturnCase,
  type AnnualReturnPaymentStatus,
} from "@/lib/annual-return-store";
import type { WorkViewKey, WorkViewRow } from "@/features/annual-return/work-views";
import { WORK_VIEWS } from "@/features/annual-return/work-views";
import type { ClientPaymentStatus } from "@/features/clients/types";

export type DemoClientRecord = {
  id: string;
  caseId: string;
  companyName: string;
  contactName: string;
  phone: string;
  crNumber: string;
  brNumber: string;
  ownerName: string;
  teamName: string;
  dueDate: string;
  paymentStatus: ClientPaymentStatus;
  status: "active";
};

const DEMO_REGISTRATION: Record<string, { crNumber: string; brNumber: string }> = {
  "c-crestview": { crNumber: "DEMO-CR-1001", brNumber: "DEMO-BR-1001" },
  "c-delta": { crNumber: "DEMO-CR-1002", brNumber: "DEMO-BR-1002" },
  "c-aurora": { crNumber: "DEMO-CR-1003", brNumber: "DEMO-BR-1003" },
  "c-harbour": { crNumber: "DEMO-CR-1004", brNumber: "DEMO-BR-1004" },
  "c-summit": { crNumber: "DEMO-CR-1005", brNumber: "DEMO-BR-1005" },
};

const PAYMENT: Record<AnnualReturnPaymentStatus, ClientPaymentStatus> = {
  paid: "Payment received",
  pending: "Payment pending",
  overdue: "Overdue",
};

function toClient(caseItem: AnnualReturnCase): DemoClientRecord {
  const registration = DEMO_REGISTRATION[caseItem.clientId] ?? {
    crNumber: "DEMO-CR-0000",
    brNumber: "DEMO-BR-0000",
  };
  return {
    id: caseItem.clientId,
    caseId: caseItem.id,
    companyName: caseItem.companyName,
    contactName: caseItem.contactName,
    phone: caseItem.phone,
    crNumber: registration.crNumber,
    brNumber: registration.brNumber,
    ownerName: caseItem.owner,
    teamName: "示範團隊",
    dueDate: caseItem.dueDate,
    paymentStatus: PAYMENT[caseItem.paymentStatus],
    status: "active",
  };
}

export function demoClients(): DemoClientRecord[] {
  return getAnnualReturnCases().map(toClient);
}

export function demoClient(clientId: string): DemoClientRecord | undefined {
  return demoClients().find((client) => client.id === clientId);
}

function missingDocuments(caseItem: AnnualReturnCase): string[] {
  return caseItem.documents
    .filter((document) => document.required && !document.received)
    .map((document) => document.label);
}

function matchesView(caseItem: AnnualReturnCase, view: WorkViewKey): boolean {
  if (caseItem.status === "filed") return false;
  const missing = missingDocuments(caseItem);
  if (view === "chaseToday") {
    return missing.length > 0 && hongKongDaysUntil(caseItem.dueDate) <= 30;
  }
  if (view === "newlyReceived") {
    return (
      caseItem.documents.some((document) => document.received) &&
      caseItem.reviewStatus !== "approved"
    );
  }
  if (view === "awaitingMyReview") {
    return caseItem.reviewStatus === "in-review";
  }
  if (view === "readyToFile") {
    return caseItem.status === "ready-to-file";
  }
  return caseItem.paymentStatus === "overdue" || hongKongDaysUntil(caseItem.dueDate) < 0;
}

function blockerFor(caseItem: AnnualReturnCase, view: WorkViewKey): string {
  const missing = missingDocuments(caseItem);
  if (view === "readyToFile") return "文件及付款證據齊備，可準備人手批准。示範模式不會交件。";
  if (view === "returnsAndExceptions") {
    return caseItem.paymentStatus === "overdue"
      ? "示範紀錄：付款逾期，需人手跟進。"
      : "示範紀錄：限期已過，需人手跟進。";
  }
  if (missing.length > 0) return `欠缺${missing.join("、")}`;
  if (caseItem.paymentStatus !== "paid") return "付款尚未確認";
  return "等待內部覆核";
}

function toRow(caseItem: AnnualReturnCase, view: WorkViewKey): WorkViewRow {
  return {
    caseId: caseItem.id,
    companyName: caseItem.companyName,
    returnYear: Number(caseItem.dueDate.slice(0, 4)),
    filingDueDate: caseItem.dueDate,
    daysRemaining: hongKongDaysUntil(caseItem.dueDate),
    ownerName: caseItem.owner,
    blocker: blockerFor(caseItem, view),
    evidence: missingDocuments(caseItem).map((label) => ({ label, status: "Missing" as const })),
  };
}

export function demoTodayPage(input: {
  view: WorkViewKey;
  q: string;
  sort: "deadline" | "company";
}): { rows: WorkViewRow[]; counts: Record<WorkViewKey, number> } {
  const cases = getAnnualReturnCases();
  const query = input.q.trim().toLowerCase();
  const counts = Object.fromEntries(
    WORK_VIEWS.map((view) => [
      view.key,
      cases.filter((caseItem) => matchesView(caseItem, view.key)).length,
    ]),
  ) as Record<WorkViewKey, number>;
  const rows = cases
    .filter((caseItem) => matchesView(caseItem, input.view))
    .filter((caseItem) => caseItem.companyName.toLowerCase().includes(query))
    .map((caseItem) => toRow(caseItem, input.view))
    .sort((left, right) =>
      input.sort === "company"
        ? left.companyName.localeCompare(right.companyName)
        : left.filingDueDate.localeCompare(right.filingDueDate),
    );
  return { rows, counts };
}

export function demoOperationsSnapshot() {
  return {
    note: "示範模式只顯示虛構排程及隊列，沒有讀取正式資料庫，也沒有發送任何訊息。",
    remindersPaused: true,
    messagesSent: 0,
    scheduler: {
      state: "正常",
      lastRun: "示範紀錄，並非正式排程",
      summary: "示範排程顯示為正常。正式提醒仍然暫停。",
    },
    queues: [
      { label: "文件掃描", pending: 1, dueNow: 0, processing: 0, retrying: 0, failed: 0 },
      { label: "文件分析", pending: 0, dueNow: 0, processing: 0, retrying: 0, failed: 0 },
      { label: "訊息派送", pending: 0, dueNow: 0, processing: 0, retrying: 0, failed: 0 },
    ],
    companies: demoClients().map((client) => ({
      companyName: client.companyName,
      remindersPaused: true,
    })),
    runs: [
      {
        id: "demo-run-1",
        scheduledFor: "示範時段",
        outcome: "成功",
        sent: 0,
        suppressed: 0,
      },
    ],
  };
}

export function demoPilotSnapshot() {
  return {
    note: "示範模式只顯示虛構試行狀態。此頁不會發送訊息、不會啟動提醒，也不會讀取正式公司紀錄。",
    remindersPaused: true,
    messagesSent: 0,
    firmName: "示範秘書公司",
    gates: [
      { id: "candidate-frozen", label: "候選版本已凍結", passed: false },
      { id: "migration-rollback-rehearsed", label: "遷移及回滾已演練", passed: false },
      { id: "compatible-shadow-deployment", label: "相容影子部署", passed: false },
      { id: "shadow-opening-passed", label: "影子開放檢查通過", passed: false },
      { id: "first-firm-authorized", label: "首間公司已授權", passed: false },
    ],
    scorecard: [
      { label: "已完成的示範案件", value: "1" },
      {
        label: "仍待跟進的示範案件",
        value: String(demoTodayPage({ view: "chaseToday", q: "", sort: "deadline" }).rows.length),
      },
      { label: "已發送訊息", value: "0" },
    ],
  };
}
