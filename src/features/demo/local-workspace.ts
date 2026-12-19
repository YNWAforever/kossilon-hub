import {
  getAnnualReturnCases,
  hongKongDaysUntil,
  type AnnualReturnCase,
  type AnnualReturnPaymentStatus,
} from "@/lib/annual-return-store";
import type { WorkViewKey, WorkViewRow } from "@/features/annual-return/work-views";
import { WORK_VIEWS } from "@/features/annual-return/work-views";
import type { ClientPaymentStatus } from "@/features/clients/types";
import type { NarRowDisposition } from "@/features/nar-import/mapping";
import { demoDate } from "@/lib/demo-calendar";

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

export type DemoWorkQueueView = "mine" | "team" | "breached";
export type DemoWorkQueueSla = "all" | "none" | "warning" | "breach" | "acknowledged";
export type DemoWorkQueuePriority = "all" | "high" | "normal";
export type DemoWorkQueueStatus = "all" | "open" | "in_progress" | "blocked";
export type DemoWorkQueueSort = "deadline" | "priority";

export type DemoWorkQueueFilters = {
  view: DemoWorkQueueView;
  owner: string;
  workType: string;
  sla: DemoWorkQueueSla;
  priority: DemoWorkQueuePriority;
  status: DemoWorkQueueStatus;
  q: string;
  sort: DemoWorkQueueSort;
};

export type DemoWorkQueueItem = {
  id: string;
  caseId: string;
  companyName: string;
  title: string;
  workType: string;
  ownerName: string | null;
  status: "open" | "in_progress" | "blocked";
  escalationState: "none" | "warning" | "breach" | "acknowledged";
  priority: number;
  slaDueAt: string;
  filingDueDate: string;
  blocker: string;
};

const DEMO_WORK_QUEUE_SEED: ReadonlyArray<
  Omit<DemoWorkQueueItem, "companyName" | "filingDueDate">
> = [
  {
    id: "wq-crestview-missing",
    caseId: "ar-crestview",
    title: "追收 Signed NAR1",
    workType: "annual_return_case",
    ownerName: "Calvin Ho",
    status: "blocked",
    escalationState: "breach",
    priority: 95,
    slaDueAt: `${demoDate(-1)}T01:30:00.000Z`,
    blocker: "欠缺 Signed NAR1",
  },
  {
    id: "wq-crestview-review",
    caseId: "ar-crestview",
    title: "內部覆核周年申報",
    workType: "annual_return_case",
    ownerName: "Amy Chan",
    status: "in_progress",
    escalationState: "warning",
    priority: 80,
    slaDueAt: `${demoDate(0)}T01:30:00.000Z`,
    blocker: "等待內部覆核",
  },
  {
    id: "wq-delta-missing",
    caseId: "ar-delta",
    title: "追收更新重要控制人登記冊",
    workType: "annual_return_case",
    ownerName: "Iris Wong",
    status: "open",
    escalationState: "warning",
    priority: 75,
    slaDueAt: `${demoDate(1)}T01:30:00.000Z`,
    blocker: "欠缺 Updated significant controller register",
  },
  {
    id: "wq-aurora-unassigned",
    caseId: "ar-aurora",
    title: "跟進周年申報文件",
    workType: "annual_return_case",
    ownerName: null,
    status: "open",
    escalationState: "none",
    priority: 60,
    slaDueAt: `${demoDate(10)}T01:30:00.000Z`,
    blocker: "欠缺 Signed NAR1",
  },
  {
    id: "wq-harbour-ready",
    caseId: "ar-harbour",
    title: "準備周年申報交件套件",
    workType: "annual_return_case",
    ownerName: "Iris Wong",
    status: "open",
    escalationState: "acknowledged",
    priority: 40,
    slaDueAt: `${demoDate(4)}T01:30:00.000Z`,
    blocker: "文件及付款證據齊備，等待人手交件",
  },
];

export function demoWorkQueueItems(): DemoWorkQueueItem[] {
  const cases = new Map(getAnnualReturnCases().map((caseItem) => [caseItem.id, caseItem]));
  return DEMO_WORK_QUEUE_SEED.map((seed) => {
    const caseItem = cases.get(seed.caseId);
    return {
      ...seed,
      companyName: caseItem?.companyName ?? "未知示範公司",
      filingDueDate: caseItem?.dueDate ?? "",
    };
  });
}

export function demoWorkQueuePage(input: Partial<DemoWorkQueueFilters> = {}): {
  items: DemoWorkQueueItem[];
  metrics: { dueToday: number; atRisk: number; breached: number; unassigned: number };
  owners: string[];
  workTypes: string[];
} {
  const all = demoWorkQueueItems();
  const filters: DemoWorkQueueFilters = {
    view: "mine",
    owner: "all",
    workType: "all",
    sla: "all",
    priority: "all",
    status: "all",
    q: "",
    sort: "deadline",
    ...input,
  };
  const effectiveSla = filters.view === "breached" ? "breach" : filters.sla;
  const query = filters.q.trim().toLowerCase();
  const items = all
    .filter((item) => {
      if (filters.view === "mine" && item.ownerName !== "Amy Chan") return false;
      if (filters.view === "breached" && item.escalationState !== "breach") return false;
      if (filters.owner === "unassigned" && item.ownerName !== null) return false;
      if (
        filters.owner !== "all" &&
        filters.owner !== "unassigned" &&
        item.ownerName !== filters.owner
      )
        return false;
      if (filters.workType !== "all" && item.workType !== filters.workType) return false;
      if (effectiveSla !== "all" && item.escalationState !== effectiveSla) return false;
      if (filters.priority === "high" && item.priority < 70) return false;
      if (filters.priority === "normal" && item.priority >= 70) return false;
      if (filters.status !== "all" && item.status !== filters.status) return false;
      if (
        query &&
        !`${item.companyName} ${item.title} ${item.workType} ${item.blocker}`
          .toLowerCase()
          .includes(query)
      )
        return false;
      return true;
    })
    .sort((left, right) =>
      filters.sort === "priority"
        ? right.priority - left.priority || left.slaDueAt.localeCompare(right.slaDueAt)
        : left.slaDueAt.localeCompare(right.slaDueAt) || right.priority - left.priority,
    );
  const today = demoDate(0);
  return {
    items,
    metrics: {
      dueToday: items.filter((item) => item.slaDueAt.slice(0, 10) === today).length,
      atRisk: items.filter((item) => item.escalationState === "warning").length,
      breached: items.filter((item) => item.escalationState === "breach").length,
      unassigned: items.filter((item) => item.ownerName === null).length,
    },
    owners: [...new Set(all.flatMap((item) => (item.ownerName ? [item.ownerName] : [])))].sort(),
    workTypes: [...new Set(all.map((item) => item.workType))].sort(),
  };
}

export type DemoImportRowIssue = { severity: "blocking" | "warning"; message: string };
export type DemoImportRow = {
  id: string;
  rowNumber: number;
  externalClientId: string;
  companyName: string;
  clientId: string | null;
  caseId: string | null;
  disposition: NarRowDisposition;
  issues: DemoImportRowIssue[];
};

const DEMO_IMPORT_ROWS: ReadonlyArray<DemoImportRow> = [
  {
    id: "demo-import-row-1",
    rowNumber: 2,
    externalClientId: "DEMO-CL-001",
    companyName: "Aurora Trading Limited",
    clientId: "c-aurora",
    caseId: "ar-aurora",
    disposition: "new",
    issues: [],
  },
  {
    id: "demo-import-row-2",
    rowNumber: 3,
    externalClientId: "DEMO-CL-002",
    companyName: "Harbour Pixel Studio Limited",
    clientId: "c-harbour",
    caseId: "ar-harbour",
    disposition: "updated",
    issues: [{ severity: "warning", message: "年度資料與現有示範記錄不同，套用前需人手覆核。" }],
  },
  {
    id: "demo-import-row-3",
    rowNumber: 4,
    externalClientId: "DEMO-CL-003",
    companyName: "Delta Bloom Ventures Limited",
    clientId: "c-delta",
    caseId: "ar-delta",
    disposition: "unchanged",
    issues: [],
  },
  {
    id: "demo-import-row-4",
    rowNumber: 5,
    externalClientId: "DEMO-CL-004",
    companyName: "Crestview Logistics Limited",
    clientId: "c-crestview",
    caseId: "ar-crestview",
    disposition: "conflict",
    issues: [{ severity: "blocking", message: "另一個示範匯入已修改此公司。" }],
  },
  {
    id: "demo-import-row-5",
    rowNumber: 6,
    externalClientId: "DEMO-CL-9001",
    companyName: "未識別公司有限公司",
    clientId: null,
    caseId: null,
    disposition: "needsCompanyMapping",
    issues: [{ severity: "blocking", message: "找不到對應的示範公司。" }],
  },
  {
    id: "demo-import-row-6",
    rowNumber: 7,
    externalClientId: "DEMO-CL-9002",
    companyName: "（缺少公司名稱）",
    clientId: null,
    caseId: null,
    disposition: "invalid",
    issues: [{ severity: "blocking", message: "缺少公司名稱。" }],
  },
];

const DEMO_DISPOSITION_KEYS: readonly NarRowDisposition[] = [
  "new",
  "updated",
  "unchanged",
  "conflict",
  "invalid",
  "needsCompanyMapping",
];

export function demoImportsSnapshot() {
  const counts = Object.fromEntries(DEMO_DISPOSITION_KEYS.map((key) => [key, 0])) as Record<
    NarRowDisposition,
    number
  >;
  for (const row of DEMO_IMPORT_ROWS) counts[row.disposition] += 1;
  return {
    note: "以下是示範月表預覽。示範模式不會上載、套用或發出提醒，所有提醒保持暫停。",
    fileName: "DEMO-NAR-Monthly-2026-08.xlsx",
    sheetName: "8.2026",
    returnYear: 2026,
    parserVersion: "demo-sample-v1",
    rows: DEMO_IMPORT_ROWS.map((row) => ({
      ...row,
      issues: row.issues.map((issue) => ({ ...issue })),
    })),
    counts,
    previousBatches: [
      {
        id: "demo-import-batch-1",
        sourceFileName: "DEMO-NAR-Monthly-2026-08.xlsx",
        sheetName: "8.2026",
        rowCount: DEMO_IMPORT_ROWS.length,
        createdAt: `${demoDate(-5)}T02:00:00.000Z`,
      },
    ],
  };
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
