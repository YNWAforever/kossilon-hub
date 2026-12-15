import { pageTitle } from "@/lib/page-title";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, type SearchSchemaInput } from "@tanstack/react-router";

import { DemoUnavailable } from "@/components/demo-unavailable";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NotificationDispatchCard } from "@/features/operations/notification-dispatch-card";
import { ReminderPreviewPanel } from "@/features/operations/reminder-preview-card";
import { PortfolioPanel } from "@/features/operations/portfolio-panel";
import { portfolioSearch } from "@/features/operations/portfolio";
import { getOperationsHealth } from "@/features/operations/server-fns";
import {
  dispatchCountLabel,
  type MaintenanceHealthState,
  type MaintenanceRunOutcome,
} from "@/features/operations/health";
import type { JobQueueDepth } from "@/features/operations/repository";
import { earliestMissingLabel, type SchemaHealthState } from "@/features/operations/schema-health";
import { TrustCentrePanel } from "@/features/trust/trust-centre-panel";
import { TenantPanel } from "@/features/trust/tenant-panel";
import { formatHongKongTimestamp } from "@/features/whatsapp/conversations";

/**
 * 系統運作 — whether the parts of the product that run without a person are
 * running at all.
 *
 * Every other screen reads tables a human writes to, so a five-minute schedule
 * that stopped firing leaves all of them looking completely normal. This is the
 * only screen where an absence of data is itself the finding, and it says so in
 * words rather than leaving a blank panel to be read as reassurance.
 */

export const Route = createFileRoute("/operations")({
  head: () => ({ meta: [{ title: pageTitle("系統運作") }] }),
  validateSearch: (
    input: SearchSchemaInput & {
      view?: unknown;
      q?: unknown;
      filter?: unknown;
      companyId?: unknown;
      ownerId?: unknown;
      page?: unknown;
    },
  ) => portfolioSearch(input),
  component: OperationsRoute,
});

const STATE_LABEL: Record<MaintenanceHealthState, string> = {
  "never-observed": "從未觀察到執行",
  stale: "排程已停止",
  failing: "最近一次執行失敗",
  degraded: "部分環節失敗",
  healthy: "正常",
};

// `never-observed` is amber, not grey and not green. It is an unknown, and an
// unknown about the one subsystem nobody watches is worth a colour.
const STATE_TONE: Record<MaintenanceHealthState, string> = {
  "never-observed": "bg-status-yellow-soft text-status-yellow-text",
  stale: "bg-status-red-soft text-status-red-text",
  failing: "bg-status-red-soft text-status-red-text",
  degraded: "bg-status-yellow-soft text-status-yellow-text",
  healthy: "bg-status-green-soft text-status-green-text",
};

const OUTCOME_LABEL: Record<MaintenanceRunOutcome, string> = {
  succeeded: "成功",
  partial: "部分成功",
  failed: "失敗",
};

const SCHEMA_LABEL: Record<SchemaHealthState, string> = {
  unavailable: "無法讀取",
  "no-ledger": "無法判斷",
  behind: "落後於程式",
  ahead: "領先於程式",
  diverged: "與程式不一致",
  current: "一致",
};

// `no-ledger` is amber for the same reason `never-observed` is: it is an
// unknown, and an unknown about whether the tables exist is not a green.
// `ahead` is red rather than amber -- it means the running code is older than
// the database, which running the migrator cannot fix.
const SCHEMA_TONE: Record<SchemaHealthState, string> = {
  unavailable: "bg-status-yellow-soft text-status-yellow-text",
  "no-ledger": "bg-status-yellow-soft text-status-yellow-text",
  behind: "bg-status-red-soft text-status-red-text",
  ahead: "bg-status-red-soft text-status-red-text",
  diverged: "bg-status-red-soft text-status-red-text",
  current: "bg-status-green-soft text-status-green-text",
};

function QueueRow({ label, depth }: { label: string; depth: JobQueueDepth }) {
  return (
    <tr className="border-t">
      <td className="px-4 py-2">{label}</td>
      <td className="px-4 py-2 tabular-nums">{depth.pending}</td>
      <td className="px-4 py-2 tabular-nums">{depth.dueNow}</td>
      <td className="px-4 py-2 tabular-nums">{depth.processing}</td>
      {/* Retrying is live work, not wreckage. Shown apart from 失敗 because the
          two need opposite reactions: one resolves itself, one needs a person. */}
      <td className="px-4 py-2 tabular-nums">{depth.retrying}</td>
      <td className="px-4 py-2 tabular-nums">{depth.failed}</td>
      <td className="px-4 py-2 text-muted-foreground">
        {/* A depth alone cannot tell a busy queue from a stuck one. */}
        {depth.oldestPendingAt ? formatHongKongTimestamp(depth.oldestPendingAt) : "—"}
      </td>
    </tr>
  );
}

function OperationsRoute() {
  const { dataMode, actor } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();

  const healthQuery = useQuery({
    queryKey: ["operations", "health"],
    queryFn: () => getOperationsHealth(),
    enabled: dataMode === "production" && search.view !== "portfolio",
    retry: false,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });

  if (dataMode !== "production") {
    return (
      <main className="flex-1 space-y-4 p-6">
        <PageHeader eyebrow="管理" title="系統運作" />
        <DemoUnavailable message="系統運作讀取正式資料。示範模式沒有排程，也沒有可讀取的執行紀錄。" />
      </main>
    );
  }

  if (search.view === "portfolio") {
    // The router can retain unrelated URL parameters. Only forward the
    // independently validated portfolio inputs to the strict server read.
    const { view, q, filter, page, companyId, ownerId } = search;
    const query = {
      q,
      filter,
      page,
      ...(companyId ? { companyId } : {}),
      ...(ownerId ? { ownerId } : {}),
    };
    return (
      <PortfolioPanel
        key={JSON.stringify(actor)}
        actor={actor}
        query={query}
        onChange={(next) => void navigate({ search: { view, ...next } })}
      />
    );
  }

  // A failed refresh leaves the previous data in Query's cache. Do not render
  // its green health labels as a current observation after access/read failure,
  // or while a reconnect is still waiting for a fresh authorised response.
  const unavailable = healthQuery.isError || healthQuery.fetchStatus === "paused";
  const view = unavailable || healthQuery.isFetching ? undefined : healthQuery.data;
  const readError = healthQuery.error as { status?: number; statusCode?: number } | null;
  // Retain facts only for a known temporary 503. Access failures must not
  // expose a cached observation, and cached healthy labels are never current.
  const previous =
    unavailable && (readError?.status ?? readError?.statusCode) === 503
      ? healthQuery.data
      : undefined;

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="管理"
        title="系統運作"
        subtitle="所有時間均為香港時間（UTC+8）；此頁開啟時每分鐘更新。"
        actions={
          <>
            {actor?.active && actor.userId && actor.role !== "Client" && (
              <Button asChild variant="primary">
                <Link to="/operations" search={{ view: "portfolio" }}>
                  客戶組合與例外
                </Link>
              </Button>
            )}
            <Button
              type="button"
              onClick={() => void healthQuery.refetch()}
              disabled={healthQuery.isFetching}
            >
              {healthQuery.isFetching ? "正在更新" : "重新載入"}
            </Button>
          </>
        }
      />

      {healthQuery.dataUpdatedAt > 0 ? (
        <p className="text-sm text-muted-foreground">
          最近成功讀取：{formatHongKongTimestamp(new Date(healthQuery.dataUpdatedAt).toISOString())}
          。讀取成功不代表排程或供應商操作成功。
        </p>
      ) : null}

      {healthQuery.isFetching && !unavailable ? (
        <p role="status" className="text-sm text-muted-foreground">
          正在載入系統運作狀態…
        </p>
      ) : null}

      {unavailable ? (
        <p
          role="alert"
          className="rounded-md bg-status-yellow-soft px-3 py-2 text-sm text-status-yellow-text"
        >
          {healthQuery.fetchStatus === "paused"
            ? "連線暫停，現時狀態未知。恢復連線後會重新讀取。"
            : "無法載入系統運作狀態，現時狀態未知。請重新載入；若仍失敗，請核對登入及存取權限。"}
        </p>
      ) : null}

      {previous ? (
        <section
          aria-label="上次成功讀取（已過期）"
          className="rounded-lg border bg-muted/50 p-4 text-sm"
        >
          <h2 className="font-semibold">上次成功讀取（已過期）</h2>
          <p>以下是上次讀取的舊值，不能代表現時排程或供應商狀態。請重新載入核對。</p>
          <p>已記錄：{previous.schema.appliedCount ?? "未知"}個遷移</p>
          <p>
            上次排程觀察：
            {previous.maintenance?.lastRunAt
              ? formatHongKongTimestamp(previous.maintenance.lastRunAt)
              : "未知"}
          </p>
          <p>
            當時記錄的最後成功：
            {previous.maintenance?.lastSuccessAt
              ? formatHongKongTimestamp(previous.maintenance.lastSuccessAt)
              : "未知"}
          </p>
          {previous.queues ? (
            <>
              {(
                [
                  ["文件掃描", previous.queues.documentScans],
                  ["文件分析", previous.queues.documentAnalysis],
                  ["通知", previous.queues.notifications],
                ] as const
              ).map(([label, depth]) => (
                <p key={label}>
                  {label}：待處理{depth.pending}；到期{depth.dueNow}；處理中{depth.processing}
                  ；重試中{depth.retrying}；失敗{depth.failed}
                </p>
              ))}
              <p>交件待傳送：{previous.queues.handoffsAwaitingTransmission}</p>
            </>
          ) : (
            <p>當時隊列數量未知。</p>
          )}
        </section>
      ) : null}

      {view ? (
        <>
          <TrustCentrePanel
            trust={view.trust}
            reminderSafety={view.reminderSafety}
            canPauseAll={actor?.role === "Admin" && actor.active === true}
            onChanged={() => void healthQuery.refetch()}
          />
          {actor?.role === "Admin" && actor.active ? <TenantPanel key={actor.userId} /> : null}
          <section className="rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-base font-semibold">資料庫結構</h2>
              <span
                className={`rounded-full px-3 py-1 text-xs font-medium ${SCHEMA_TONE[view.schema.state]}`}
              >
                {SCHEMA_LABEL[view.schema.state]}
              </span>
            </div>
            <p className="mt-2 text-sm text-muted-foreground">{view.schema.summary}</p>
            <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
              <div>
                <dt className="text-muted-foreground">此版本需要</dt>
                <dd className="tabular-nums">{view.schema.expectedCount} 個遷移</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">資料庫已套用</dt>
                {/* 「沒有記錄表」與「0 個」是兩件事，所以這裡用文字而不是數字。 */}
                <dd className="tabular-nums">
                  {view.schema.appliedCount === null
                    ? view.schema.state === "no-ledger"
                      ? "沒有記錄表"
                      : "無法讀取"
                    : `${view.schema.appliedCount} 個`}
                </dd>
              </div>
              <div>
                <dt className="text-muted-foreground">最早未套用</dt>
                {/* 「—」的意思是「沒有欠缺」，和「無從得知」不是同一件事，
                    所以這個判斷放在 schema-health.ts 並有測試看住。 */}
                <dd className="tabular-nums">{earliestMissingLabel(view.schema)}</dd>
              </div>
            </dl>
          </section>

          {view.releaseCompatibility ? (
            <section className="rounded-lg border bg-card p-4">
              <h2 className="text-base font-semibold">已批准版本的結構相容性</h2>
              <p
                className={`mt-2 text-sm ${view.releaseCompatibility.applicationSchemaCompatible ? "text-status-green-text" : "text-status-yellow-text"}`}
              >
                {view.releaseCompatibility.applicationSchemaCompatible
                  ? "此版本與環境的結構相容性已核對。歷史遷移仍有分歧，不能執行普通遷移；登入、供應商及業務驗收須另行確認。"
                  : "尚未核實此版本、環境、批准記錄及完整結構契約。請按發佈程序核對；不能因已有記錄便視為可用。"}
              </p>
            </section>
          ) : null}

          {view.maintenance === null ? (
            <p className="rounded-md bg-status-red-soft px-3 py-2 text-sm text-status-red-text">
              排程狀態暫時無法判斷。其他成功讀取的隊列或執行紀錄仍會顯示；
              缺少的資料保持未知，請按診斷參考跟進。
            </p>
          ) : null}

          {view.maintenance ? (
            <section className="rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-center gap-3">
                <h2 className="text-base font-semibold">五分鐘排程</h2>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-medium ${STATE_TONE[view.maintenance.state]}`}
                >
                  {STATE_LABEL[view.maintenance.state]}
                </span>
              </div>
              <p className="mt-2 text-sm text-muted-foreground">{view.maintenance.summary}</p>
              <p className="mt-2 text-sm">
                執行範圍：
                {view.executionScope === "safe-maintenance-only"
                  ? "八項維護；文件掃描每批一件，未配置掃描器時只報告隊列"
                  : "歷史範圍待核對"}
                。真正排程仍須平台證據；人手執行不計。
              </p>
              <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-3">
                <div>
                  <dt className="text-muted-foreground">最後一次執行</dt>
                  <dd className="tabular-nums">
                    {view.maintenance.lastRunAt
                      ? formatHongKongTimestamp(view.maintenance.lastRunAt)
                      : "從未"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">最後一次成功</dt>
                  {/* "從未成功" and "從未執行" are different facts and are shown as
                    different words. */}
                  <dd className="tabular-nums">
                    {!view.lastSuccessLookupKnown
                      ? "無法判斷"
                      : view.maintenance.lastSuccessAt
                        ? formatHongKongTimestamp(view.maintenance.lastSuccessAt)
                        : view.maintenance.lastRunAt
                          ? "從未成功"
                          : "從未"}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">容許延遲</dt>
                  <dd className="tabular-nums">
                    {Math.round(view.maintenance.toleranceSeconds / 60)} 分鐘
                  </dd>
                </div>
              </dl>
            </section>
          ) : null}

          <NotificationDispatchCard
            canDispatch={actor?.role === "Admin" && actor.active === true}
          />

          <ReminderPreviewPanel />

          {view.queues === null ? (
            <p role="status" className="text-sm text-status-yellow-text">
              工作隊列無法讀取，數量未知；不能當作0。
            </p>
          ) : null}
          {view.maintenance === null ? (
            <p role="status" className="text-sm text-status-yellow-text">
              排程證據無法讀取，健康狀態未知。
            </p>
          ) : null}
          {view.schedulerLeases ? (
            <p className="text-sm">
              已開始而結果待核對：{view.schedulerLeases.startedUnknown}；未開始而已過期的排程鎖：
              {view.schedulerLeases.claimedExpired}。未知結果不自動重跑。
            </p>
          ) : (
            <p className="text-sm text-status-yellow-text">排程鎖診斷結果未知。</p>
          )}
          {view.diagnostics && view.diagnostics.failedReads.length > 0 ? (
            <p role="status" className="text-sm">
              診斷參考：{view.diagnostics.correlationId}；無法讀取：
              {view.diagnostics.failedReads.join("、")}
            </p>
          ) : null}
          {view.queues ? (
            <section className="rounded-lg border bg-card">
              <div className="border-b p-4">
                <h2 className="text-base font-semibold">工作隊列</h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  等待排程處理的工作。「重試中」仍會自動再試，「已放棄」才需要人手處理——
                  兩者分開列出，因為把它們合併會令一個正在重試的隊列看起來像沒有工作。
                  「最舊一件」比數量更能分辨隊列是繁忙還是卡住。
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <thead className="text-muted-foreground">
                    <tr>
                      <th className="px-4 py-2 font-medium">隊列</th>
                      <th className="px-4 py-2 font-medium">待處理</th>
                      <th className="px-4 py-2 font-medium">已到期</th>
                      <th className="px-4 py-2 font-medium">處理中</th>
                      <th className="px-4 py-2 font-medium">重試中</th>
                      <th className="px-4 py-2 font-medium">已放棄</th>
                      <th className="px-4 py-2 font-medium">最舊一件</th>
                    </tr>
                  </thead>
                  <tbody>
                    <QueueRow label="文件掃描" depth={view.queues.documentScans} />
                    <QueueRow label="文件分析" depth={view.queues.documentAnalysis} />
                    <QueueRow label="訊息派送" depth={view.queues.notifications} />
                  </tbody>
                </table>
              </div>
              <p className="border-t px-4 py-3 text-sm text-muted-foreground">
                已批准但未能交出的套件：
                <span className="tabular-nums"> {view.queues.handoffsAwaitingTransmission}</span>
                。匯出或批准不代表已交件；請核對上載與提交證明。
              </p>
            </section>
          ) : null}

          <section className="rounded-lg border bg-card">
            <div className="border-b p-4">
              <h2 className="text-base font-semibold">能力、配置與實際健康</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                程式實作、綁定配置及運行驗證分開顯示。健康恢復不會取消正式操作的批准要求。
              </p>
              <a
                className="mt-2 inline-block text-sm underline"
                href="https://github.com/YNWAforever/kossilon-hub/blob/main/docs/audit-remediation/capability-runbook.md"
                target="_blank"
                rel="noreferrer"
              >
                查看診斷及跟進步驟
              </a>
            </div>
            <ul className="divide-y">
              {view.capabilities.map((integration) => (
                <li className="space-y-1 p-4" key={integration.id}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{integration.capability}</span>
                    {integration.approvalRequired ? (
                      <span className="rounded-full bg-status-red-soft px-2 py-0.5 text-xs text-status-red-text">
                        正式操作需批准
                      </span>
                    ) : null}
                  </div>
                  <p className="text-sm">
                    程式：{integration.implemented ? "已實作" : "待實作"} · 綁定：
                    {integration.configured === null
                      ? "未知"
                      : integration.configured
                        ? "已配置"
                        : "未配置"}{" "}
                    · 健康：
                    {
                      {
                        healthy: "已驗證",
                        degraded: "降級／過期",
                        failed: "失敗",
                        unknown: "未知",
                      }[integration.health]
                    }
                  </p>
                  <p className="text-sm">
                    最後驗證：
                    {integration.lastVerifiedAt
                      ? formatHongKongTimestamp(integration.lastVerifiedAt)
                      : "尚無證據"}{" "}
                    · 跟進：{integration.owner}
                  </p>
                  <p className="text-sm text-muted-foreground">{integration.summary}</p>
                  <p className="text-sm">下一步：{integration.nextAction}</p>
                </li>
              ))}
            </ul>
          </section>

          {view.recentRuns ? (
            <section className="rounded-lg border bg-card">
              <div className="border-b p-4">
                <h2 className="text-base font-semibold">最近的排程執行</h2>
              </div>
              {view.recentRuns.length === 0 ? (
                <p className="p-4 text-sm text-muted-foreground">
                  沒有任何執行紀錄。這是空白，不是「一切正常」。
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="text-muted-foreground">
                      <tr>
                        <th className="px-4 py-2 font-medium">排定時間</th>
                        <th className="px-4 py-2 font-medium">結果</th>
                        <th className="px-4 py-2 font-medium">耗時</th>
                        <th className="px-4 py-2 font-medium">觸發</th>
                        <th className="px-4 py-2 font-medium">已派送</th>
                        <th className="px-4 py-2 font-medium">已攔截</th>
                        <th className="px-4 py-2 font-medium">工作：已領取／已完成／失敗／未知</th>
                        <th className="px-4 py-2 font-medium">參考</th>
                        <th className="px-4 py-2 font-medium">失敗環節</th>
                      </tr>
                    </thead>
                    <tbody>
                      {view.recentRuns.map((entry) => (
                        <tr className="border-t" key={entry.id}>
                          <td className="px-4 py-2 tabular-nums">
                            {formatHongKongTimestamp(entry.scheduledFor)}
                          </td>
                          <td className="px-4 py-2">
                            {OUTCOME_LABEL[entry.outcome] ?? entry.outcome}
                          </td>
                          <td className="px-4 py-2 tabular-nums">{entry.durationMs} ms</td>
                          <td className="px-4 py-2">
                            {entry.triggerSource === "scheduled"
                              ? entry.platformTriggerVerified === false
                                ? "排程候選（未核實）"
                                : "排程"
                              : "人手"}
                          </td>
                          <td className="px-4 py-2 tabular-nums">
                            {dispatchCountLabel(entry.dispatch?.sent ?? null)}
                          </td>
                          <td className="px-4 py-2 tabular-nums">
                            {dispatchCountLabel(entry.dispatch?.suppressedFixtureOrigin ?? null)}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {entry.jobCounts
                              ? `${entry.jobCounts.claimed} / ${entry.jobCounts.completed} / ${entry.jobCounts.failed} / ${entry.jobCounts.unknown}`
                              : "無法判斷"}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {entry.correlationId ?? "尚無記錄"}
                          </td>
                          <td className="px-4 py-2 text-muted-foreground">
                            {entry.failedPasses.length > 0 ? entry.failedPasses.join("、") : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          ) : null}
        </>
      ) : null}
    </main>
  );
}
