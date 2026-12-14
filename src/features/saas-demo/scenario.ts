import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { transition, type FollowUpState } from "@/features/operations/follow-up";
import {
  makeReport,
  reportWindow,
  type Cell,
  type ReportInput,
} from "@/features/operations/reports/report";

export const roles = { staff: "職員", manager: "經理", admin: "管理員" } as const;
export type DemoRole = keyof typeof roles;
const people = { staff: "示例職員", manager: "示例經理", admin: "示例管理員", other: "另一組職員" };
export const ownerLabel = (owner: keyof typeof people) => people[owner];
type Company = {
  cr: string;
  name: string;
  due: string;
  team: "A" | "B";
  owner: keyof typeof people;
  missing: boolean;
  renewal: boolean;
  paused: true;
  collected: number;
};
export type Scenario = ReturnType<typeof createScenario>;

function dateAfter(today: string, days: number) {
  return new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
}

export function createScenario(now = new Date()) {
  const today = hongKongBusinessDate(now);
  const companies = Array.from(
    { length: 100 },
    (_, index): Company => ({
      cr: "E" + String(index + 1).padStart(7, "0"),
      name: "示例公司 " + String(index + 1).padStart(3, "0"),
      due: dateAfter(today, index - 3),
      team: index < 60 ? "A" : "B",
      owner: index >= 60 ? "other" : index % 4 === 3 ? "manager" : "staff",
      missing: index % 3 === 0,
      renewal: index % 5 === 1,
      paused: true,
      collected: (index % 3) * 900,
    }),
  );
  return { today, now, companies, handover: null as FollowUpState | null };
}

export function visibleCompanies(demo: Scenario, role: DemoRole) {
  return demo.companies.filter(
    (row) => role === "admin" || (row.team === "A" && (role === "manager" || row.owner === role)),
  );
}

const teamId = "e0000000-0000-4000-8000-000000000001";
const staffId = "e0000000-0000-4000-8000-000000000002";
const managerId = "e0000000-0000-4000-8000-000000000003";
const adminId = "e0000000-0000-4000-8000-000000000004";
const source = {
  kind: "filing",
  id: "e0000000-0000-4000-8000-000000000005",
  companyId: "e0000000-0000-4000-8000-000000000006",
} as const;

export function changeHandover(demo: Scenario, role: DemoRole, action: "assign" | "acknowledge") {
  if (role === "staff" && action === "assign") throw Error("只有示例主管可分派跟進。");
  const viewer = {
    manager: role !== "staff",
    id: { staff: staffId, manager: managerId, admin: adminId }[role],
  };
  const base = { source, expectedTeamId: teamId, revision: demo.handover?.revision ?? 0 };
  return {
    ...demo,
    handover: transition(
      demo.handover,
      action === "assign"
        ? {
            ...base,
            action: "start",
            note: "核對缺少的簽署文件",
            due: dateAfter(demo.today, 1),
            assigneeId: staffId,
          }
        : { ...base, action },
      viewer,
    ),
  };
}

export function demoReport(demo: Scenario, role: DemoRole, input: ReportInput) {
  if (role === "staff") throw Error("示例經理或管理員方可查閱管理報表。");
  const { start, end, today } = reportWindow(input, demo.now);
  const scoped = visibleCompanies(demo, role).filter(
    (row) => row.name.includes(input.q) || row.cr.includes(input.q.toUpperCase()),
  );
  const exceptions = (row: Company) => row.missing || row.due < today;
  const status = (row: Company) =>
    [row.due < today && "已逾期", row.missing && "欠缺已簽署的 NAR1"].filter(Boolean).join("、") ||
    "—";
  const followUp = (row: Company) =>
    demo.handover && row.cr === demo.companies[0].cr
      ? `示例職員 · ${demo.handover.pending ? "待接手" : "跟進中"}`
      : "—";
  let rows: Cell[][];
  switch (input.kind) {
    case "monthly":
      rows = scoped
        .filter((row) => row.due >= start && row.due <= end)
        .map((row) => [
          row.name,
          row.due.slice(0, 4),
          row.due,
          ownerLabel(row.owner),
          row.missing ? "等待文件" : "準備中",
          "—",
        ]);
      break;
    case "payments":
      rows = scoped.map((row) => [
        row.name,
        row.due.slice(0, 4),
        row.due,
        1800,
        row.collected,
        1800 - row.collected,
      ]);
      break;
    case "workload":
      rows = (["staff", "manager", "other"] as const).flatMap((owner) => {
        const filtered = scoped.filter((row) => row.owner === owner);
        if (!filtered.length) return [];
        const actions = filtered.filter((row) => followUp(row) !== "—").length;
        return [
          [
            ownerLabel(owner),
            filtered.length + filtered.filter((row) => row.renewal).length,
            filtered.filter((row) => row.due < today).length,
            filtered.filter((row) => row.due >= today && row.due <= dateAfter(today, 7)).length,
            filtered.filter(exceptions).length,
            actions,
            demo.handover?.pending ? actions : 0,
          ],
        ];
      });
      break;
    case "renewals":
      rows = scoped
        .filter((row) => row.renewal && dateAfter(row.due, 1) <= end)
        .map((row) => [
          row.name,
          "公司秘書服務續期",
          dateAfter(row.due, 1),
          ownerLabel(row.owner),
          dateAfter(row.due, 1) < today ? "已逾期" : "—",
          "—",
        ]);
      break;
    default:
      rows = scoped
        .filter((row) => (input.kind === "weekly" ? row.due <= end : exceptions(row)))
        .map((row) => [
          row.name,
          row.due.slice(0, 4) + (input.kind === "exceptions" ? " 年周年申報" : ""),
          row.due,
          ownerLabel(row.owner),
          status(row),
          followUp(row),
        ]);
  }
  return makeReport(
    input,
    demo.now,
    role === "admin" ? "示例資料 · 全公司" : "示例資料 · A 組",
    rows,
  );
}

export const columns = { registration: "示例登記編號", name: "公司名稱", deadline: "申報到期日" };
export type SampleColumn = keyof typeof columns;
export type Mapping = Record<"cr" | "name" | "due", SampleColumn | "">;
export type Sample = "issues" | "corrected";
export type ImportStatus = "ready" | "existing" | "duplicate" | "invalid";

export function previewImport(demo: Scenario, sample: Sample, mapping: Mapping) {
  if (!mapping.cr || !mapping.name || !mapping.due || new Set(Object.values(mapping)).size !== 3)
    return { mappingValid: false, rows: [] };
  const { cr, name, due } = mapping;
  const valid = ["E0000101", "示例新公司 A", dateAfter(demo.today, 10)];
  const sampleRows =
    sample === "issues"
      ? [
          valid,
          [demo.companies[0].cr, "示例現有公司", valid[2]],
          [...valid],
          ["E0000102", "", valid[2]],
          ["E0000103", "示例新公司 C", "2027-02-30"],
        ]
      : [
          valid,
          ["E0000102", "示例新公司 B", dateAfter(demo.today, 11)],
          ["E0000103", "示例新公司 C", dateAfter(demo.today, 12)],
        ];
  const seen = new Set<string>();
  const existing = new Set(demo.companies.map((row) => row.cr));
  const rows = sampleRows.map(([registration, companyName, deadline], index) => {
    const cell = { registration, name: companyName, deadline };
    const values = { cr: cell[cr].trim(), name: cell[name].trim(), due: cell[due].trim() };
    const parsed = new Date(values.due + "T00:00:00Z");
    const invalidDate =
      !/^\d{4}-\d{2}-\d{2}$/.test(values.due) ||
      !Number.isFinite(parsed.getTime()) ||
      parsed.toISOString().slice(0, 10) !== values.due;
    const problem = !/^E\d{7}$/.test(values.cr)
      ? ("badRegistration" as const)
      : !values.name
        ? ("missingName" as const)
        : invalidDate
          ? ("badDate" as const)
          : null;
    const status: ImportStatus = problem
      ? "invalid"
      : existing.has(values.cr)
        ? "existing"
        : seen.has(values.cr)
          ? "duplicate"
          : "ready";
    if (status === "ready") seen.add(values.cr);
    return { line: index + 2, ...values, status, problem };
  });
  return { mappingValid: true, rows };
}

export function canFinishSetup(
  profile: boolean,
  team: boolean,
  preview: ReturnType<typeof previewImport>,
) {
  return (
    profile &&
    team &&
    preview.mappingValid &&
    preview.rows.length > 0 &&
    preview.rows.every((row) => row.status === "ready")
  );
}
