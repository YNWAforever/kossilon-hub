import {
  filters,
  PAGE_SIZE,
  type PortfolioFilter,
  type PortfolioRow,
  type PortfolioQuery,
  type PortfolioPage,
  type PortfolioIssue,
} from "@/features/operations/portfolio";

const today = "2026-12-13";
const named = [
  "海嶺貿易有限公司",
  "青灣設計有限公司",
  "石澗科技有限公司",
  "長堤物流有限公司",
  "南岸顧問有限公司",
  "嘉景創意有限公司",
  "晴空食品有限公司",
  "雲峰科技有限公司",
];
const owners = ["陳欣", "葉明", "許詠晴", "林家榮"];
const date = (offset: number) =>
  new Date(Date.parse(today) + offset * 86400000).toISOString().slice(0, 10);
const identifier = (n: number) => "10000000-0000-4000-8000-" + String(n).padStart(12, "0");
const examples: PortfolioIssue[][] = [
  ["stalled", "missing"],
  ["quarantine"],
  ["cancelled", "rejected"],
  ["unassigned"],
  ["contact"],
  ["review"],
  ["missing"],
  ["scanBlocked"],
  [],
  [],
];
export const items: PortfolioRow[] = [];
for (let i = 0; i < 100; i++) {
  const num = i + 1;
  const remaining = i - 3;
  const issues = examples[i % 10].filter((issue) => issue !== "stalled" || remaining < 0);
  if (remaining < 0) issues.unshift("overdue");
  const companyId = identifier(num);
  const renewal = i % 10 === 3 || i % 10 === 8;
  const firstDocument = issues.includes("missing")
    ? "已簽署的 NAR1 周年申報表"
    : issues.includes("rejected")
      ? "董事名冊"
      : null;
  const row: PortfolioRow = {
    id: identifier(num + 100),
    kind: renewal ? "renewal" : "filing",
    companyId,
    companyName: named[i] ?? `示例公司 ${String(num).padStart(3, "0")}`,
    year: renewal ? null : 2026,
    serviceType: renewal ? "secretary" : null,
    ownerName: issues.includes("unassigned") ? null : owners[i % 4],
    dueDate: date(remaining),
    daysRemaining: remaining,
    lastActivity: renewal ? null : date(issues.includes("stalled") ? -10 : -2),
    firstDocument,
    documentCount: firstDocument ? 1 : 0,
    reviewCount: issues.includes("review") ? 1 : 0,
    quarantined: issues.includes("quarantine") ? 1 : 0,
    issues,
    paused: true,
    ready: !renewal && issues.length === 0,
    companyItems: 1,
    companyExceptions: issues.length ? 1 : 0,
  };
  if (i === 0) {
    row.companyItems = 2;
    row.companyExceptions = 2;
    items.push({
      ...row,
      id: identifier(201),
      kind: "renewal",
      year: null,
      serviceType: "registered_office",
      dueDate: date(7),
      daysRemaining: 7,
      lastActivity: null,
      firstDocument: null,
      documentCount: 0,
      issues: ["cancelled"],
    });
  }
  items.push(row);
}
items.sort((a, b) => a.daysRemaining! - b.daysRemaining! || a.companyId.localeCompare(b.companyId));
let fail = false;
export function simulateFailure() {
  fail = true;
}
export async function getPortfolioPage({ data }: { data: PortfolioQuery }): Promise<PortfolioPage> {
  if (fail) {
    fail = false;
    throw new Error("Offline trial failure");
  }
  const scope = items.filter(
    (row) =>
      (!data.companyId || row.companyId === data.companyId) &&
      (row.companyName.includes(data.q) || row.companyId.slice(-7).includes(data.q)),
  );
  function matching(key: PortfolioFilter) {
    const seen = new Set<string>();
    return scope.filter((row) => {
      switch (key) {
        case "overview":
          if (seen.has(row.companyId)) return false;
          seen.add(row.companyId);
          return true;
        case "all":
          return true;
        case "exceptions":
          return row.issues.length > 0;
        case "upcoming":
          return row.daysRemaining! >= 0 && row.daysRemaining! <= 7;
        case "paused":
          return row.paused;
        default:
          return row.issues.includes(key);
      }
    });
  }
  const counts = Object.fromEntries(
    filters.map((key) => [key, matching(key).length]),
  ) as PortfolioPage["counts"];
  const offset = (data.page - 1) * PAGE_SIZE;
  return {
    businessDate: today,
    total: counts[data.filter],
    counts,
    rows: matching(data.filter).slice(offset, offset + PAGE_SIZE),
  };
}
