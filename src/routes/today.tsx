import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate, type SearchSchemaInput } from "@tanstack/react-router";

import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { DemoTodayScreen } from "@/features/demo/demo-screens";
import {
  getAnnualReturnWorkPage,
  getAnnualReturnWorkMetrics,
} from "@/features/annual-return/server-fns";
import { TodayChaseList } from "@/features/annual-return/components/today-chase-list";
import { getOtherBusinessWorkPage } from "@/features/annual-return/work-views-other-server";
import { dailyReturnPath, dailyViewSearch } from "@/features/annual-return/daily-view-state";
import type { WorkViewKey, WorkViewRow } from "@/features/annual-return/work-views";
import type { OtherWorkRow } from "@/features/annual-return/work-views-other";
import {
  ACTION_GROUP_DEFINITIONS,
  type ActionGroupKey,
  type ActionGroupModel,
  type ActionItem,
  type ActionUrgency,
} from "@/features/workspace/action-model";
import { ActionGrid, ActionHome } from "@/features/workspace/action-home";
import { useWorkDay } from "@/lib/use-work-day";
import { pageTitle } from "@/lib/page-title";

const ANNUAL_PAGE_SIZE = 20;
const OTHER_PAGE_SIZE = 25;

type TodayGroupConfig = {
  primaryView: WorkViewKey;
  secondaryView?: WorkViewKey;
  otherView?: WorkViewKey;
};

const GROUP_CONFIG: Record<ActionGroupKey, TodayGroupConfig> = {
  "needs-you": {
    primaryView: "awaitingMyReview",
    secondaryView: "newlyReceived",
    otherView: "awaitingMyReview",
  },
  "waiting-client": {
    primaryView: "chaseToday",
    otherView: "chaseToday",
  },
  "ready-submit": {
    primaryView: "readyToFile",
  },
  manager: {
    primaryView: "returnsAndExceptions",
    otherView: "returnsAndExceptions",
  },
};

export const Route = createFileRoute("/today")({
  head: () => ({ meta: [{ title: pageTitle("今日工作") }] }),
  validateSearch: (
    input: SearchSchemaInput & {
      view?: unknown;
      q?: unknown;
      sort?: unknown;
      cursor?: unknown;
      receivedCursor?: unknown;
      otherCursor?: unknown;
    },
  ) => dailyViewSearch(input),
  component: TodayRoute,
});

function groupForView(view: WorkViewKey): ActionGroupKey {
  if (view === "chaseToday") return "waiting-client";
  if (view === "readyToFile") return "ready-submit";
  if (view === "returnsAndExceptions") return "manager";
  return "needs-you";
}

function urgencyForDays(daysRemaining: number | null): ActionUrgency {
  if (daysRemaining === null) return "normal";
  if (daysRemaining < 0) return "overdue";
  if (daysRemaining === 0) return "today";
  if (daysRemaining <= 7) return "soon";
  return "normal";
}

function statusTimeLabel(value: string | null): string {
  if (!value || !Number.isFinite(Date.parse(value))) return "狀態時間未能判定";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Hong_Kong",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(value));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value;
  return `${part("year")}/${part("month")}/${part("day")} ${part("hour")}:${part("minute")} HKT`;
}

function annualActionItem(row: WorkViewRow, group: ActionGroupKey, returnTo: string): ActionItem {
  const nextStep =
    group === "needs-you"
      ? "開啟案件並覆核已收到的文件"
      : group === "waiting-client"
        ? "向客戶跟進尚未提交的文件"
        : group === "ready-submit"
          ? "核對套件並準備人手批准"
          : "核對回件及異常";
  const primaryLabel =
    group === "needs-you"
      ? "開始覆核"
      : group === "waiting-client"
        ? "跟進文件"
        : group === "ready-submit"
          ? "準備交件"
          : "處理回件";
  const workLabel =
    group === "needs-you"
      ? `${row.returnYear} 周年申報 · 內部覆核`
      : group === "waiting-client"
        ? `${row.returnYear} 周年申報 · 等待文件`
        : group === "ready-submit"
          ? `${row.returnYear} 周年申報 · 可準備交件`
          : `${row.returnYear} 周年申報 · 回件異常`;
  const dueLabel =
    row.daysRemaining < 0
      ? `已逾期 ${-row.daysRemaining} 日`
      : row.daysRemaining === 0
        ? "今日到期"
        : `尚餘 ${row.daysRemaining} 日`;
  return {
    id: `annual:${row.caseId}`,
    companyId: row.companyId,
    companyName: row.companyName,
    workLabel,
    nextStep,
    reason: row.blocker,
    dueLabel,
    urgency: urgencyForDays(row.daysRemaining),
    primaryLabel,
    primaryTarget: { kind: "annual-return", id: row.caseId, returnTo },
    ...(row.companyId
      ? {
          secondaryLabel: "公司檔案",
          secondaryTarget: { kind: "company" as const, id: row.companyId, returnTo },
        }
      : {}),
    details: [
      { label: "負責同事", value: row.ownerName },
      { label: "申報到期日", value: row.filingDueDate },
      { label: "申報年度", value: String(row.returnYear) },
    ],
  };
}

function otherActionItem(row: OtherWorkRow, returnTo: string): ActionItem {
  const isIncorporation = row.business === "incorporation";
  const dueLabel =
    row.daysRemaining === null
      ? "期限未能判定"
      : row.daysRemaining < 0
        ? `已逾期 ${-row.daysRemaining} 日`
        : row.daysRemaining === 0
          ? "今日到期"
          : `尚餘 ${row.daysRemaining} 日`;
  return {
    id: `${row.business}:${row.caseId}`,
    companyId: row.companyId,
    companyName: row.companyName,
    workLabel: isIncorporation ? "公司註冊" : "公司變更",
    nextStep: row.nextStep,
    reason: row.blocker,
    dueLabel,
    urgency: urgencyForDays(row.daysRemaining),
    primaryLabel: isIncorporation ? "開啟公司註冊" : "處理公司變更",
    primaryTarget: isIncorporation
      ? { kind: "incorporation", id: row.caseId, returnTo }
      : { kind: "corporate-change", id: row.caseId, returnTo },
    ...(row.companyId
      ? {
          secondaryLabel: "公司檔案",
          secondaryTarget: { kind: "company" as const, id: row.companyId, returnTo },
        }
      : {}),
    details: [
      { label: "負責同事", value: row.ownerName ?? "未指定" },
      { label: "覆核人", value: row.reviewerName ?? "覆核人未指定" },
      { label: "案件狀態", value: row.status },
      { label: "到期日", value: row.dueDate ?? "期限未能判定" },
      { label: "狀態更新", value: statusTimeLabel(row.statusAt) },
    ],
  };
}

function metricValue(metrics: Partial<Record<WorkViewKey, number>> | undefined, key: WorkViewKey) {
  const value = metrics?.[key];
  return typeof value === "number" ? String(value) : "—";
}

function TodayRoute() {
  const { dataMode, actor } = Route.useRouteContext();
  const day = useWorkDay();
  const search = Route.useSearch();
  const navigate = useNavigate({ from: "/today" });
  const activeGroup = groupForView(search.view);
  const config = GROUP_CONFIG[activeGroup];
  const returnTo = dailyReturnPath(search);
  const secondaryView = config.secondaryView;
  const otherView = config.otherView;

  const primaryQuery = useQuery({
    queryKey: [
      "today-next-actions",
      actor?.authUserId,
      actor?.userId,
      actor?.role,
      actor?.teamId,
      actor?.active,
      activeGroup,
      config.primaryView,
      search.q,
      search.sort,
      search.cursor,
      day,
    ],
    queryFn: ({ signal }) =>
      getAnnualReturnWorkPage({
        data: {
          view: config.primaryView,
          q: search.q,
          sort: search.sort,
          cursor: search.cursor,
          limit: ANNUAL_PAGE_SIZE,
        },
        signal,
      }),
    enabled: dataMode === "production",
    retry: false,
  });

  const secondaryQuery = useQuery({
    queryKey: [
      "today-next-actions",
      "secondary",
      actor?.authUserId,
      actor?.userId,
      actor?.role,
      actor?.teamId,
      actor?.active,
      activeGroup,
      secondaryView,
      search.q,
      search.sort,
      search.receivedCursor,
      day,
    ],
    queryFn: ({ signal }) =>
      secondaryView
        ? getAnnualReturnWorkPage({
            data: {
              view: secondaryView,
              q: search.q,
              sort: search.sort,
              cursor: search.receivedCursor,
              limit: ANNUAL_PAGE_SIZE,
            },
            signal,
          })
        : Promise.resolve({ rows: [] as WorkViewRow[], nextCursor: null as string | null }),
    enabled: dataMode === "production" && Boolean(secondaryView),
    retry: false,
  });

  const otherQuery = useQuery({
    queryKey: [
      "today-other-business",
      actor?.authUserId,
      actor?.userId,
      actor?.role,
      actor?.teamId,
      actor?.active,
      activeGroup,
      otherView,
      search.q,
      search.sort,
      search.otherCursor,
      day,
    ],
    queryFn: () =>
      otherView
        ? getOtherBusinessWorkPage({
            data: {
              view: otherView,
              q: search.q,
              sort: search.sort,
              cursor: search.otherCursor,
              limit: OTHER_PAGE_SIZE,
            },
          })
        : Promise.resolve({ rows: [] as OtherWorkRow[], nextCursor: null as string | null }),
    enabled: dataMode === "production" && Boolean(actor?.active) && Boolean(otherView),
    retry: false,
  });

  const metricsQuery = useQuery({
    queryKey: [
      "annual-return",
      "work-metrics",
      actor?.authUserId,
      actor?.userId,
      actor?.role,
      actor?.teamId,
      actor?.active,
      search.q,
      day,
    ],
    queryFn: () => getAnnualReturnWorkMetrics({ data: { q: search.q } }),
    enabled: dataMode === "production",
    retry: false,
  });

  if (dataMode !== "production") return <DemoTodayScreen />;

  const secondaryEnabled = Boolean(secondaryView);
  const otherEnabled = Boolean(otherView && actor?.active);
  const loading =
    primaryQuery.isFetching ||
    (secondaryEnabled && secondaryQuery.isFetching) ||
    (otherEnabled && otherQuery.isFetching);
  const error =
    primaryQuery.isError ||
    (secondaryEnabled && secondaryQuery.isError) ||
    (otherEnabled && otherQuery.isError);

  const primaryRows = loading || error ? [] : (primaryQuery.data?.rows ?? []);
  const secondaryRows =
    loading || error || !secondaryEnabled ? [] : (secondaryQuery.data?.rows ?? []);
  const allAnnualRows = [...primaryRows, ...secondaryRows].filter(
    (row, index, rows) => rows.findIndex((candidate) => candidate.caseId === row.caseId) === index,
  );
  const otherRows = loading || error || !otherEnabled ? [] : (otherQuery.data?.rows ?? []);
  const annualItems = allAnnualRows.map((row) => annualActionItem(row, activeGroup, returnTo));
  const otherItems = otherRows.map((row) => otherActionItem(row, returnTo));

  const activeModel: ActionGroupModel = {
    ...ACTION_GROUP_DEFINITIONS.find((definition) => definition.key === activeGroup)!,
    items: [...annualItems, ...otherItems],
    loading,
    onRetry: () => {
      void primaryQuery.refetch({ cancelRefetch: false });
      if (secondaryEnabled) void secondaryQuery.refetch({ cancelRefetch: false });
      if (otherEnabled) void otherQuery.refetch({ cancelRefetch: false });
    },
  };
  const groups = ACTION_GROUP_DEFINITIONS.map((definition) =>
    definition.key === activeGroup ? activeModel : { ...definition, items: [] },
  );

  const selectGroup = (next: ActionGroupKey) => {
    if (next === activeGroup) return;
    void navigate({
      search: {
        ...search,
        view: GROUP_CONFIG[next].primaryView,
        cursor: undefined,
        receivedCursor: undefined,
        otherCursor: undefined,
      },
      replace: true,
    });
  };

  const updateSearch = (patch: Record<string, unknown>) =>
    void navigate({
      search: {
        ...search,
        ...patch,
        cursor: undefined,
        receivedCursor: undefined,
        otherCursor: undefined,
      },
      replace: true,
    });

  const metricText = metricsQuery.isError
    ? null
    : !metricsQuery.isSuccess || metricsQuery.isFetching || !metricsQuery.data
      ? "正在核對周年申報總數…"
      : activeGroup === "needs-you"
        ? `周年申報總數：等我覆核 ${metricValue(metricsQuery.data, "awaitingMyReview")}；新收到文件 ${metricValue(metricsQuery.data, "newlyReceived")}（個案可同時屬於兩類）。`
        : activeGroup === "waiting-client"
          ? `周年申報總數：今日要追 ${metricValue(metricsQuery.data, "chaseToday")}。公司註冊及公司變更另列於下方。`
          : activeGroup === "ready-submit"
            ? `周年申報總數：可準備交件 ${metricValue(metricsQuery.data, "readyToFile")}。`
            : `周年申報總數：回件與異常 ${metricValue(metricsQuery.data, "returnsAndExceptions")}。公司註冊及公司變更另列於下方。`;

  const primaryNextCursor = !loading && !error ? (primaryQuery.data?.nextCursor ?? null) : null;
  const secondaryNextCursor =
    !loading && !error && secondaryEnabled ? (secondaryQuery.data?.nextCursor ?? null) : null;
  const otherNextCursor =
    !loading && !error && otherEnabled ? (otherQuery.data?.nextCursor ?? null) : null;
  const nextDisabled = loading || error;

  const emptyMessage = search.q
    ? "此搜尋沒有符合的工作。可清除搜尋或選擇另一分類。"
    : activeModel.emptyMessage;

  return (
    <ActionHome
      eyebrow="主頁"
      title="今日工作"
      subtitle="先處理需要你的事，其餘工作已按下一步整理。"
      groups={groups}
      activeGroup={activeGroup}
      onGroupChange={selectGroup}
      advancedTools={
        <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_180px_auto] md:items-end">
          <label className="grid gap-1 text-sm">
            搜尋今日工作
            <Input
              className="min-h-11"
              value={search.q}
              onChange={(event) => updateSearch({ q: event.target.value })}
            />
          </label>
          <label className="grid gap-1 text-sm">
            排列
            <Select
              className="min-h-11"
              value={search.sort}
              onChange={(event) => updateSearch({ sort: event.target.value })}
            >
              <option value="deadline">到期日先後</option>
              <option value="company">公司名稱</option>
            </Select>
          </label>
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/annual-returns">查看全部周年申報</Link>
          </Button>
        </div>
      }
      renderGroupContent={(group) => (
        <div className="space-y-4">
          {error ? (
            <div role="alert" className="rounded-lg border bg-card p-4 text-sm">
              <p>暫時未能載入這個分類的工作。現有清單不可視為完整。</p>
              {group.onRetry ? (
                <Button className="mt-3 min-h-11" onClick={group.onRetry}>
                  重新載入
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {metricsQuery.isError ? (
                <p
                  role="alert"
                  className="flex flex-wrap items-center gap-3 rounded-lg border bg-card px-4 py-3 text-sm text-status-yellow-text"
                >
                  <span>工作總數未能載入；已顯示列表不是全範圍總數。</span>
                  <Button
                    variant="ghost"
                    className="min-h-11"
                    disabled={metricsQuery.isFetching}
                    onClick={() => void metricsQuery.refetch({ cancelRefetch: false })}
                  >
                    重試總數
                  </Button>
                </p>
              ) : (
                <p className="rounded-lg border bg-card px-4 py-3 text-sm text-muted-foreground">
                  {metricText}
                </p>
              )}

              {activeGroup === "ready-submit" ? (
                <p className="text-xs text-muted-foreground">
                  公司註冊及公司變更的交件資格須在個案內核對；狀態標籤及文件數量不能代替人手批准。
                </p>
              ) : null}

              {activeGroup === "waiting-client" ? (
                <>
                  {primaryRows.length > 0 ? (
                    <TodayChaseList
                      actor={actor}
                      search={search}
                      rows={primaryRows}
                      pageKey={`${day}/${search.view}/${search.cursor ?? "first"}`}
                    />
                  ) : null}
                  {otherItems.length > 0 ? <ActionGrid items={otherItems} /> : null}
                  {primaryRows.length === 0 && otherItems.length === 0 ? (
                    <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                      {emptyMessage}
                    </p>
                  ) : null}
                </>
              ) : group.items.length === 0 ? (
                <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                  {emptyMessage}
                </p>
              ) : (
                <ActionGrid items={group.items} />
              )}
            </>
          )}

          {(search.cursor ||
            primaryNextCursor ||
            (secondaryEnabled && (search.receivedCursor || secondaryNextCursor)) ||
            (otherEnabled && (search.otherCursor || otherNextCursor))) && (
            <div className="flex flex-wrap gap-3 pt-1">
              {search.cursor ? (
                <Button
                  className="min-h-11"
                  onClick={() =>
                    void navigate({ search: { ...search, cursor: undefined }, replace: true })
                  }
                >
                  回第一頁工作
                </Button>
              ) : null}
              {primaryNextCursor ? (
                <Button
                  className="min-h-11"
                  disabled={nextDisabled}
                  onClick={() =>
                    void navigate({
                      search: { ...search, cursor: primaryNextCursor },
                      replace: true,
                    })
                  }
                >
                  下一頁工作
                </Button>
              ) : null}
              {secondaryEnabled && search.receivedCursor ? (
                <Button
                  className="min-h-11"
                  onClick={() =>
                    void navigate({
                      search: { ...search, receivedCursor: undefined },
                      replace: true,
                    })
                  }
                >
                  回新收到文件第一頁
                </Button>
              ) : null}
              {secondaryEnabled && secondaryNextCursor ? (
                <Button
                  className="min-h-11"
                  disabled={nextDisabled}
                  onClick={() =>
                    void navigate({
                      search: { ...search, receivedCursor: secondaryNextCursor },
                      replace: true,
                    })
                  }
                >
                  下一頁新收到文件
                </Button>
              ) : null}
              {otherEnabled && search.otherCursor ? (
                <Button
                  className="min-h-11"
                  onClick={() =>
                    void navigate({
                      search: { ...search, otherCursor: undefined },
                      replace: true,
                    })
                  }
                >
                  回其他業務第一頁
                </Button>
              ) : null}
              {otherEnabled && otherNextCursor ? (
                <Button
                  className="min-h-11"
                  disabled={nextDisabled}
                  onClick={() =>
                    void navigate({
                      search: { ...search, otherCursor: otherNextCursor },
                      replace: true,
                    })
                  }
                >
                  下一頁其他業務
                </Button>
              ) : null}
            </div>
          )}
        </div>
      )}
    />
  );
}
