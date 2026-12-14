import { useState, useSyncExternalStore } from "react";
import { ArrowRight, Building2, ClipboardList, RotateCcw } from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { pilotRequestPath } from "@/features/onboarding/pilot";
import { PRODUCTION_ORIGIN } from "@/features/runtime/public-origins";
import { ManagementReports } from "@/features/operations/reports/report-panel";
import { PREVIEW_SIZE } from "@/features/operations/reports/report";
import type { AuthenticatedActor } from "@/features/auth/types";
import { PRODUCT_NAME } from "@/lib/brand";
import { OnboardingWizard } from "./onboarding-wizard";
import { PlanDashboard } from "./plan-dashboard";
import {
  changeHandover,
  createScenario,
  demoReport,
  ownerLabel,
  roles,
  visibleCompanies,
  type DemoRole,
  type Scenario,
} from "./scenario";

const pageSize = 12;
const authRoles = { staff: "Staff", manager: "Manager", admin: "Admin" } as const;
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverReady = () => false;

function Showcase({
  demo,
  role,
  setRole,
  setDemo,
}: {
  demo: Scenario;
  role: DemoRole;
  setRole: (role: DemoRole) => void;
  setDemo: (demo: Scenario) => void;
}) {
  const [filter, setFilter] = useState<"all" | "exceptions">("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<string | null>(null);
  const visible = visibleCompanies(demo, role);
  const rows = visible.filter(
    (row) =>
      (filter === "all" || row.missing || row.due < demo.today) &&
      (row.name.includes(search.trim()) || row.cr.includes(search.trim().toUpperCase())),
  );
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const selected = rows.find((row) => row.cr === open);
  const reportsActor: AuthenticatedActor = {
    active: true,
    role: authRoles[role],
    userId: "fictional-demo-" + role,
    authUserId: "fictional-demo-" + role,
    teamId: role === "admin" ? null : "fictional-team-A",
  };
  const access = "d".repeat(64);
  function switchRole(next: DemoRole) {
    setOpen(null);
    setPage(1);
    setRole(next);
  }

  return (
    <div className="grid gap-4">
      <section
        aria-labelledby="work-title"
        className="grid gap-4 rounded-xl border bg-card p-4 sm:p-6"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="work-title" className="text-xl font-semibold">
              今日工作
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              香港 {demo.today} · 可見 {visible.length} 間示例公司
            </p>
          </div>
          <label className="grid gap-1 text-sm">
            示例身份
            <Select value={role} onChange={(event) => switchRole(event.target.value as DemoRole)}>
              {Object.entries(roles).map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid min-w-0 grow gap-1 text-sm">
            搜尋示例公司
            <Input
              type="search"
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
                setPage(1);
                setOpen(null);
              }}
            />
          </label>
          <Button
            aria-pressed={filter === "exceptions"}
            onClick={() => {
              setFilter(filter === "all" ? "exceptions" : "all");
              setPage(1);
              setOpen(null);
            }}
          >
            只看例外
          </Button>
          {role !== "staff" && (
            <ManagementReports
              key={role}
              actor={reportsActor}
              today={demo.today}
              search={search.trim()}
              readReport={async ({ data, signal }) => {
                if (signal.aborted || (data.intent !== "preview" && data.access !== access))
                  return { ok: false, reason: "unavailable" };
                const report = demoReport(demo, role, data.input);
                return {
                  ok: true,
                  access,
                  report:
                    data.intent === "preview"
                      ? { ...report, rows: report.rows.slice(0, PREVIEW_SIZE) }
                      : report,
                };
              }}
              confirmAccess={async ({ data, signal }) => data === access && !signal.aborted}
            />
          )}
        </div>
        <div
          className="overflow-x-auto rounded-md border"
          tabIndex={0}
          role="region"
          aria-label="示例客戶組合"
        >
          <table className="w-full min-w-[33rem] text-left text-sm">
            <thead className="bg-muted">
              <tr>
                {["公司", "申報到期日", "負責人", "需要跟進"].map((label) => (
                  <th scope="col" className="p-3" key={label}>
                    {label}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y">
              {rows.slice((page - 1) * pageSize, page * pageSize).map((row) => (
                <tr key={row.cr}>
                  <td className="p-2">
                    <Button
                      variant="link"
                      aria-pressed={open === row.cr}
                      onClick={() => setOpen(open === row.cr ? null : row.cr)}
                    >
                      {row.name}
                    </Button>
                  </td>
                  <td className="p-2 tabular-nums">
                    {row.due}
                    {row.due < demo.today && " · 已逾期"}
                  </td>
                  <td className="p-2">{ownerLabel(row.owner)}</td>
                  <td className="p-2">{row.missing ? "欠缺已簽署的 NAR1" : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && (
            <p role="status" className="p-4">
              沒有相符的示例公司。
            </p>
          )}
        </div>
        {selected && (
          <section className="rounded-md bg-muted p-3" aria-label="示例案件">
            <h3 className="font-semibold">
              {selected.name} · {selected.cr}
            </h3>
            <p>
              {selected.missing
                ? "欠缺已簽署的 NAR1。先核對文件再跟進。"
                : "此示例的簽署文件已齊備。"}
            </p>
            <p className="text-sm text-muted-foreground">提醒已暫停 · 沒有發送紀錄</p>
          </section>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span role="status">
            {rows.length} 筆 · 第 {page} / {pages} 頁
          </span>
          <div className="flex gap-2">
            <Button
              disabled={page <= 1}
              onClick={() => {
                setPage(page - 1);
                setOpen(null);
              }}
            >
              上一頁
            </Button>
            <Button
              disabled={page >= pages}
              onClick={() => {
                setPage(page + 1);
                setOpen(null);
              }}
            >
              下一頁
            </Button>
          </div>
        </div>
      </section>
      <section
        className="grid gap-3 rounded-xl border bg-card p-4 sm:p-6"
        aria-labelledby="handover-title"
      >
        <h2 id="handover-title" className="text-lg font-semibold">
          內部跟進演練
        </h2>
        <p>示例公司 001 · 核對缺少的簽署文件</p>
        <p role="status" className="text-sm">
          {!demo.handover ? "未分派" : demo.handover.pending ? "待示例職員接手" : "示例職員已接手"}
        </p>
        <div>
          {role !== "staff" && !demo.handover && (
            <Button onClick={() => setDemo(changeHandover(demo, role, "assign"))}>
              分派給示例職員
            </Button>
          )}
          {role === "staff" && demo.handover?.pending && (
            <Button onClick={() => setDemo(changeHandover(demo, role, "acknowledge"))}>
              確認接手
            </Button>
          )}
        </div>
      </section>
    </div>
  );
}

function Session({ now, locale }: { now: string; locale: "zh-HK" | "en" }) {
  const [demo, setDemo] = useState(() => createScenario(new Date(now)));
  const [role, setRole] = useState<DemoRole>("manager");
  const [view, setView] = useState<"work" | "setup" | "plans">("work");
  function changeRole(next: DemoRole) {
    setRole(next);
    if (next !== "admin" && view === "plans") setView("work");
  }
  return (
    <>
      <nav aria-label="示例導覽" className="flex flex-wrap gap-2">
        <Button
          aria-pressed={view === "work"}
          variant={view === "work" ? "primary" : "outline"}
          onClick={() => setView("work")}
        >
          <ClipboardList aria-hidden="true" />
          體驗日常工作
        </Button>
        <Button
          aria-pressed={view === "setup"}
          variant={view === "setup" ? "primary" : "outline"}
          onClick={() => setView("setup")}
        >
          <Building2 aria-hidden="true" />
          演練事務所設定
        </Button>
        {role === "admin" && (
          <Button
            aria-pressed={view === "plans"}
            variant={view === "plans" ? "primary" : "outline"}
            onClick={() => setView("plans")}
          >
            方案與用量
          </Button>
        )}
      </nav>
      <p className="text-sm text-muted-foreground">
        先查看最早到期的工作，再嘗試內部交接、管理報表及新事務所設定。
      </p>
      <div hidden={view !== "work"}>
        <Showcase demo={demo} role={role} setRole={changeRole} setDemo={setDemo} />
      </div>
      <div hidden={view !== "setup"}>
        <OnboardingWizard demo={demo} />
      </div>
      {role === "admin" && (
        <div hidden={view !== "plans"}>
          <PlanDashboard demo={demo} role={role} />
        </div>
      )}
      <a
        className="inline-flex items-center gap-2 justify-self-start text-sm font-semibold text-primary underline"
        href={`${PRODUCTION_ORIGIN}${pilotRequestPath(locale)}`}
      >
        申請試行開通 <ArrowRight size={16} aria-hidden="true" />
      </a>
    </>
  );
}

export function DemoExperience({
  now,
  locale = "zh-HK",
}: {
  now: string;
  locale?: "zh-HK" | "en";
}) {
  const [version, setVersion] = useState(0);
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverReady);
  return (
    <main lang="zh-HK" className="mx-auto grid max-w-6xl gap-4 px-4 py-6 sm:px-8">
      <PageHeader
        eyebrow={PRODUCT_NAME}
        title="互動產品示範"
        subtitle="100 間虛構公司 · 提醒已暫停 · 重新整理後重設"
        actions={
          hydrated ? (
            <Button onClick={() => setVersion((value) => value + 1)}>
              <RotateCcw aria-hidden="true" />
              重設示範
            </Button>
          ) : null
        }
      />
      {hydrated ? (
        <Session key={version} now={now} locale={locale} />
      ) : (
        <p role="status">正在載入互動示範…</p>
      )}
    </main>
  );
}
