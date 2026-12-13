import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CalendarDays,
  ListChecks,
  PauseCircle,
  RefreshCw,
  Search,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { LoadingRows } from "@/components/ui/skeleton";
import type { AuthenticatedActor } from "@/features/auth/types";
import { SERVICE_TYPE_LABELS } from "@/features/service-subscriptions/constants";
import { useWorkDay } from "@/lib/use-work-day";
import { cn } from "@/lib/utils";
import {
  filters,
  PAGE_SIZE,
  STALLED_DAYS,
  portfolioReturnPath,
  type PortfolioFilter,
  type PortfolioPage,
  type PortfolioQuery,
  type PortfolioRow,
} from "./portfolio";
import { getPortfolioPage } from "./portfolio-server";

const names: Record<PortfolioFilter, string> = {
  overview: "客戶總覽",
  all: "全部項目",
  exceptions: "例外跟進",
  upcoming: "7 日內到期",
  overdue: "已逾期",
  stalled: `逾期且 ${STALLED_DAYS} 日未更新`,
  missing: "欠缺文件",
  rejected: "文件已退回",
  review: "待內部覆核",
  unassigned: "未有有效負責人",
  contact: "欠主要聯絡人或有效電郵",
  cancelled: "已取消提醒",
  quarantine: "文件隔離中",
  scanBlocked: "掃描未通過或未核實",
  paused: "提醒暫停中",
};
const shortcuts = [
  { key: "overview", icon: Building2 },
  { key: "overdue", icon: AlertTriangle },
  { key: "upcoming", icon: CalendarDays },
  { key: "exceptions", icon: ListChecks },
] as const;
type Change = (query: PortfolioQuery) => void;
const initial: PortfolioQuery = { page: 1, filter: "overview", q: "" };

function Deadline({ row }: { row: PortfolioRow }) {
  const days = row.daysRemaining;
  if (!row.dueDate || days === null)
    return <span className="text-muted-foreground">未有到期日</span>;
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums lg:block">
      <time dateTime={row.dueDate} className="font-medium">
        {row.dueDate}
      </time>
      <p
        className={cn(
          "text-xs font-medium lg:mt-1",
          days < 0
            ? "text-status-red-text"
            : days <= 7
              ? "text-status-orange-text"
              : "text-muted-foreground",
        )}
      >
        {days < 0 ? `逾期 ${-days} 日` : days === 0 ? "今日到期" : `尚餘 ${days} 日`}
      </p>
    </div>
  );
}

function nextSteps(row: PortfolioRow): string[] {
  const has = (key: PortfolioRow["issues"][number]) => row.issues.includes(key);
  const steps: string[] = [];
  if (has("scanBlocked")) steps.push("請勿開啟相關文件，先核對掃描紀錄");
  else if (has("quarantine"))
    steps.push(`${row.quarantined ? row.quarantined + " 份" : ""}文件等候掃描，請保持隔離`);
  else if (has("unassigned")) steps.push("請主管核對負責人");

  // A cancelled reminder says nothing about delivery, even when a file warning comes first.
  if (has("cancelled")) steps.push("未能確認送達，請核對發送紀錄，勿重發");
  if (row.firstDocument)
    steps.push(
      `${has("rejected") ? "核對退回原因" : "欠缺"} ${row.firstDocument}${row.documentCount > 1 ? ` 等 ${row.documentCount} 項` : ""}`,
    );
  if (steps.length) return steps;
  if (has("review")) return [`覆核 ${row.reviewCount} 份已收文件`];
  if (has("contact")) return ["請負責人核對聯絡資料"];
  if (row.kind === "renewal") return ["核對續期安排"];
  if (row.kind === "company") return ["核對公司資料及工作安排"];
  return [row.ready ? "交由覆核人核對套件" : "開啟案件核對申報條件"];
}

function WorkRow({
  row,
  query,
  onChange,
}: {
  row: PortfolioRow;
  query: PortfolioQuery;
  onChange: Change;
}) {
  const returnTo = portfolioReturnPath(query);
  const description =
    row.kind === "filing"
      ? `${row.year} 年周年申報`
      : row.serviceType
        ? `${SERVICE_TYPE_LABELS[row.serviceType]}續期`
        : "公司資料";
  const issues = row.issues.filter((issue) => issue !== "overdue");
  const otherExceptions = row.companyExceptions - (row.issues.length ? 1 : 0);
  const [primaryStep, ...otherSteps] = nextSteps(row);
  return (
    <li className="grid min-w-0 gap-3 px-4 py-4 text-sm [overflow-wrap:anywhere] lg:grid-cols-[minmax(0,1.45fr)_7rem_minmax(0,2fr)_minmax(7rem,1fr)_6rem] lg:items-start">
      <div className="min-w-0">
        <h3 className="font-semibold">{row.companyName}</h3>
        <p className="mt-1 text-xs text-muted-foreground">{description}</p>
        {row.kind === "filing" && (
          <p
            className={cn(
              "mt-1 text-xs",
              row.ready ? "font-medium text-status-green-text" : "text-muted-foreground",
            )}
          >
            {row.ready ? "申報套件可送審" : "申報套件未就緒"}
          </p>
        )}
        {query.filter === "overview" && row.companyItems > 1 && (
          <Button
            variant="link"
            className="mt-1 min-h-9 whitespace-normal text-left text-xs"
            onClick={() => onChange({ ...query, filter: "all", companyId: row.companyId, page: 1 })}
          >
            查看全部 {row.companyItems} 項
            {otherExceptions > 0 ? `（另有 ${otherExceptions} 項需跟進）` : ""}
          </Button>
        )}
      </div>
      <Deadline row={row} />
      <div className="min-w-0 space-y-2">
        <p
          className={cn("font-medium", row.ready && !row.issues.length && "text-status-green-text")}
        >
          {primaryStep}
        </p>
        {otherSteps.map((step) => (
          <p key={step} className="text-xs">
            {step}
          </p>
        ))}
        {issues.length > 0 && (
          <ul aria-label="例外原因" className="flex flex-wrap gap-1.5">
            {issues.map((issue) => (
              <li
                key={issue}
                className={cn(
                  "rounded px-1.5 py-1 text-xs font-medium",
                  issue === "rejected" || issue === "stalled" || issue === "scanBlocked"
                    ? "bg-status-red-soft text-status-red-text"
                    : issue === "review"
                      ? "bg-status-blue-soft text-status-blue-text"
                      : "bg-status-yellow-soft text-status-yellow-text",
                )}
              >
                {names[issue]}
              </li>
            ))}
          </ul>
        )}
        {row.issues.includes("stalled") && (
          <p className="text-xs text-muted-foreground">最後更新 {row.lastActivity}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 lg:block">
        <p>{row.ownerName ?? "待指派"}</p>
        <p className="flex items-center gap-1 text-xs text-muted-foreground lg:mt-1">
          {row.paused && <PauseCircle aria-hidden="true" className="size-3.5 shrink-0" />}
          {row.paused ? "自動提醒已暫停" : "自動提醒已啟用"}
        </p>
      </div>
      <Button asChild className="min-h-11 justify-self-start lg:justify-self-end" size="sm">
        {row.kind === "filing" ? (
          <Link
            to="/annual-returns/$id"
            params={{ id: row.id }}
            search={{ returnTo }}
            aria-label={`開啟案件 ${row.companyName} ${row.year}`}
          >
            開啟案件
          </Link>
        ) : (
          <Link
            to="/clients/$id"
            params={{ id: row.companyId }}
            hash={row.kind === "renewal" ? "service-subscriptions" : undefined}
            search={{ returnTo }}
            aria-label={`查看客戶 ${row.companyName} ${description}`}
          >
            查看客戶
          </Link>
        )}
      </Button>
    </li>
  );
}

function Results({
  page,
  query,
  onChange,
}: {
  page: PortfolioPage;
  query: PortfolioQuery;
  onChange: Change;
}) {
  const pages = Math.ceil(page.total / PAGE_SIZE);
  const overview = query.filter === "overview";
  return (
    <section aria-label="工作清單" className="min-w-0 rounded-lg border bg-card">
      <div className="flex flex-wrap items-baseline justify-between gap-2 p-4">
        <h2 className="font-semibold">{names[query.filter]}</h2>
        <p role="status" className="text-xs text-muted-foreground">
          {page.total} {overview ? "家公司 · 每家公司顯示最近一項" : "項"} · 按到期日排序
        </p>
      </div>
      {page.rows.length > 0 ? (
        <>
          <div
            aria-hidden="true"
            className="hidden grid-cols-[minmax(0,1.45fr)_7rem_minmax(0,2fr)_minmax(7rem,1fr)_6rem] gap-3 border-y bg-muted/50 px-4 py-2 text-xs font-medium text-muted-foreground lg:grid"
          >
            <span>公司及工作</span>
            <span>到期日</span>
            <span>待辦及例外</span>
            <span>負責人及提醒</span>
            <span className="text-right">詳情</span>
          </div>
          <ul aria-label="客戶工作" className="divide-y border-t lg:border-0">
            {page.rows.map((row) => (
              <WorkRow key={row.kind + row.id} row={row} query={query} onChange={onChange} />
            ))}
          </ul>
          {pages > 1 && (
            <nav
              aria-label="工作分頁"
              className="flex items-center justify-between gap-2 border-t px-4 py-3"
            >
              <Button
                className="min-h-11"
                disabled={query.page === 1}
                onClick={() => onChange({ ...query, page: query.page - 1 })}
              >
                <ArrowLeft aria-hidden="true" />
                上一頁
              </Button>
              <span className="text-sm tabular-nums">
                {query.page} / {pages}
              </span>
              <Button
                className="min-h-11"
                disabled={query.page >= pages}
                onClick={() => onChange({ ...query, page: query.page + 1 })}
              >
                下一頁
                <ArrowRight aria-hidden="true" />
              </Button>
            </nav>
          )}
        </>
      ) : (
        <div className="space-y-3 border-t px-4 py-8 text-center text-sm">
          <p>{page.total > 0 ? "此頁已沒有項目。" : "沒有符合目前條件的項目。"}</p>
          {page.total > 0 ? (
            <Button onClick={() => onChange({ ...query, page: 1 })}>返回第一頁</Button>
          ) : (
            <Button onClick={() => onChange(initial)}>清除篩選</Button>
          )}
        </div>
      )}
    </section>
  );
}

export function PortfolioPanel({
  actor,
  query,
  onChange,
}: {
  actor: AuthenticatedActor | null;
  query: PortfolioQuery;
  onChange: Change;
}) {
  const day = useWorkDay();
  const enabled =
    !!actor?.active &&
    !!actor.userId &&
    actor.role !== "Client" &&
    (actor.role === "Admin" || !!actor.teamId);
  const result = useQuery({
    queryKey: ["operations", "portfolio", actor, day, query],
    queryFn: ({ signal }) => getPortfolioPage({ data: query, signal }),
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchOnMount: "always",
    refetchInterval: 60000,
  });
  const page =
    enabled && result.isSuccess && result.fetchStatus === "idle" ? result.data : undefined;
  const setFilter = (filter: PortfolioFilter) => onChange({ ...query, filter, page: 1 });
  return (
    <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
      <PageHeader
        eyebrow="系統運作"
        title="客戶組合與例外"
        subtitle={page ? `香港工作日 ${page.businessDate} · 每分鐘更新` : undefined}
        actions={
          <>
            <Button asChild>
              <Link to="/operations" search={{}}>
                系統狀態
              </Link>
            </Button>
            {enabled && (
              <Button onClick={() => void result.refetch()} disabled={result.isFetching}>
                <RefreshCw aria-hidden="true" />
                更新資料
              </Button>
            )}
          </>
        }
      />
      {!enabled ? (
        <p role="alert">需要有效的職員權限。</p>
      ) : (
        <>
          <div
            className="grid grid-cols-2 divide-x overflow-hidden rounded-lg border bg-card md:grid-cols-4"
            aria-label="工作摘要"
          >
            {shortcuts.map(({ key, icon: Icon }) => (
              <Button
                key={key}
                variant="ghost"
                aria-pressed={key === query.filter}
                className={cn(
                  "h-auto flex-col items-start gap-2 rounded-none border-b px-4 py-3 text-left focus-visible:ring-inset md:border-b-0",
                  key === query.filter && "bg-accent shadow-[inset_0_-3px_0_var(--primary)]",
                )}
                onClick={() => setFilter(key)}
              >
                <span className="flex items-center gap-2">
                  <Icon
                    aria-hidden="true"
                    className={cn(key === "overdue" && "text-status-red-text")}
                  />
                  {names[key]}
                </span>
                <span className="font-display text-2xl font-semibold tabular-nums">
                  {page?.counts[key] ?? "—"}{" "}
                  <span className="text-xs font-normal text-muted-foreground">
                    {key === "overview" ? "家" : "項"}
                  </span>
                </span>
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <form
              className="flex min-w-0 flex-[1_1_18rem] items-center gap-2"
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
                onChange({ filter: query.filter, q, page: 1 });
              }}
            >
              <div className="relative min-w-0 flex-1">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground"
                />
                <Input
                  key={query.q}
                  name="q"
                  type="search"
                  aria-label="搜尋公司名稱或 CR"
                  placeholder="公司名稱或 CR"
                  maxLength={200}
                  defaultValue={query.q}
                  className="w-full pl-9"
                />
              </div>
              <Button type="submit">搜尋</Button>
            </form>
            <Select
              aria-label="篩選工作"
              className="max-w-full flex-[1_1_12rem] sm:flex-none"
              value={query.filter}
              onChange={(e) => setFilter(e.target.value as PortfolioFilter)}
            >
              {filters.map((key) => (
                <option value={key} key={key}>
                  {names[key]}
                  {page ? `（${page.counts[key]}${key === "overview" ? " 家" : " 項"}）` : ""}
                </option>
              ))}
            </Select>
            {query.companyId && (
              <Button onClick={() => onChange({ ...initial, q: query.q })}>返回全部客戶</Button>
            )}
            {query.q && (
              <Button variant="ghost" onClick={() => onChange({ ...query, q: "", page: 1 })}>
                清除搜尋
              </Button>
            )}
          </div>
          {result.isError || result.fetchStatus === "paused" ? (
            <p
              role="alert"
              className="rounded-md bg-status-yellow-soft p-4 text-sm text-status-yellow-text"
            >
              未能確認客戶組合，請核對權限或連線後再更新資料。
            </p>
          ) : page ? (
            <Results page={page} query={query} onChange={onChange} />
          ) : (
            <LoadingRows rows={5} label="載入客戶組合" />
          )}
        </>
      )}
    </main>
  );
}
