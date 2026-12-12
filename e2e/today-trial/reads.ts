import type { WorkViewRow } from "@/features/annual-return/work-views";
import type { DailyViewSearch } from "@/features/annual-return/daily-view-state";

const companies = [
  "海嶺貿易",
  "青沐設計",
  "晴港科技",
  "瑞星顧問",
  "南岸物流",
  "晨曦出版",
  "竹林工程",
  "雲帆資訊",
  "朗川實業",
  "柏舟商務",
];
const owners = ["陳小姐", "黃先生", "梁小姐", "林先生"];
const documents = [
  "已簽署的 NAR1 周年申報表",
  "商業登記證副本",
  "股東名冊",
  "董事登記冊",
  "地址證明",
];
const decisions = [
  { status: "skipped", reason: "no_primary_contact" },
  { status: "requires_review" },
  { status: "eligible", channel: "email" },
  { status: "none" },
  { status: "historical" },
] as const;
// Fixed exercise date makes the two sets comparable even if the trial spans weeks.
export const rows = Array.from({ length: 100 }, (_, i): WorkViewRow => {
  const n = String(i + 1).padStart(3, "0");
  // Each round has ten queues of five cases. Rotate the company in each
  // successive block, keeping the evidence load the same in matched rounds.
  const slot = i % 50;
  const group = (i < 50 ? "A" : "B") + ((slot + 3 * Math.floor(slot / 10) + 1) % 10);
  const days = Math.floor(i / 3) - 4;
  const evidence: NonNullable<WorkViewRow["evidence"]> = [
    { label: documents[i % 5], status: i % 5 === 1 ? "Rejected" : "Missing" },
  ];
  if (slot % 3 === 0)
    evidence.push(
      { label: "董事、成員確認書", status: "Missing" },
      { label: "公司章程", status: "Missing" },
    );
  return {
    caseId: `de000000-0000-4000-8000-000000000${n}`,
    companyName: `${companies[i % 10]}有限公司 · ${n} · ${group}`,
    ownerName: owners[i % 4],
    returnYear: 2026,
    daysRemaining: days,
    filingDueDate: new Date(Date.UTC(2026, 11, 13 + days)).toISOString().slice(0, 10),
    evidence,
    blocker: evidence.map((e) => e.label).join("、"),
  };
});

const matches = (q: string) =>
  rows.filter((row) =>
    [row.companyName, row.ownerName, String(row.returnYear)].some((value) =>
      value.includes(q.trim()),
    ),
  );
export async function getAnnualReturnWorkMetrics({ data }: { data: { q: string } }) {
  return {
    chaseToday: matches(data.q).length,
    awaitingMyReview: 0,
    newlyReceived: 0,
    returnsAndExceptions: 0,
    readyToFile: 0,
  };
}
export async function getAnnualReturnWorkPage({
  data,
}: {
  data: DailyViewSearch & { limit: number };
}) {
  const items = data.view === "chaseToday" ? matches(data.q) : [];
  if (data.sort === "company")
    items.sort((a, b) => a.companyName.localeCompare(b.companyName, "zh-HK"));
  const start = Number(data.cursor ?? 0);
  const end = start + data.limit;
  return { rows: items.slice(start, end), nextCursor: end < items.length ? String(end) : null };
}
export async function getOtherBusinessWorkPage() {
  return { rows: [], nextCursor: null };
}

let unavailable = false;
export function failNextPreview() {
  unavailable = true;
}
export function caseReference(id: string) {
  checkAvailability();
  const sample = decisions[(Number(id.slice(-3)) - 1) % 5];
  switch (sample.status) {
    case "skipped":
      return "沒有主要聯絡人";
    case "requires_review":
      return "文件已退回 · 需人手跟進";
    case "eligible":
      return "符合電郵提醒條件";
    case "none":
      return "本次沒有自動提醒";
    case "historical":
      return "歷史匯入 · 不會自動提醒";
  }
}
function checkAvailability() {
  if (unavailable) {
    unavailable = false;
    throw new Error("Exercise unavailable");
  }
}
export async function getTodayReminderDecisions({ data }: { data: { caseIds: string[] } }) {
  checkAvailability();
  return data.caseIds.map((caseId) => ({
    caseId,
    ...decisions[(Number(caseId.slice(-3)) - 1) % 5],
  }));
}
