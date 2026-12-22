import {
  getAnnualReturnCaseById,
  getBlockers,
  getAnnualReturnCases,
  getNextAction,
  getRiskLevel,
  hongKongDaysUntil,
  type AnnualReturnCase,
  type AnnualReturnPaymentStatus,
  type AnnualReturnStatus,
} from "@/lib/annual-return-store";
import { getClientPortalSnapshot, getDocumentArchiveRows } from "@/lib/client-portal-store";
import type { WorkViewKey, WorkViewRow } from "@/features/annual-return/work-views";
import { WORK_VIEWS } from "@/features/annual-return/work-views";
import type { ClientPaymentStatus } from "@/features/clients/types";
import type { CorporateChangeRequestDetail } from "@/features/corporate-changes/types";
import type { IncorporationCase } from "@/features/incorporation/types";
import type { NarRowDisposition } from "@/features/nar-import/mapping";
import { demoDate } from "@/lib/demo-calendar";
import { checklistItemText } from "@/lib/checklist-item-label";
import { CORPORATE_CHANGE_TYPE_LABELS } from "@/features/corporate-changes/labels";
import type { CaseBusinessContext } from "@/features/work-items/assignment-labels";
import {
  ACTION_GROUP_DEFINITIONS,
  type ActionGroupModel,
  type ActionItem,
  type ActionUrgency,
} from "@/features/workspace/action-model";
import { formatHKD } from "@/lib/format-money";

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
  incorporationDate: string;
  annualReturnBasisDate: string;
  registeredOffice: string;
  companySecretary: string;
  invoiceAmount: number;
};

const DEMO_COMPANY_PROFILES: Record<
  string,
  {
    crNumber: string;
    brNumber: string;
    registeredOffice: string;
    incorporationDate: string;
    companySecretary: string;
    invoiceAmount: number;
  }
> = {
  "c-crestview": {
    crNumber: "DEMO-CR-1001",
    brNumber: "DEMO-BR-1001",
    registeredOffice: "Unit 501, Sample Harbour Building, 10 Demo Road, Central, Hong Kong",
    incorporationDate: "2021-04-14",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 3800,
  },
  "c-delta": {
    crNumber: "DEMO-CR-1002",
    brNumber: "DEMO-BR-1002",
    registeredOffice: "Flat C, 12/F, Sample Commercial Centre, 22 Demo Road, Wan Chai, Hong Kong",
    incorporationDate: "2020-08-03",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 4200,
  },
  "c-aurora": {
    crNumber: "DEMO-CR-1003",
    brNumber: "DEMO-BR-1003",
    registeredOffice: "Room 1502, Example Tower, 68 Sample Avenue, Tsim Sha Tsui, Hong Kong",
    incorporationDate: "2019-11-18",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 3800,
  },
  "c-harbour": {
    crNumber: "DEMO-CR-1004",
    brNumber: "DEMO-BR-1004",
    registeredOffice: "Unit 808, Sample Tower, 18 Demo Street, Quarry Bay, Hong Kong",
    incorporationDate: "2022-01-10",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 3800,
  },
  "c-summit": {
    crNumber: "DEMO-CR-1005",
    brNumber: "DEMO-BR-1005",
    registeredOffice:
      "Room 1501, 15/F, Sample Commercial Centre, 66 Demo Road, Tsim Sha Tsui, Hong Kong",
    incorporationDate: "2020-06-22",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 5000,
  },
};

const PAYMENT: Record<AnnualReturnPaymentStatus, ClientPaymentStatus> = {
  paid: "Payment received",
  pending: "Payment pending",
  overdue: "Overdue",
};

function toClient(caseItem: AnnualReturnCase): DemoClientRecord {
  const profile = DEMO_COMPANY_PROFILES[caseItem.clientId] ?? {
    crNumber: "DEMO-CR-0000",
    brNumber: "DEMO-BR-0000",
    registeredOffice: "1 Demo Street, Hong Kong",
    incorporationDate: "2020-01-01",
    companySecretary: "Kossilon Secretaries Limited (Demo)",
    invoiceAmount: 3800,
  };
  return {
    id: caseItem.clientId,
    caseId: caseItem.id,
    companyName: caseItem.companyName,
    contactName: caseItem.contactName,
    phone: caseItem.phone,
    crNumber: profile.crNumber,
    brNumber: profile.brNumber,
    ownerName: caseItem.owner,
    teamName: "示範團隊",
    dueDate: caseItem.dueDate,
    paymentStatus: PAYMENT[caseItem.paymentStatus],
    status: "active",
    incorporationDate: profile.incorporationDate,
    annualReturnBasisDate: caseItem.basisDate,
    registeredOffice: profile.registeredOffice,
    companySecretary: profile.companySecretary,
    invoiceAmount: profile.invoiceAmount,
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

export type DemoAnnualReturnCaseView = {
  id: string;
  companyName: string;
  status: AnnualReturnStatus;
  dueDate: string;
  documents: AnnualReturnCase["documents"];
  timeline: AnnualReturnCase["timeline"];
  blockers: Array<{ id: string; type: string; label: string }>;
  daysRemaining: number;
  nextAction: string;
  readyForInternalApproval: boolean;
  filed: boolean;
};

export const DEMO_ANNUAL_STATUS_LABELS: Record<DemoAnnualReturnCaseView["status"], string> = {
  preparing: "準備中",
  "waiting-documents": "等待文件",
  "payment-pending": "待付款",
  "internal-review": "內部覆核",
  "ready-to-file": "可遞交",
  filed: "已遞交",
};

export function demoAnnualReturnCaseView(caseId: string): DemoAnnualReturnCaseView | undefined {
  const caseItem = getAnnualReturnCaseById(caseId);
  if (!caseItem) return undefined;
  const blockers = getBlockers(caseItem);
  const riskLevel = getRiskLevel(caseItem);
  const filed = caseItem.status === "filed";
  const readyForInternalApproval =
    !filed && (caseItem.status === "ready-to-file" || riskLevel === "ready-to-file");
  return {
    id: caseItem.id,
    companyName: caseItem.companyName,
    status: caseItem.status,
    dueDate: caseItem.dueDate,
    documents: caseItem.documents.map((document) => ({ ...document })),
    timeline: caseItem.timeline.map((event) => ({ ...event })),
    blockers: blockers.map(({ id, type, label }) => ({ id, type, label })),
    daysRemaining: hongKongDaysUntil(caseItem.dueDate),
    nextAction: filed
      ? "毋須跟進"
      : readyForInternalApproval
        ? "核對交件套件及人手批准"
        : getNextAction(caseItem),
    readyForInternalApproval,
    filed,
  };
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
  caseType: "annual_return" | "corporate_change_request";
  companyName: string;
  title: string;
  workType: string;
  ownerId: string | null;
  ownerName: string | null;
  ownerTeamName: string | null;
  status: "open" | "in_progress" | "blocked";
  escalationState: "none" | "warning" | "breach" | "acknowledged";
  priority: number;
  slaDueAt: string;
  filingDueDate: string;
  blocker: string;
  businessContext: CaseBusinessContext | null;
};

export type DemoWorkQueueOwner = {
  id: string;
  name: string;
  teamName: string;
};

const DEMO_QUEUE_OWNER_IDS = {
  amy: "11111111-1111-4111-8111-111111111111",
  calvin: "22222222-2222-4222-8222-222222222222",
  iris: "33333333-3333-4333-8333-333333333333",
  mandy: "44444444-4444-4444-8444-444444444444",
} as const;

type DemoWorkQueueBlockerCode =
  | "required_document_missing"
  | "payment_not_received"
  | "internal_review_pending"
  | "required_evidence_unverified";

type DemoWorkQueueSeed = Omit<
  DemoWorkQueueItem,
  "companyName" | "filingDueDate" | "businessContext"
> & {
  blockerCode?: DemoWorkQueueBlockerCode;
  receiptExceptions?: {
    unreconciled: number;
    rejected: number;
    unknown: number;
    awaitingManual: number;
  };
};

const DEMO_WORK_QUEUE_SEED: ReadonlyArray<DemoWorkQueueSeed> = [
  {
    id: "wq-crestview-missing",
    caseId: "ar-crestview",
    caseType: "annual_return",
    title: "追收 Signed NAR1",
    workType: "annual_return_case",
    ownerId: DEMO_QUEUE_OWNER_IDS.calvin,
    ownerName: "Calvin Ho",
    ownerTeamName: "示範團隊 A",
    status: "blocked",
    escalationState: "breach",
    priority: 95,
    slaDueAt: `${demoDate(-1)}T01:30:00.000Z`,
    blocker: "欠缺 Signed NAR1",
    blockerCode: "required_document_missing",
  },
  {
    id: "wq-crestview-review",
    caseId: "ar-crestview",
    caseType: "annual_return",
    title: "內部覆核周年申報",
    workType: "annual_return_case",
    ownerId: DEMO_QUEUE_OWNER_IDS.amy,
    ownerName: "Amy Chan",
    ownerTeamName: "示範團隊 A",
    status: "in_progress",
    escalationState: "warning",
    priority: 80,
    slaDueAt: `${demoDate(0)}T01:30:00.000Z`,
    blocker: "等待內部覆核",
    blockerCode: "internal_review_pending",
  },
  {
    id: "wq-crestview-receipt",
    caseId: "ar-crestview",
    caseType: "annual_return",
    title: "核對周年申報回件收據",
    workType: "annual_return_case",
    ownerId: DEMO_QUEUE_OWNER_IDS.calvin,
    ownerName: "Calvin Ho",
    ownerTeamName: "示範團隊 A",
    status: "in_progress",
    escalationState: "none",
    priority: 65,
    slaDueAt: `${demoDate(2)}T01:30:00.000Z`,
    blocker: "周年申報回件待核對，暫不可視為已受理",
    receiptExceptions: { unreconciled: 1, rejected: 0, unknown: 0, awaitingManual: 0 },
  },
  {
    id: "wq-delta-missing",
    caseId: "ar-delta",
    caseType: "annual_return",
    title: "追收更新重要控制人登記冊",
    workType: "annual_return_case",
    ownerId: DEMO_QUEUE_OWNER_IDS.iris,
    ownerName: "Iris Wong",
    ownerTeamName: "示範團隊 B",
    status: "open",
    escalationState: "warning",
    priority: 75,
    slaDueAt: `${demoDate(1)}T01:30:00.000Z`,
    blocker: "欠缺 Updated significant controller register",
    blockerCode: "required_document_missing",
  },
  {
    id: "wq-aurora-unassigned",
    caseId: "ar-aurora",
    caseType: "annual_return",
    title: "跟進周年申報文件",
    workType: "annual_return_case",
    ownerId: null,
    ownerName: null,
    ownerTeamName: null,
    status: "open",
    escalationState: "none",
    priority: 60,
    slaDueAt: `${demoDate(10)}T01:30:00.000Z`,
    blocker: "欠缺 Signed NAR1",
    blockerCode: "required_document_missing",
  },
  {
    id: "wq-harbour-ready",
    caseId: "ar-harbour",
    caseType: "annual_return",
    title: "準備周年申報交件套件",
    workType: "annual_return_case",
    ownerId: DEMO_QUEUE_OWNER_IDS.iris,
    ownerName: "Iris Wong",
    ownerTeamName: "示範團隊 B",
    status: "open",
    escalationState: "acknowledged",
    priority: 40,
    slaDueAt: `${demoDate(4)}T01:30:00.000Z`,
    blocker: "文件及付款證據齊備，等待人手交件",
  },
  {
    id: "wq-aurora-share",
    caseId: "cc-aurora-share",
    caseType: "corporate_change_request",
    title: "準備股份轉讓文件",
    workType: "corporate_change_request",
    ownerId: DEMO_QUEUE_OWNER_IDS.mandy,
    ownerName: "Mandy Lee",
    ownerTeamName: "示範團隊 B",
    status: "in_progress",
    escalationState: "warning",
    priority: 85,
    slaDueAt: `${demoDate(2)}T01:30:00.000Z`,
    blocker: "印花稅繳付收據待核對",
  },
];

export function demoWorkQueueItems(): DemoWorkQueueItem[] {
  const cases = new Map(getAnnualReturnCases().map((caseItem) => [caseItem.id, caseItem]));
  const changes = new Map(demoCorporateChanges().map((request) => [request.id, request]));
  return DEMO_WORK_QUEUE_SEED.map((seed) => {
    const { blockerCode, receiptExceptions, ...base } = seed;
    const annualCase = cases.get(seed.caseId);
    const corporateChange = changes.get(seed.caseId);
    const blockers =
      blockerCode && annualCase
        ? [
            {
              code: blockerCode,
              stage: "prepare" as const,
              message: seed.blocker,
              action: `/annual-returns/${seed.caseId}`,
            },
          ]
        : [];
    return {
      ...base,
      companyName: annualCase?.companyName ?? corporateChange?.companyName ?? "公司已不在記錄中",
      filingDueDate: annualCase?.dueDate ?? corporateChange?.dueDate ?? "",
      businessContext: annualCase
        ? {
            filingDueDate: annualCase.dueDate,
            sourceVersion: null,
            blockers,
            receiptExceptions: receiptExceptions
              ? {
                  unreconciled: receiptExceptions.unreconciled,
                  rejected: receiptExceptions.rejected,
                  unknown: receiptExceptions.unknown,
                }
              : null,
          }
        : null,
    };
  });
}

export function demoWorkQueuePage(input: Partial<DemoWorkQueueFilters> = {}): {
  items: DemoWorkQueueItem[];
  metrics: { dueToday: number; atRisk: number; breached: number; unassigned: number };
  owners: DemoWorkQueueOwner[];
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
      if (filters.view === "mine" && item.ownerId !== DEMO_QUEUE_OWNER_IDS.amy) return false;
      if (filters.view === "breached" && item.escalationState !== "breach") return false;
      if (filters.owner === "unassigned" && item.ownerId !== null) return false;
      if (
        filters.owner !== "all" &&
        filters.owner !== "unassigned" &&
        item.ownerId !== filters.owner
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
      unassigned: items.filter((item) => item.ownerId === null).length,
    },
    owners: [
      ...new Map(
        all.flatMap((item) =>
          item.ownerId
            ? [
                [
                  item.ownerId,
                  {
                    id: item.ownerId,
                    name: item.ownerName ?? "姓名待補",
                    teamName: item.ownerTeamName ?? "團隊待補",
                  },
                ] as const,
              ]
            : [],
        ),
      ).values(),
    ].sort(
      (left, right) =>
        left.name.localeCompare(right.name, "zh-HK") ||
        left.teamName.localeCompare(right.teamName, "zh-HK"),
    ),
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

function cloneIncorporationCase(caseItem: IncorporationCase): IncorporationCase {
  return { ...caseItem, checklist: caseItem.checklist.map((item) => ({ ...item })) };
}

export function demoIncorporationCases(): IncorporationCase[] {
  const cases: IncorporationCase[] = [
    {
      id: "inc-violet-harbour",
      proposedCompanyNameEn: "Violet Harbour Technology Limited",
      proposedCompanyNameZh: "紫港科技有限公司",
      proposedRegisteredOffice: "Unit 1203, 12/F, Sample Tower, 88 Demo Street, Central, Hong Kong",
      proposedCompanySecretary: "Kossilon Secretaries Limited (Demo)",
      registeredCapital: 10000,
      businessNature: "Software development and consulting",
      status: "Documents pending",
      ownerId: "demo-user-mandy",
      ownerName: "Mandy Lee",
      teamId: "demo-team-a",
      teamName: "示範團隊 A",
      targetCompletionDate: demoDate(12),
      companyId: null,
      completedAt: null,
      createdAt: `${demoDate(-5)}T02:00:00.000Z`,
      checklist: [
        {
          id: "inc-violet-nnc1",
          caseId: "inc-violet-harbour",
          itemLabel: "nnc1 incorporation form",
          required: true,
          status: "Received",
          note: null,
          receivedAt: `${demoDate(-2)}T02:00:00.000Z`,
          verifiedAt: null,
        },
        {
          id: "inc-violet-articles",
          caseId: "inc-violet-harbour",
          itemLabel: "articles of association",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-3)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-2)}T06:00:00.000Z`,
        },
        {
          id: "inc-violet-office",
          caseId: "inc-violet-harbour",
          itemLabel: "proof of registered office address",
          required: true,
          status: "Missing",
          note: null,
          receivedAt: null,
          verifiedAt: null,
        },
        {
          id: "inc-violet-identity",
          caseId: "inc-violet-harbour",
          itemLabel: "id / passport of each director & shareholder",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-4)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-3)}T02:00:00.000Z`,
        },
      ],
    },
    {
      id: "inc-amber-field",
      proposedCompanyNameEn: "Amber Field Studio Limited",
      proposedCompanyNameZh: "琥珀田設計有限公司",
      proposedRegisteredOffice:
        "Flat B, 9/F, Demo Arts Centre, 21 Sample Lane, Sham Shui Po, Hong Kong",
      proposedCompanySecretary: "Kossilon Secretaries Limited (Demo)",
      registeredCapital: 10000,
      businessNature: "Design and branding services",
      status: "Ready to file",
      ownerId: "demo-user-calvin",
      ownerName: "Calvin Ho",
      teamId: "demo-team-b",
      teamName: "示範團隊 B",
      targetCompletionDate: demoDate(6),
      companyId: null,
      completedAt: null,
      createdAt: `${demoDate(-12)}T02:00:00.000Z`,
      checklist: [
        {
          id: "inc-amber-nnc1",
          caseId: "inc-amber-field",
          itemLabel: "nnc1 incorporation form",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-9)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-8)}T02:00:00.000Z`,
        },
        {
          id: "inc-amber-articles",
          caseId: "inc-amber-field",
          itemLabel: "articles of association",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-9)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-8)}T02:00:00.000Z`,
        },
        {
          id: "inc-amber-office",
          caseId: "inc-amber-field",
          itemLabel: "proof of registered office address",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-7)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-6)}T02:00:00.000Z`,
        },
        {
          id: "inc-amber-identity",
          caseId: "inc-amber-field",
          itemLabel: "id / passport of each director & shareholder",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-8)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-7)}T02:00:00.000Z`,
        },
      ],
    },
    {
      id: "inc-summit-bamboo",
      proposedCompanyNameEn: "Summit Bamboo Holdings Limited",
      proposedCompanyNameZh: "峰竹控股有限公司",
      proposedRegisteredOffice:
        "Room 1501, 15/F, Sample Commercial Centre, 66 Demo Road, Tsim Sha Tsui, Hong Kong",
      proposedCompanySecretary: "Kossilon Secretaries Limited (Demo)",
      registeredCapital: 50000,
      businessNature: "Holding company",
      status: "Completed",
      ownerId: "demo-user-calvin",
      ownerName: "Calvin Ho",
      teamId: "demo-team-b",
      teamName: "示範團隊 B",
      targetCompletionDate: demoDate(-20),
      companyId: "c-summit",
      completedAt: `${demoDate(-21)}T04:00:00.000Z`,
      createdAt: `${demoDate(-60)}T02:00:00.000Z`,
      checklist: [
        {
          id: "inc-summit-nnc1",
          caseId: "inc-summit-bamboo",
          itemLabel: "nnc1 incorporation form",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-51)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-50)}T02:00:00.000Z`,
        },
        {
          id: "inc-summit-articles",
          caseId: "inc-summit-bamboo",
          itemLabel: "articles of association",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-51)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-50)}T02:00:00.000Z`,
        },
        {
          id: "inc-summit-office",
          caseId: "inc-summit-bamboo",
          itemLabel: "proof of registered office address",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-50)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-49)}T02:00:00.000Z`,
        },
      ],
    },
  ];
  return cases;
}

export function demoIncorporationCase(caseId: string): IncorporationCase | undefined {
  const found = demoIncorporationCases().find((caseItem) => caseItem.id === caseId);
  return found ? cloneIncorporationCase(found) : undefined;
}

export type DemoCorporateChange = CorporateChangeRequestDetail & {
  companyName: string;
  ownerName: string;
  dueDate: string;
};

const DEMO_CORPORATE_CHANGE_NULLS = {
  currentNameEn: null,
  currentNameZh: null,
  newNameEn: null,
  newNameZh: null,
  transferorShareholdingId: null,
  transfereeShareholdingId: null,
  transfereeNewShareholderName: null,
  transfereeNewShareholderAddress: null,
  sharesTransferred: null,
  consideration: null,
  stampDutyAmount: null,
  officerId: null,
  officerAction: null,
  newOfficerType: null,
  newOfficerName: null,
  newOfficerIdentificationType: null,
  newOfficerIdentificationNumber: null,
  newOfficerAddress: null,
  effectiveDate: null,
  currentRegisteredOffice: null,
  newRegisteredOffice: null,
  completedAt: null,
} as const;

export function demoCorporateChanges(): DemoCorporateChange[] {
  const requests: DemoCorporateChange[] = [
    {
      ...DEMO_CORPORATE_CHANGE_NULLS,
      id: "cc-crestview-address",
      companyId: "c-crestview",
      companyName: "Crestview Logistics Limited",
      changeType: "address_change",
      status: "Documents pending",
      ownerId: "demo-user-mandy",
      ownerName: "Mandy Lee",
      quotedFee: 2800,
      dueDate: demoDate(9),
      currentRegisteredOffice:
        "Unit 501, Sample Harbour Building, 10 Demo Road, Central, Hong Kong",
      newRegisteredOffice: "Suite 1808, 18/F, Example Tower, 88 Sample Avenue, Wan Chai, Hong Kong",
      effectiveDate: demoDate(14),
      createdAt: `${demoDate(-3)}T02:00:00.000Z`,
      updatedAt: `${demoDate(-1)}T04:00:00.000Z`,
      checklistItems: [
        {
          id: "cc-crestview-address-nr1",
          requestId: "cc-crestview-address",
          itemLabel: "nr1 form",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-2)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-1)}T02:00:00.000Z`,
        },
        {
          id: "cc-crestview-address-proof",
          requestId: "cc-crestview-address",
          itemLabel: "proof of new address",
          required: true,
          status: "Received",
          note: null,
          receivedAt: `${demoDate(-1)}T03:00:00.000Z`,
          verifiedAt: null,
        },
        {
          id: "cc-crestview-address-resolution",
          requestId: "cc-crestview-address",
          itemLabel: "board resolution approving address change",
          required: true,
          status: "Missing",
          note: null,
          receivedAt: null,
          verifiedAt: null,
        },
      ],
    },
    {
      ...DEMO_CORPORATE_CHANGE_NULLS,
      id: "cc-delta-name",
      companyId: "c-delta",
      companyName: "Delta Bloom Ventures Limited",
      changeType: "name_change",
      status: "Ready to file",
      ownerId: "demo-user-iris",
      ownerName: "Iris Wong",
      quotedFee: 3200,
      dueDate: demoDate(4),
      currentNameEn: "Delta Bloom Ventures Limited",
      newNameEn: "Delta Bloom Holdings Limited",
      createdAt: `${demoDate(-9)}T02:00:00.000Z`,
      updatedAt: `${demoDate(-2)}T04:00:00.000Z`,
      checklistItems: [
        {
          id: "cc-delta-name-nnc2",
          requestId: "cc-delta-name",
          itemLabel: "nnc2 form",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-5)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-4)}T02:00:00.000Z`,
        },
        {
          id: "cc-delta-name-resolution",
          requestId: "cc-delta-name",
          itemLabel: "special resolution for change of name",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-6)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-5)}T02:00:00.000Z`,
        },
        {
          id: "cc-delta-name-certificate",
          requestId: "cc-delta-name",
          itemLabel: "certificate of change of name",
          required: true,
          status: "Received",
          note: null,
          receivedAt: `${demoDate(-2)}T02:00:00.000Z`,
          verifiedAt: null,
        },
      ],
    },
    {
      ...DEMO_CORPORATE_CHANGE_NULLS,
      id: "cc-aurora-share",
      companyId: "c-aurora",
      companyName: "Aurora Trading Limited",
      changeType: "share_transfer",
      status: "Ready to file",
      ownerId: "demo-user-amy",
      ownerName: "Amy Chan",
      quotedFee: 4500,
      dueDate: demoDate(6),
      transferorShareholdingId: "demo-shareholding-aurora-1",
      transfereeNewShareholderName: "Pacific Demo Holdings Limited",
      transfereeNewShareholderAddress:
        "Unit 901, Sample Centre, 20 Demo Street, Kowloon, Hong Kong",
      sharesTransferred: 1000,
      consideration: 100000,
      stampDutyAmount: 200,
      createdAt: `${demoDate(-11)}T02:00:00.000Z`,
      updatedAt: `${demoDate(-1)}T04:00:00.000Z`,
      checklistItems: [
        {
          id: "cc-aurora-share-instrument",
          requestId: "cc-aurora-share",
          itemLabel: "instrument of transfer",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-7)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-6)}T02:00:00.000Z`,
        },
        {
          id: "cc-aurora-share-note",
          requestId: "cc-aurora-share",
          itemLabel: "bought & sold note",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-7)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-6)}T02:00:00.000Z`,
        },
        {
          id: "cc-aurora-share-transferee",
          requestId: "cc-aurora-share",
          itemLabel: "transferee id/address proof",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-5)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-4)}T02:00:00.000Z`,
        },
        {
          id: "cc-aurora-share-stamp",
          requestId: "cc-aurora-share",
          itemLabel: "stamp duty payment receipt",
          required: true,
          status: "Received",
          note: "等待核對印花稅繳付收據",
          receivedAt: `${demoDate(-1)}T03:00:00.000Z`,
          verifiedAt: null,
        },
      ],
    },
    {
      ...DEMO_CORPORATE_CHANGE_NULLS,
      id: "cc-harbour-officer",
      companyId: "c-harbour",
      companyName: "Harbour Pixel Studio Limited",
      changeType: "officer_change",
      status: "Completed",
      ownerId: "demo-user-iris",
      ownerName: "Iris Wong",
      quotedFee: 1800,
      dueDate: demoDate(-10),
      officerId: "demo-officer-harbour-1",
      officerAction: "appoint",
      newOfficerType: "director",
      newOfficerName: "Wong Siu Ming (Demo)",
      newOfficerIdentificationType: "passport",
      newOfficerAddress: "Flat 2, Sample Heights, 18 Demo Street, Kowloon, Hong Kong",
      effectiveDate: demoDate(-15),
      completedAt: `${demoDate(-10)}T04:00:00.000Z`,
      createdAt: `${demoDate(-20)}T02:00:00.000Z`,
      updatedAt: `${demoDate(-10)}T04:00:00.000Z`,
      checklistItems: [
        {
          id: "cc-harbour-officer-proof",
          requestId: "cc-harbour-officer",
          itemLabel: "new officer's id/address proof",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-17)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-16)}T02:00:00.000Z`,
        },
        {
          id: "cc-harbour-officer-nr1",
          requestId: "cc-harbour-officer",
          itemLabel: "nr1 form",
          required: true,
          status: "Verified",
          note: null,
          receivedAt: `${demoDate(-16)}T02:00:00.000Z`,
          verifiedAt: `${demoDate(-15)}T02:00:00.000Z`,
        },
      ],
    },
  ];
  return requests;
}

export type DemoDocumentSearchEntry = {
  id: string;
  caseId: string;
  companyName: string;
  title: string;
  filename: string;
  category: string;
  status: string;
  source: string;
  actor: string;
};

/** Plain search projection of the local archive rows, without Demo-only type coupling. */
export function demoDocumentSearchEntries(): DemoDocumentSearchEntry[] {
  return getDocumentArchiveRows(getAnnualReturnCases(), getClientPortalSnapshot()).map((row) => ({
    id: row.id,
    caseId: row.caseId,
    companyName: row.companyName,
    title: row.title,
    filename: row.filename,
    category: row.category,
    status: row.status,
    source: row.source,
    actor: row.actor,
  }));
}

export function demoCorporateChange(requestId: string): DemoCorporateChange | undefined {
  const found = demoCorporateChanges().find((request) => request.id === requestId);
  return found
    ? {
        ...found,
        checklistItems: found.checklistItems.map((item) => ({ ...item })),
      }
    : undefined;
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

function demoUrgency(daysRemaining: number | null): ActionUrgency {
  if (daysRemaining === null) return "normal";
  if (daysRemaining < 0) return "overdue";
  if (daysRemaining === 0) return "today";
  if (daysRemaining <= 7) return "soon";
  return "normal";
}

function demoDueLabel(daysRemaining: number | null, dueDate: string | null | undefined) {
  if (daysRemaining === null) return dueDate ?? undefined;
  if (daysRemaining < 0) return `已逾期 ${-daysRemaining} 日`;
  if (daysRemaining === 0) return "今日到期";
  return `尚餘 ${daysRemaining} 日`;
}

export function demoActionGroups(): ActionGroupModel[] {
  const clients = demoClients();
  const clientByCase = new Map(clients.map((client) => [client.caseId, client]));
  const seenAnnualCases = new Set<string>();
  const annualRows = (view: Parameters<typeof demoTodayPage>[0]["view"]) =>
    demoTodayPage({ view, q: "", sort: "deadline" }).rows;

  const takeAnnual = (view: Parameters<typeof demoTodayPage>[0]["view"]) =>
    annualRows(view).filter((row) => !seenAnnualCases.has(row.caseId));

  const annualAction = (
    row: ReturnType<typeof annualRows>[number],
    group: "needs" | "waiting" | "ready" | "manager",
  ): ActionItem => {
    seenAnnualCases.add(row.caseId);
    const client = clientByCase.get(row.caseId);
    const nextStep = {
      needs: "開啟案件並覆核已收到的文件",
      waiting: "向客戶跟進尚未提交的文件",
      ready: "核對交件套件及人手批准",
      manager: "核對回件及異常",
    }[group];
    const primaryLabel = {
      needs: "開始覆核",
      waiting: "跟進文件",
      ready: "核對交件套件",
      manager: "處理回件",
    }[group];
    const workLabel = {
      needs: `${row.returnYear} 周年申報 · 內部覆核`,
      waiting: `${row.returnYear} 周年申報 · 等待文件`,
      ready: `${row.returnYear} 周年申報 · 待核對交件`,
      manager: `${row.returnYear} 周年申報 · 回件異常`,
    }[group];
    return {
      id: `annual:${row.caseId}`,
      companyId: client?.id,
      companyName: row.companyName,
      workLabel,
      nextStep,
      reason: row.blocker,
      dueLabel: demoDueLabel(row.daysRemaining, row.filingDueDate),
      urgency: demoUrgency(row.daysRemaining),
      primaryLabel,
      primaryTarget: { kind: "annual-return", id: row.caseId, returnTo: "/today" },
      ...(client
        ? {
            secondaryLabel: "公司檔案",
            secondaryTarget: { kind: "company", id: client.id, returnTo: "/today" } as const,
          }
        : {}),
      details: [
        { label: "負責同事", value: row.ownerName },
        { label: "申報到期日", value: row.filingDueDate },
        { label: "申報年度", value: String(row.returnYear) },
      ],
    };
  };

  const needsYouAnnual = [...takeAnnual("awaitingMyReview"), ...takeAnnual("newlyReceived")].map(
    (row) => annualAction(row, "needs"),
  );
  const waitingAnnual = takeAnnual("chaseToday").map((row) => annualAction(row, "waiting"));
  const readyAnnual = takeAnnual("readyToFile").map((row) => annualAction(row, "ready"));
  const managerAnnual = takeAnnual("returnsAndExceptions").map((row) =>
    annualAction(row, "manager"),
  );

  const approvalOther: ActionItem[] = [];
  const waitingOther: ActionItem[] = [];
  const managerOther: ActionItem[] = [];

  for (const incorporation of demoIncorporationCases()) {
    if (incorporation.status === "Completed") continue;
    const missing = incorporation.checklist.filter(
      (item) => item.required && item.status !== "Verified",
    );
    const base = {
      id: `incorporation:${incorporation.id}`,
      companyName: incorporation.proposedCompanyNameEn,
      workLabel: "公司註冊",
      primaryTarget: {
        kind: "incorporation" as const,
        id: incorporation.id,
        returnTo: "/today",
      },
      details: [
        { label: "負責同事", value: incorporation.ownerName },
        { label: "目標完成日", value: incorporation.targetCompletionDate },
        { label: "狀態", value: incorporation.status },
      ],
    };
    const dueDate = incorporation.targetCompletionDate;
    const daysRemaining = hongKongDaysUntil(dueDate);
    if (incorporation.status === "Ready to file") {
      approvalOther.push({
        ...base,
        nextStep: "覆核公司註冊文件及交件資格",
        reason: "文件清單已核對，仍需人手核對交件證據；狀態標籤不代表已可交件。",
        dueLabel: demoDueLabel(daysRemaining, dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "覆核公司註冊",
      });
    } else if (incorporation.status === "Filed with Registrar") {
      managerOther.push({
        ...base,
        nextStep: "核對公司註冊回件及結果",
        reason: "已遞交但仍待核對登記結果，不能當作已完成。",
        dueLabel: demoDueLabel(daysRemaining, dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "核對公司註冊",
      });
    } else if (incorporation.status === "Documents pending" || incorporation.status === "Intake") {
      waitingOther.push({
        ...base,
        nextStep: "追收及核對缺少文件",
        reason:
          missing.length > 0
            ? `尚欠：${checklistItemText(missing[0]!.itemLabel)}`
            : "文件清單仍待核對。",
        dueLabel: demoDueLabel(daysRemaining, dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "開啟公司註冊",
      });
    }
  }

  for (const change of demoCorporateChanges()) {
    if (["Completed", "Cancelled"].includes(change.status)) continue;
    const missing = change.checklistItems.filter(
      (item) => item.required && item.status !== "Verified",
    );
    const client = clients.find((candidate) => candidate.id === change.companyId);
    const base = {
      id: `corporate-change:${change.id}`,
      companyId: client?.id,
      companyName: change.companyName,
      workLabel: `公司變更 · ${CORPORATE_CHANGE_TYPE_LABELS[change.changeType]}`,
      primaryTarget: {
        kind: "corporate-change" as const,
        id: change.id,
        returnTo: "/today",
      },
      ...(client
        ? {
            secondaryLabel: "公司檔案",
            secondaryTarget: { kind: "company" as const, id: client.id, returnTo: "/today" },
          }
        : {}),
      details: [
        { label: "負責同事", value: change.ownerName },
        { label: "狀態", value: change.status },
        { label: "報價", value: formatHKD(change.quotedFee) },
      ],
    };
    const daysRemaining = hongKongDaysUntil(change.dueDate);
    if (change.status === "Ready to file") {
      approvalOther.push({
        ...base,
        nextStep: "覆核公司變更文件及交件資格",
        reason: "文件清單已核對，仍需在個案內完成人手覆核；狀態標籤不代表已可交件。",
        dueLabel: demoDueLabel(daysRemaining, change.dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "覆核公司變更",
      });
    } else if (change.status === "Filed with Registrar") {
      managerOther.push({
        ...base,
        nextStep: "核對公司變更回件及結果",
        reason: "已遞交但仍待核對登記結果，不能當作已完成。",
        dueLabel: demoDueLabel(daysRemaining, change.dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "核對公司變更",
      });
    } else {
      waitingOther.push({
        ...base,
        nextStep: "追收及核對缺少文件",
        reason:
          missing.length > 0
            ? `尚欠：${checklistItemText(missing[0]!.itemLabel)}`
            : "文件清單仍待核對。",
        dueLabel: demoDueLabel(daysRemaining, change.dueDate),
        urgency: demoUrgency(daysRemaining),
        primaryLabel: "處理公司變更",
      });
    }
  }

  const itemsByGroup: Record<string, ActionItem[]> = {
    "needs-you": needsYouAnnual,
    "waiting-client": [...waitingAnnual, ...waitingOther],
    "ready-submit": readyAnnual,
    manager: [...managerAnnual, ...approvalOther, ...managerOther],
  };

  return ACTION_GROUP_DEFINITIONS.map((definition) => ({
    ...definition,
    items: itemsByGroup[definition.key] ?? [],
  }));
}
