import { toast } from "sonner";
import { pageTitle } from "@/lib/page-title";
import { describeWorkItemTitle } from "@/features/work-items/title";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, type SearchSchemaInput } from "@tanstack/react-router";
import { Check, Search, UserRoundPlus } from "lucide-react";
import { DemoWorkQueueScreen } from "@/features/demo/demo-screens";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import { BulkSelectionToolbar } from "@/components/bulk-selection-toolbar";
import type { BulkFilters } from "@/features/bulk-operations/types";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useAuth } from "@/features/auth/auth-context-neon";
import type { AssignmentRecommendation } from "@/features/work-items/types";
import {
  assignmentLabels,
  activeAssignmentOptions,
  type AssignmentOption,
} from "@/features/work-items/assignment-labels";
import {
  KNOWN_WORK_TYPES,
  WORK_ITEM_STATUS_LABELS,
  workTypeLabel,
} from "@/features/work-items/labels";
import { listAssignableStaff } from "@/features/annual-return/server-fns";
import type { PersistedWorkItem } from "@/features/work-items/repository";
import {
  acknowledgeWorkItemEscalation,
  assignWorkItem,
  listWorkQueuePage,
  recommendWorkItemAssignees,
} from "@/features/work-items/server-fns";
import { cn } from "@/lib/utils";
import { useRetainedPage } from "@/lib/use-retained-page";
import { queueViewSearch, queueReturnPath } from "@/features/work-items/queue-view-state";
import {
  GuidedWorkQueueCard,
  QueueFilterPanel,
  QueueTriageOverview,
  QueueWorkloadSummary,
  type QueueFilterKey,
} from "@/features/work-items/guided-work-queue";
import { queueActiveFilterLabels } from "@/features/work-items/queue-filter-labels";
import {
  groupQueueTriage,
  receiptExceptionSummary,
  summarizeQueueWorkload,
  type TriageGroupKey,
} from "@/features/work-items/triage";
import { InternalLink } from "@/components/internal-link";
import { toHongKongBusinessDate } from "@/lib/hong-kong-time";

type CaseDetailLink =
  | { to: "/annual-returns/$id"; params: { id: string } }
  | { to: "/corporate-changes/$id"; params: { id: string } };

export function caseDetailLinkFor(item: PersistedWorkItem): CaseDetailLink | null {
  switch (item.caseType) {
    case "annual_return":
      return item.annualReturnCaseId
        ? { to: "/annual-returns/$id", params: { id: item.annualReturnCaseId } }
        : null;
    case "corporate_change_request":
      return item.corporateChangeRequestId
        ? { to: "/corporate-changes/$id", params: { id: item.corporateChangeRequestId } }
        : null;
    default: {
      const exhaustive: never = item.caseType;
      throw new Error(`Unhandled work item case type: ${exhaustive}`);
    }
  }
}

export const Route = createFileRoute("/work-queue")({
  head: () => ({ meta: [{ title: pageTitle("工作") }] }),
  validateSearch: (input: SearchSchemaInput & Record<string, unknown>) => queueViewSearch(input),
  component: WorkQueueRoute,
});

export function WorkQueueRoute() {
  const { actor, dataMode } = Route.useRouteContext();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  if (search.contextError)
    return (
      <main className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
        <PageHeader title="工作" />
        <p role="alert">篩選連結無效，請清除重複或無效條件後重試。</p>
        <Button onClick={() => void navigate({ search: queueViewSearch({}), replace: true })}>
          清除無效篩選
        </Button>
      </main>
    );
  if (dataMode !== "production")
    return (
      <DemoWorkQueueScreen
        search={queueViewSearch(search)}
        onSearchChange={(next) =>
          void navigate({ search: { ...next, cursor: undefined }, replace: true })
        }
      />
    );
  return <WorkQueueSession key={JSON.stringify([dataMode, actor])} />;
}

function WorkQueueSession() {
  const { session } = useAuth();
  const queryClient = useQueryClient();
  const search = Route.useSearch();
  const { actor, dataMode } = Route.useRouteContext();
  const actorScope = JSON.stringify(
    actor ? [actor.authUserId, actor.userId, actor.role, actor.teamId, actor.active] : null,
  );
  const navigate = Route.useNavigate();
  const {
    view,
    owner,
    workType,
    sla,
    priority,
    status,
    group = "all",
    q: query = "",
    sort = "deadline",
    cursor,
  } = search;
  const effectiveSla = view === "breached" ? ("breach" as const) : sla;
  const [assignmentItem, setAssignmentItem] = useState<PersistedWorkItem | null>(null);
  const assignmentsNeedingRead = useRef(new Set<string>());
  const [acknowledgementItem, setAcknowledgementItem] = useState<PersistedWorkItem | null>(null);
  const acknowledgementBusy = useRef(false);
  const acknowledgementEpoch = useRef(0);
  const acknowledgementNeedsRead = useRef(new Set<string>());
  const [uncertainAcknowledgements, setUncertainAcknowledgements] = useState(new Set<string>());
  const acknowledgementReads = useRef(new Set<string>());
  const acknowledgementReadGeneration = useRef(0);
  const activeQueue = useRef(true);
  useEffect(() => {
    activeQueue.current = true;
    return () => {
      activeQueue.current = false;
    };
  }, []);
  const acknowledge = useMutation({
    retry: false,
    mutationFn: (input: { workItemId: string; note: string }) =>
      acknowledgeWorkItemEscalation({ data: input }),
    onError: (_error, input) => {
      acknowledgementNeedsRead.current.add(input.workItemId);
      if (activeQueue.current)
        setUncertainAcknowledgements(new Set(acknowledgementNeedsRead.current));
    },
    onSuccess: (_result, input) => {
      if (!activeQueue.current) return;
      acknowledgementNeedsRead.current.delete(input.workItemId);
      setUncertainAcknowledgements(new Set(acknowledgementNeedsRead.current));
      toast.success("已確認知悉升級提示。");
      setAcknowledgementItem((current) => (current?.id === input.workItemId ? null : current));
      void queryClient.invalidateQueries({ queryKey: ["work-queue"] });
    },
    onSettled: () => {
      acknowledgementBusy.current = false;
    },
  });
  const canManage = session?.role === "Admin" || session?.role === "Manager";
  const filters = {
    view,
    ...(query.trim() ? { q: query.trim() } : {}),
    ...(owner === "unassigned" ? { unassigned: true } : owner !== "all" ? { ownerId: owner } : {}),
    ...(workType !== "all" ? { workType } : {}),
    ...(effectiveSla !== "all" ? { escalationState: effectiveSla } : {}),
    ...(priority !== "all" ? { priority } : {}),
    ...(status !== "all" ? { status } : {}),
    sort,
  };
  const readScope = JSON.stringify([actorScope, filters]);
  const queueKey = ["work-queue", readScope, cursor];
  const recoveryScope = JSON.stringify([readScope, cursor]);
  const currentRecoveryScope = useRef(recoveryScope);
  currentRecoveryScope.current = recoveryScope;
  const queueQuery = useQuery({
    queryKey: queueKey,
    queryFn: () => listWorkQueuePage({ data: { ...filters, cursor, limit: 50 } }),
    enabled: dataMode === "production",
    retry: false,
  });
  const queueReadBlocked = queueQuery.isError || queueQuery.isFetching;
  async function reconcileAcknowledgement(item: PersistedWorkItem) {
    if (acknowledgementBusy.current || acknowledgementReads.current.has(item.id))
      throw new Error("Read pending");
    acknowledgementReads.current.add(item.id);
    const epoch = acknowledgementEpoch.current;
    const readGeneration = ++acknowledgementReadGeneration.current;
    try {
      await queryClient.cancelQueries({ queryKey: queueKey, exact: true });
      const fresh = await listWorkQueuePage({ data: { ...filters, cursor, limit: 50 } });
      if (
        !fresh ||
        !Array.isArray(fresh.items) ||
        (fresh.nextCursor !== null &&
          (typeof fresh.nextCursor !== "string" || !fresh.nextCursor.trim()))
      )
        throw new Error("Queue unavailable");
      const matches = fresh.items.filter((row) => row?.id === item.id);
      const row = matches[0];
      if (
        matches.length !== 1 ||
        !row ||
        !Number.isInteger(row.version) ||
        row.version < item.version ||
        !["none", "warning", "breach", "acknowledged"].includes(row.escalationState) ||
        !["open", "in_progress", "blocked", "completed", "cancelled"].includes(row.status)
      )
        throw new Error("Work item unavailable");
      await queryClient.cancelQueries({ queryKey: queueKey, exact: true });
      if (
        !activeQueue.current ||
        currentRecoveryScope.current !== recoveryScope ||
        acknowledgementEpoch.current !== epoch ||
        acknowledgementReadGeneration.current !== readGeneration
      )
        throw new Error("Queue scope changed");
      await queryClient.invalidateQueries({ queryKey: ["work-queue"], refetchType: "none" });
      if (
        !activeQueue.current ||
        currentRecoveryScope.current !== recoveryScope ||
        acknowledgementEpoch.current !== epoch ||
        acknowledgementReadGeneration.current !== readGeneration
      )
        throw new Error("Queue scope changed");
      queryClient.setQueryData(queueKey, fresh);
      acknowledgementNeedsRead.current.delete(item.id);
      setUncertainAcknowledgements(new Set(acknowledgementNeedsRead.current));
    } finally {
      acknowledgementReads.current.delete(item.id);
    }
  }
  const response = useMemo(
    () =>
      queueQuery.data ? { page: queueQuery.data, search: queueViewSearch(search) } : undefined,
    [queueQuery.data, search],
  );
  const retained = useRetainedPage(readScope, response);
  const page = retained?.page;
  const items = useMemo(() => page?.items ?? [], [page]);
  const currentAcknowledgementRow = queueQuery.data?.items.find(
    (row) => row.id === acknowledgementItem?.id,
  );
  const acknowledgementReadBlocked =
    queueReadBlocked ||
    !currentAcknowledgementRow ||
    (currentAcknowledgementRow.escalationState !== "warning" &&
      currentAcknowledgementRow.escalationState !== "breach") ||
    currentAcknowledgementRow.status === "completed" ||
    currentAcknowledgementRow.status === "cancelled";
  const currentAssignmentRow = queueQuery.data?.items.find((row) => row.id === assignmentItem?.id);
  const assignmentQueueIssue = queueReadBlocked
    ? "未能重新讀取目前隊列，請重新讀取工作及建議人選。"
    : !currentAssignmentRow
      ? "此工作不在目前隊列，請核對範圍後重新讀取。"
      : currentAssignmentRow.status === "completed" || currentAssignmentRow.status === "cancelled"
        ? "此工作已關閉，不能分配。請重新讀取目前隊列。"
        : null;
  // Filter options come from the team's staff list, not from the 50 rows on
  // this page: filtering to one owner used to leave only that owner to pick.
  // The loaded rows still contribute, so an owner who has since left the staff
  // list (or a staff list that cannot load) never empties the filter.
  const staffQuery = useQuery({
    queryKey: ["work-queue-owner-options", actorScope],
    queryFn: () => listAssignableStaff({ data: { limit: 200 } }),
    enabled: dataMode === "production",
    retry: false,
    staleTime: 5 * 60_000,
  });
  const owners = useMemo(() => {
    const options = new Map<string, AssignmentOption>();
    for (const member of staffQuery.data ?? [])
      options.set(member.id, {
        userId: member.id,
        displayName: member.name,
        teamName: member.teamName,
        active: true,
        workload: 0,
      });
    for (const item of items)
      if (item.ownerId && !options.has(item.ownerId))
        options.set(item.ownerId, {
          userId: item.ownerId,
          displayName: item.ownerName ?? "",
          teamName: item.ownerTeamName ?? null,
          active: true,
          workload: 0,
        });
    return assignmentLabels([...options.values()]);
  }, [items, staffQuery.data]);
  const workTypes = useMemo(
    () =>
      Array.from(
        new Set([
          ...KNOWN_WORK_TYPES,
          ...items.map((item) => item.workType),
          ...(workType !== "all" ? [workType] : []),
        ]),
      ).sort(),
    [items, workType],
  );
  const ownerFilterOptions = useMemo(
    () => [...owners].map(([value, label]) => ({ value, label })),
    [owners],
  );
  const triageGroups = useMemo(() => groupQueueTriage(items), [items]);
  const shownGroups =
    group === "all"
      ? triageGroups.filter((candidate) => candidate.count > 0)
      : triageGroups.filter((candidate) => candidate.key === group && candidate.count > 0);
  const shownItems = shownGroups.flatMap((candidate) => candidate.items);
  const visibleItems = items;
  const bulkFilters: BulkFilters = {
    view,
    activeOnly: true,
    ...(query.trim() ? { q: query.trim() } : {}),
    ...(owner === "unassigned" ? { unassigned: true } : owner !== "all" ? { ownerId: owner } : {}),
    ...(workType !== "all" ? { workType } : {}),
    ...(effectiveSla !== "all" ? { escalationState: effectiveSla } : {}),
    ...(priority !== "all" ? { priority } : {}),
    ...(status !== "all" ? { workStatus: status } : {}),
  };
  const pageItems = group === "all" ? visibleItems : shownItems;
  const workload = summarizeQueueWorkload(pageItems);
  const returnTo = queueReturnPath(retained?.search ?? queueViewSearch(search));
  const activeFilters = queueActiveFilterLabels({
    owner,
    ownerLabel: owners.get(owner),
    workType,
    effectiveSla,
    breachedView: view === "breached",
    priority,
    status,
    q: query,
    group,
  });

  const setFilter = (key: "owner" | "workType" | "sla" | "priority" | "status", value: string) =>
    void navigate({ search: { ...search, [key]: value, cursor: undefined }, replace: true });
  const setTriageGroup = (next: "all" | TriageGroupKey) =>
    void navigate({ search: { ...search, group: next, cursor: undefined }, replace: true });
  const resetFilters = () =>
    void navigate({ search: queueViewSearch({ view, sort }), replace: true });

  const metrics = {
    dueToday: items.filter((item) => hongKongDateKey(item.slaDueAt) === hongKongDateKey(new Date()))
      .length,
    atRisk: items.filter((item) => item.escalationState === "warning").length,
    breached: items.filter((item) => item.escalationState === "breach").length,
    unassigned: items.filter((item) => !item.ownerId).length,
  };

  return (
    <>
      <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
        <PageHeader title="工作" subtitle="工作隊列：分配、工作量及 SLA 管控" />
        <div className="grid grid-cols-2 border-y border-border md:grid-cols-4">
          <Counter label="本頁今日到期" value={metrics.dueToday} />
          <Counter label="本頁有風險" value={metrics.atRisk} tone="warning" />
          <Counter label="本頁已逾時" value={metrics.breached} tone="danger" />
          <Counter label="本頁未分配" value={metrics.unassigned} />
        </div>

        <div className="grid gap-3 border-b border-border pb-4 lg:grid-cols-[auto_1fr_minmax(16rem,20rem)] lg:items-center">
          <label className="flex items-center gap-2 whitespace-nowrap text-sm">
            排序
            <Select
              aria-label="工作排序"
              value={sort}
              onChange={(event) =>
                void navigate({
                  search: {
                    ...search,
                    sort: event.target.value === "priority" ? "priority" : "deadline",
                    cursor: undefined,
                  },
                })
              }
            >
              <option value="deadline">SLA 到期</option>
              <option value="priority">優先次序</option>
            </Select>
          </label>
          <nav aria-label="工作隊列檢視" className="flex min-w-0 gap-1">
            {(
              [
                ["mine", "我的工作"],
                ["team", "團隊隊列"],
                ["breached", "已逾時"],
              ] as const
            ).map(([value, label]) => (
              <Link
                key={value}
                to="/work-queue"
                search={{ ...search, view: value, cursor: undefined }}
                className={cn(
                  "min-h-9 border-b-2 px-3 py-2 text-sm font-medium",
                  view === value
                    ? "border-primary text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </Link>
            ))}
          </nav>
          <label className="relative block w-full lg:w-80">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
            <span className="sr-only">搜尋工作隊列</span>
            <Input
              value={query}
              onChange={(event) =>
                void navigate({
                  search: { ...search, q: event.target.value, cursor: undefined },
                  replace: true,
                })
              }
              placeholder="搜尋案件或工作類型"
              className="w-full pl-9 lg:h-8 lg:text-xs"
            />
          </label>
        </div>

        <QueueTriageOverview
          groups={triageGroups}
          selected={group}
          scopeLabel="本頁"
          onSelect={setTriageGroup}
        />
        <QueueFilterPanel
          owner={owner}
          workType={workType}
          effectiveSla={effectiveSla}
          priority={priority}
          status={status}
          breachedView={view === "breached"}
          owners={ownerFilterOptions}
          workTypes={workTypes}
          activeFilters={activeFilters}
          onFilterChange={(key: QueueFilterKey, value) => setFilter(key, value)}
          onReset={resetFilters}
        />
        <QueueWorkloadSummary
          summary={workload}
          scopeLabel={group === "all" ? "本頁" : "目前分流"}
        />

        {queueQuery.isLoading ? <QueueMessage>工作隊列載入中…</QueueMessage> : null}
        {dataMode === "production" &&
        actor?.active &&
        (actor.role === "Admin" || actor.role === "Manager") ? (
          <BulkSelectionToolbar
            actorScope={actorScope}
            resource="work_item"
            selectionDisabled={queueReadBlocked}
            serverScopeMatchesPage={group === "all"}
            selectionScopeKey={group}
            filters={bulkFilters}
            page={pageItems.map((i) => ({
              id: i.id,
              label: `${i.companyName ?? "公司資料不詳"} · ${describeWorkItemTitle(i.title)}`,
            }))}
            total={null}
          />
        ) : null}
        {queueQuery.isError ? (
          <QueueMessage>
            無法載入這一頁；同一範圍已讀取內容仍保留。資料或篩選可能已變更，請重試或返回第一頁。
            <Button
              disabled={queueQuery.isFetching}
              onClick={() => void queueQuery.refetch({ cancelRefetch: false })}
            >
              重試
            </Button>
            <Button onClick={() => void navigate({ search: { ...search, cursor: undefined } })}>
              返回第一頁
            </Button>
          </QueueMessage>
        ) : null}
        {!queueQuery.isLoading && !queueQuery.isError && visibleItems.length === 0 ? (
          <QueueMessage>此檢視沒有符合的工作項目。</QueueMessage>
        ) : null}
        {!queueQuery.isLoading &&
        !queueQuery.isError &&
        visibleItems.length > 0 &&
        shownGroups.length === 0 ? (
          <QueueMessage>此分流在本頁沒有符合的工作項目。</QueueMessage>
        ) : null}

        {visibleItems.length > 0 && shownGroups.length > 0 ? (
          <section aria-label="工作項目" className="space-y-4">
            {shownGroups.map((triageGroup) => (
              <section
                key={triageGroup.key}
                aria-labelledby={`work-queue-group-${triageGroup.key}`}
                className="overflow-hidden rounded-xl border border-border bg-card shadow-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border bg-muted/25 px-4 py-3">
                  <div>
                    <h2
                      id={`work-queue-group-${triageGroup.key}`}
                      className="text-sm font-semibold"
                    >
                      {triageGroup.label}
                    </h2>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {triageGroup.description} · {triageGroup.count} 項
                    </p>
                  </div>
                  {group !== "all" ? (
                    <Button size="sm" variant="ghost" onClick={() => setTriageGroup("all")}>
                      顯示全部分流
                    </Button>
                  ) : null}
                </div>
                <div role="table" aria-label={`${triageGroup.label}工作項目`}>
                  {/* Each row shows its own visible labels; this header row gives
                      assistive technology the column names a table needs. */}
                  <div role="rowgroup" className="sr-only">
                    <div role="row">
                      <span role="columnheader">工作</span>
                      <span role="columnheader">負責同事</span>
                      <span role="columnheader">阻礙事項</span>
                      <span role="columnheader">到期與 SLA</span>
                      <span role="columnheader">操作</span>
                    </div>
                  </div>
                  <div role="rowgroup" className="divide-y divide-border">
                    {triageGroup.items.map((item) => {
                      const caseLink = caseDetailLinkFor(item);
                      const reference =
                        (item.caseType === "annual_return"
                          ? item.annualReturnCaseId
                          : item.corporateChangeRequestId
                        )?.slice(0, 8) ?? null;
                      return (
                        <GuidedWorkQueueCard
                          key={item.id}
                          item={item}
                          asRow
                          companyName={item.companyName ?? "公司已不在記錄中"}
                          nextStep={describeWorkItemTitle(item.title)}
                          caseLink={caseLink ? { to: caseLink.to, id: caseLink.params.id } : null}
                          returnTo={returnTo}
                          workTypeText={workTypeLabel(item.workType)}
                          reference={reference}
                          ownerLabel={item.ownerName ?? (item.ownerId ? "姓名待補" : "未分配")}
                          ownerTeamName={item.ownerId ? item.ownerTeamName : null}
                          statusLabel={WORK_ITEM_STATUS_LABELS[item.status]}
                          priority={item.priority}
                          slaState={item.escalationState}
                          slaDueText={formatDateTime(item.slaDueAt)}
                          secondaryDueLabel="法定申報日"
                          secondaryDueText={
                            item.businessContext
                              ? formatDate(item.businessContext.filingDueDate)
                              : null
                          }
                          blockerSummary="業務阻礙詳情"
                          blockerContent={<BusinessBlockers item={item} />}
                          actions={
                            <QueueActions
                              item={item}
                              canManage={canManage}
                              readBlocked={queueReadBlocked}
                              onAssign={setAssignmentItem}
                              onAcknowledge={setAcknowledgementItem}
                            />
                          }
                        />
                      );
                    })}
                  </div>
                </div>
              </section>
            ))}
          </section>
        ) : null}
        <nav aria-label="工作隊列分頁" className="flex flex-wrap items-center gap-3">
          <p className="w-full text-sm text-muted-foreground">
            本頁最多 50 項；排序及範圍變更後由第一頁重新讀取。
          </p>
          {cursor ? (
            <Button onClick={() => void navigate({ search: { ...search, cursor: undefined } })}>
              返回第一頁
            </Button>
          ) : null}
          {page?.nextCursor ? (
            <Button
              disabled={queueQuery.isFetching}
              onClick={() =>
                void navigate({ search: { ...search, cursor: page.nextCursor ?? undefined } })
              }
            >
              下一頁工作（每頁 50 項）
            </Button>
          ) : null}
        </nav>
      </main>
      {assignmentItem ? (
        <AssignmentDialog
          key={`${actorScope}:${assignmentItem.id}`}
          item={assignmentItem}
          actorScope={actorScope}
          queueIssue={assignmentQueueIssue}
          initialReadRequired={assignmentsNeedingRead.current.has(assignmentItem.id)}
          onReadRequired={() => {
            assignmentsNeedingRead.current.add(assignmentItem.id);
          }}
          onReviewed={() => {
            assignmentsNeedingRead.current.delete(assignmentItem.id);
          }}
          onReload={async () => {
            const result = await queueQuery.refetch();
            // A failed refetch can still contain cached rows. Never review those as fresh.
            if (result.isError || !result.data) throw new Error("Queue reread failed.");
            return result.data.items.find((item) => item.id === assignmentItem.id) ?? null;
          }}
          onClose={() => setAssignmentItem(null)}
          onAssigned={() => {
            assignmentsNeedingRead.current.delete(assignmentItem.id);
            setAssignmentItem(null);
            toast.success("已分配工作項目。");
            void queryClient.invalidateQueries({ queryKey: ["work-queue"] });
          }}
        />
      ) : null}
      {acknowledgementItem ? (
        <AcknowledgementDialog
          key={acknowledgementItem.id}
          item={acknowledgementItem}
          readBlocked={acknowledgementReadBlocked}
          pending={acknowledge.isPending}
          readRequired={uncertainAcknowledgements.has(acknowledgementItem.id)}
          onReconcile={() => reconcileAcknowledgement(acknowledgementItem)}
          onSubmit={(note) => {
            if (
              acknowledgementReadBlocked ||
              acknowledgementBusy.current ||
              acknowledgementNeedsRead.current.has(acknowledgementItem.id)
            )
              return;
            acknowledgementBusy.current = true;
            acknowledgementEpoch.current += 1;
            acknowledge.mutate({ workItemId: acknowledgementItem.id, note });
          }}
          onClose={() => setAcknowledgementItem(null)}
        />
      ) : null}
    </>
  );
}

function AssignmentDialog({
  item,
  actorScope,
  queueIssue,
  initialReadRequired,
  onReadRequired,
  onReviewed,
  onReload,
  onClose,
  onAssigned,
}: {
  item: PersistedWorkItem;
  actorScope: string;
  queueIssue: string | null;
  initialReadRequired: boolean;
  onReadRequired: () => void;
  onReviewed: () => void;
  onReload: () => Promise<PersistedWorkItem | null>;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const [selected, setSelected] = useState("");
  const [reason, setReason] = useState("");
  const [target, setTarget] = useState<"owner" | "reviewer">("owner");
  // Keep the reviewed snapshot fixed until an explicit, successful reread.
  const [reviewedItem, setReviewedItem] = useState(item);
  const [readRequired, setReadRequired] = useState(initialReadRequired);
  const [message, setMessage] = useState<string | null>(
    initialReadRequired
      ? "上次分配結果或隊列狀態未能確認。請重新讀取工作及建議人選，再選擇並確認。"
      : null,
  );
  const [busy, setBusy] = useState(false);
  const actionInFlight = useRef(false);
  const mustReread = useRef(initialReadRequired);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const recommendations = useQuery({
    queryKey: ["work-item-recommendations", item.id, actorScope, target, item.version],
    queryFn: () =>
      recommendWorkItemAssignees({ data: { workItemId: item.id, assignmentTarget: target } }),
    retry: false,
  });
  const assign = useMutation({
    mutationFn: (input: Parameters<typeof assignWorkItem>[0]) => assignWorkItem(input),
    retry: false,
    onSuccess: () => {
      if (mounted.current) onAssigned();
    },
    onError: (error) => {
      // Even an unknown transport error may follow a committed write.
      mustReread.current = true;
      if (!mounted.current) return;
      onReadRequired();
      setReadRequired(true);
      setSelected("");
      setMessage(assignmentFailureMessage(error));
    },
    onSettled: () => {
      actionInFlight.current = false;
      if (mounted.current) setBusy(false);
    },
  });
  const options = activeAssignmentOptions(recommendations.data ?? []);
  const labels = assignmentLabels(options);
  const selectedRecommendation = options.find((option) => option.userId === selected);
  const requiresReason = Boolean(
    selectedRecommendation &&
    (selectedRecommendation.rank !== 1 ||
      selectedRecommendation.factors.capacityUtilization >= 100),
  );
  const closed = reviewedItem.status === "completed" || reviewedItem.status === "cancelled";
  const canConfirm = Boolean(
    !busy &&
    !readRequired &&
    !queueIssue &&
    !closed &&
    !recommendations.isError &&
    !recommendations.isFetching &&
    selectedRecommendation &&
    (!requiresReason || reason.trim()),
  );
  useEffect(() => {
    if (!queueIssue) return;
    mustReread.current = true;
    onReadRequired();
    setReadRequired(true);
    setSelected("");
    setMessage(queueIssue);
  }, [queueIssue, onReadRequired]);
  useEffect(() => {
    if (
      selected &&
      (recommendations.isError ||
        (recommendations.isSuccess && !recommendations.isFetching && !selectedRecommendation))
    ) {
      setSelected("");
    }
  }, [
    selected,
    selectedRecommendation,
    recommendations.isError,
    recommendations.isSuccess,
    recommendations.isFetching,
  ]);

  const reload = async () => {
    if (actionInFlight.current) return;
    actionInFlight.current = true;
    mustReread.current = true;
    setBusy(true);
    setReadRequired(true);
    setSelected("");
    setMessage(null);
    try {
      // Settle BOTH reads before unlocking; neither cached data nor a partial read suffices.
      const [work, candidates] = await Promise.allSettled([
        onReload(),
        recommendations.refetch({ throwOnError: true }),
      ]);
      if (!mounted.current) return;
      if (
        work.status === "rejected" ||
        candidates.status === "rejected" ||
        candidates.value.isError ||
        !candidates.value.data
      ) {
        setMessage("未能重新讀取工作及建議人選，請重新讀取後再確認。");
      } else if (!work.value) {
        setMessage("此工作不在目前隊列，未能確認分配。請核對範圍後重新讀取。");
      } else if (work.value.status === "completed" || work.value.status === "cancelled") {
        setReviewedItem(work.value);
        setMessage("此工作已關閉，不能分配。請重新讀取目前隊列。");
      } else {
        setReviewedItem(work.value);
        mustReread.current = false;
        onReviewed();
        setReadRequired(false);
        setMessage("已重新讀取目前分配及建議人選。請重新選擇人選，再確認分配。");
      }
    } finally {
      actionInFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const close = () => {
    if (!actionInFlight.current) onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        className="max-w-xl gap-0 p-0"
        onEscapeKeyDown={(event) => {
          if (actionInFlight.current) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (actionInFlight.current) event.preventDefault();
        }}
      >
        <div className="border-b border-border px-5 py-4">
          <DialogHeader>
            <DialogTitle>分配工作項目</DialogTitle>
            <DialogDescription>{describeWorkItemTitle(reviewedItem.title)}</DialogDescription>
          </DialogHeader>
        </div>
        <div className="max-h-[55vh] space-y-2 overflow-y-auto p-5">
          <p className="text-sm text-muted-foreground">
            目前負責同事：{reviewedItem.ownerName ?? (reviewedItem.ownerId ? "姓名待補" : "未分配")}
            {" · "}覆核人：
            {reviewedItem.reviewerName ?? (reviewedItem.reviewerId ? "姓名待補" : "未分配")}
            {" · "}
            {WORK_ITEM_STATUS_LABELS[reviewedItem.status]} · 版本 {reviewedItem.version}
          </p>
          <Select
            aria-label="分配角色"
            value={target}
            disabled={busy}
            onChange={(event) => {
              if (actionInFlight.current) return;
              setTarget(event.target.value as "owner" | "reviewer");
              setSelected("");
            }}
          >
            <option value="owner">負責同事</option>
            <option value="reviewer">覆核人</option>
          </Select>
          {recommendations.isError && !message ? (
            <p role="alert">可分配名單未能載入，請重新載入。</p>
          ) : null}
          {recommendations.isLoading ? (
            <p className="text-sm text-muted-foreground">建議人選載入中…</p>
          ) : null}
          {recommendations.isSuccess && options.length === 0 ? (
            <p className="text-sm">
              沒有可分配的同事。人選須為同一團隊的「同事」，並已由管理員在「管理」頁勾選「可處理周年申報工作」。
            </p>
          ) : null}
          {options.map((option) => (
            <RecommendationOption
              key={option.userId}
              option={option}
              label={labels.get(option.userId)!}
              selected={selected === option.userId}
              disabled={busy || recommendations.isFetching || recommendations.isError || closed}
              onSelect={() => {
                if (!actionInFlight.current) setSelected(option.userId);
              }}
            />
          ))}
          {requiresReason || reason ? (
            <Textarea
              aria-label="例外理由"
              value={reason}
              disabled={busy}
              onChange={(event) => setReason(event.target.value)}
              placeholder="不選首選人選或超出工作量的理由"
              className="mt-3 min-h-20 w-full"
            />
          ) : null}
          {message ? (
            <p role={readRequired ? "alert" : "status"} className="text-sm">
              {message}
            </p>
          ) : null}
          {closed && !message ? <p role="alert">此工作已關閉，不能分配。</p> : null}
          <Button disabled={busy} onClick={() => void reload()}>
            重新讀取工作及建議人選
          </Button>
        </div>
        <DialogFooter className="border-t border-border px-5 py-4">
          <Button disabled={busy} onClick={close}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={!canConfirm}
            onClick={() => {
              if (actionInFlight.current || mustReread.current || !canConfirm) return;
              actionInFlight.current = true;
              setBusy(true);
              assign.mutate({
                data: {
                  workItemId: reviewedItem.id,
                  assigneeId: selected,
                  expectedVersion: reviewedItem.version,
                  assignmentTarget: target,
                  overrideReason: reason.trim() || undefined,
                },
              });
            }}
          >
            確認分配
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function assignmentFailureMessage(error: unknown): string {
  const detail =
    error && typeof error === "object" ? (error as { code?: unknown; message?: unknown }) : {};
  if (
    detail.code === "WORK_ITEM_ASSIGNMENT_STALE" ||
    detail.message === "Work item assignment is stale."
  )
    return "其他同事已更新分配，你的分配未有覆寫目前記錄。請重新讀取工作及建議人選，再選擇並確認。";
  if (
    detail.code === "WORK_ITEM_ASSIGNEE_UNAVAILABLE" ||
    detail.message === "Selected assignee is no longer eligible. Refresh recommendations." ||
    detail.message === "Selected assignee is not eligible for this work item."
  )
    return "人選已不符合分配資格，未能儲存。請重新讀取工作及建議人選，再選擇合資格人選。";
  if (
    detail.code === "WORK_ITEM_ACTOR_UNAVAILABLE" ||
    detail.message === "Forbidden: inactive users cannot assign work." ||
    detail.message === "Forbidden: inactive staff actor."
  )
    return "目前帳戶已不能執行分配。請重新讀取工作及建議人選，並核對帳戶權限。";
  return "未能確認分配結果。請重新讀取工作及建議人選，再選擇並確認；系統不會自動重送。";
}

function AcknowledgementDialog({
  item,
  readBlocked,
  onClose,
  pending,
  readRequired,
  onReconcile,
  onSubmit,
}: {
  item: PersistedWorkItem;
  readBlocked: boolean;
  onClose: () => void;
  pending: boolean;
  readRequired: boolean;
  onReconcile: () => Promise<void>;
  onSubmit: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const recovering = useRef(false);
  const alive = useRef(true);
  const [recovery, setRecovery] = useState<"none" | "reading" | "failed" | "checked">("none");
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>確認知悉升級</DialogTitle>
          <DialogDescription>
            記錄已覆核的內容，以及「{describeWorkItemTitle(item.title)}」的下一步。
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          aria-label="確認知悉備註"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="覆核結果及下一步"
          className="min-h-24 w-full"
        />
        {readBlocked ? (
          <p role="alert" className="text-sm text-destructive">
            隊列讀取或升級狀態未能核實；暫不能確認知悉。
          </p>
        ) : null}
        {readRequired ? (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>知悉結果未能確認。請先核對目前工作狀態；沒有自動重試寫入。</p>
            <Button
              disabled={pending || recovery === "reading"}
              onClick={async () => {
                if (recovering.current) return;
                recovering.current = true;
                setRecovery("reading");
                try {
                  await onReconcile();
                  if (alive.current) setRecovery("checked");
                } catch {
                  if (alive.current) setRecovery("failed");
                } finally {
                  recovering.current = false;
                }
              }}
            >
              重新核對知悉結果
            </Button>
          </div>
        ) : null}
        {recovery === "failed" ? (
          <p role="status">未能核實知悉結果，請稍後重新核對；沒有重試寫入。</p>
        ) : null}
        {recovery === "checked" ? (
          <p role="status">已重新核對目前升級狀態。請核對結果及備註，再決定是否提交。</p>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose}>取消</Button>
          <Button
            variant="primary"
            disabled={readBlocked || readRequired || pending || !note.trim()}
            onClick={() => {
              if (!readBlocked && !readRequired && !pending && note.trim()) {
                setRecovery("none");
                onSubmit(note.trim());
              }
            }}
          >
            確認知悉
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RecommendationOption({
  option,
  label,
  selected,
  disabled,
  onSelect,
}: {
  option: AssignmentRecommendation & AssignmentOption;
  label: string;
  selected: boolean;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "grid w-full grid-cols-[36px_1fr_auto] items-center gap-3 rounded-md border p-3 text-left",
        selected ? "border-primary bg-primary/5" : "border-border hover:bg-muted/40",
      )}
    >
      <span className="font-semibold tabular-nums">#{option.rank}</span>
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="mt-1 block text-xs text-muted-foreground">
          技能 {option.factors.skillProficiency}/5 · 工作量 {option.factors.capacityUtilization}%
        </span>
      </span>
      <span className="text-sm font-semibold tabular-nums">{option.score}</span>
    </button>
  );
}

function BusinessBlockers({ item }: { item: PersistedWorkItem }) {
  const context = item.businessContext;
  const receiptSummary = receiptExceptionSummary(context);
  if (!context) return <p className="text-muted-foreground">業務狀態待確認</p>;
  const [first, ...rest] = context.blockers;
  return (
    <div className="space-y-1">
      {receiptSummary ? (
        <p className="text-xs font-medium text-status-orange-text">回件異常：{receiptSummary}</p>
      ) : null}
      {first ? (
        <InternalLink className="font-medium underline underline-offset-2" href={first.action}>
          {first.message}
        </InternalLink>
      ) : null}
      {!first && !receiptSummary ? <p className="text-muted-foreground">沒有業務阻礙事項</p> : null}
      {!first && item.status === "blocked" ? (
        <p className="text-xs text-muted-foreground">工作狀態受阻，未記錄更具體業務阻礙。</p>
      ) : null}
      {rest.length > 0 ? (
        <details className="text-xs">
          <summary className="cursor-pointer">其餘 {rest.length} 項業務阻礙</summary>
          <ul className="mt-1 space-y-1">
            {rest.map((blocker, index) => (
              <li key={`${blocker.code}:${index}`}>
                <InternalLink className="underline" href={blocker.action}>
                  {blocker.message}
                </InternalLink>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function QueueActions({
  item,
  canManage,
  readBlocked,
  onAssign,
  onAcknowledge,
}: {
  item: PersistedWorkItem;
  canManage: boolean;
  readBlocked: boolean;
  onAssign: (item: PersistedWorkItem) => void;
  onAcknowledge: (item: PersistedWorkItem) => void;
}) {
  return (
    <div className="flex justify-end gap-2">
      {canManage ? (
        <Button
          disabled={readBlocked}
          size="icon"
          title="分配工作項目"
          aria-label={`分配工作項目：${describeWorkItemTitle(item.title)}`}
          onClick={() => onAssign(item)}
        >
          <UserRoundPlus className="h-4 w-4" />
        </Button>
      ) : null}
      {canManage && (item.escalationState === "warning" || item.escalationState === "breach") ? (
        <Button
          disabled={readBlocked}
          size="icon"
          title="確認知悉升級"
          aria-label={`確認知悉升級：${describeWorkItemTitle(item.title)}`}
          onClick={() => onAcknowledge(item)}
        >
          <Check className="h-4 w-4" />
        </Button>
      ) : null}
    </div>
  );
}

function Counter({
  label,
  value,
  tone = "default",
}: {
  label: string;
  value: number;
  tone?: "default" | "warning" | "danger";
}) {
  return (
    <div className="min-h-20 border-r border-border px-4 py-4 last:border-r-0">
      <p className="text-xs font-medium uppercase text-muted-foreground">{label}</p>
      <p
        className={cn(
          "mt-2 text-2xl font-semibold tabular-nums",
          tone === "danger" && "text-destructive",
          tone === "warning" && "text-amber-700",
        )}
      >
        {value}
      </p>
    </div>
  );
}

function QueueMessage({ children }: { children: React.ReactNode }) {
  return (
    <div className="border-b border-border px-3 py-10 text-center text-sm text-muted-foreground">
      {children}
    </div>
  );
}

const hongKongDateKey = (value: string | Date) => toHongKongBusinessDate(value);
