import { StatusPill } from "@/components/status-pill";
import { LoadingRows } from "@/components/ui/skeleton";
import { formatDate, formatDueDate } from "@/lib/format-date";
import { useMemo, useState } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AuthenticatedActor } from "@/features/auth/types";
import { Link, useNavigate } from "@tanstack/react-router";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { BulkSelectionToolbar } from "@/components/bulk-selection-toolbar";
import { listActiveAnnualReturnTemplates } from "@/features/checklist-templates/server-fns";
import { listClientAssignmentOptions } from "@/features/clients/server-fns";
import { listWorkQueue } from "@/features/work-items/server-fns";
import type { PersistedWorkItem } from "@/features/work-items/repository";
import { boardFiltersFromSearch, type AnnualReturnBoardSearch } from "../board-filters";
import { annualReturnQueryKeys } from "../query-keys";
import {
  getAnnualReturnBoardTotals,
  listAnnualReturnCasePage,
  listAssignableStaff,
  listCompaniesEligibleForCase,
} from "../server-fns";
import {
  ANNUAL_RETURN_STATUSES,
  type AnnualReturnCase,
  type AnnualReturnStatus,
  type RiskLevel,
} from "../types";
import { daysBetween, hasOpenFilingDeadline, hongKongBusinessDate } from "../workflow";
import { CreateCaseDialog } from "./create-case-dialog";
import { dataOriginLabel } from "@/features/clients/data-origin";
import { labelValue } from "@/lib/format-label";
import { annualReturnStatusLabel, paymentStatusLabel, riskLevelLabel } from "../labels";

const BOARD_PAGE_SIZE = 50;

// One template, defined once, with real floors on both flexible tracks. A track
// of minmax(0, …) collapses to zero and lets its text draw over the neighbouring
// column, which is what happened on the demo board.
// Risk sits over status and reminders under payment, so the tracks, gaps and
// padding come to ~900px and the board fits a 1280px laptop beside the sidebar.
// The 1200px floor it replaces hid 提醒 and 開啟 behind a sideways scroll there.
const BOARD_GRID_COLUMNS =
  "lg:grid-cols-[minmax(180px,1.6fr)_128px_120px_minmax(96px,1fr)_96px_104px_72px]";
const BOARD_GRID_MIN_WIDTH = "lg:min-w-[900px]";

export function ProductionAnnualReturnCommandCenter({
  search,
  onSearchChange,
  allowFixtureDiagnostics = false,
  actorScope = null,
}: {
  search: AnnualReturnBoardSearch;
  onSearchChange?: (next: AnnualReturnBoardSearch) => void;
  allowFixtureDiagnostics?: boolean;
  actorScope?: AuthenticatedActor | null;
}) {
  const today = hongKongBusinessDate();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [includeFixtures, setIncludeFixtures] = useState(false);
  const [companySearch, setCompanySearch] = useState("");
  const [ownerSearch, setOwnerSearch] = useState("");

  const filters = { ...boardFiltersFromSearch(search, BOARD_PAGE_SIZE), includeFixtures };
  const { limit: pageLimit, ...bulkFilters } = filters;
  // Query owns each filter/actor scope's pages. A late response can update its
  // own cache but cannot append to the currently selected scope.
  const casesQuery = useInfiniteQuery({
    queryKey: annualReturnQueryKeys.list({ ...filters, actorScope }),
    queryFn: ({ pageParam }) =>
      listAnnualReturnCasePage({ data: pageParam ? { ...filters, cursor: pageParam } : filters }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });

  // Counted in SQL across the actor's whole scope, not over the page on screen.
  const totalsQuery = useQuery({
    queryKey: [...annualReturnQueryKeys.list({ ...filters, actorScope }), "totals"],
    queryFn: () => getAnnualReturnBoardTotals({ data: filters }),
    retry: false,
  });

  // Only fetched once the dialog is actually open — these are cheap reads, but
  // there is no reason to fire them on every board load when most visits never
  // open the dialog at all.
  const eligibleCompaniesQuery = useQuery({
    queryKey: [
      "annual-returns",
      "eligible-companies",
      { includeFixtures, q: companySearch },
      actorScope,
    ],
    queryFn: () =>
      listCompaniesEligibleForCase({ data: { includeFixtures, q: companySearch, limit: 200 } }),
    enabled: isCreateOpen,
    retry: false,
  });

  const activeTemplatesQuery = useQuery({
    queryKey: ["checklist-templates", "active-annual-return", actorScope],
    queryFn: () => listActiveAnnualReturnTemplates(),
    enabled: isCreateOpen,
    retry: false,
  });

  const assignmentOptionsQuery = useQuery({
    queryKey: ["clients", "assignment-options", actorScope],
    queryFn: () => listClientAssignmentOptions(),
    enabled: isCreateOpen,
    retry: false,
  });

  const cases = useMemo(
    () => [
      ...new Map(
        (casesQuery.data?.pages.flatMap((page) => page.cases) ?? []).map(
          (item) => [item.id, item] as const,
        ),
      ).values(),
    ],
    [casesQuery.data],
  );
  const nextCursor = casesQuery.hasNextPage;
  const contextCaseIds = cases.slice(0, 200).map((case_) => case_.id);
  const workItemsQuery = useQuery({
    queryKey: ["work-queue", "annual-return-board", actorScope, contextCaseIds],
    queryFn: () => listWorkQueue({ data: { view: "team", caseIds: contextCaseIds, limit: 200 } }),
    enabled: contextCaseIds.length > 0,
    retry: false,
  });

  const workItemsByCase = useMemo(() => {
    const map = new Map<string, PersistedWorkItem>();
    for (const item of workItemsQuery.data ?? []) {
      if (item.annualReturnCaseId && !map.has(item.annualReturnCaseId)) {
        map.set(item.annualReturnCaseId, item);
      }
    }
    return map;
  }, [workItemsQuery.data]);

  // No client-side re-filter: `q` is a SQL predicate over company name and CR
  // number now, so the server has already applied it. Filtering again here is
  // what used to make a case at row 201 unfindable.
  const visibleCases = cases;

  // From the staff directory rather than from the loaded rows. Building it from
  // the page meant the one control that could have narrowed the query enough to
  // surface a late case was itself limited to the cases already on screen.
  const ownersQuery = useQuery({
    queryKey: ["annual-return", "assignable-staff", actorScope, ownerSearch],
    queryFn: () => listAssignableStaff({ data: { q: ownerSearch, limit: 200 } }),
    retry: false,
    staleTime: 60_000,
  });
  const owners = useMemo(
    () => (ownersQuery.data ?? []).map((member) => ({ id: member.id, name: member.name })),
    [ownersQuery.data],
  );

  const totals = totalsQuery.data;

  function update(patch: Partial<AnnualReturnBoardSearch>) {
    onSearchChange?.({ ...search, ...patch });
  }

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="工作"
        title="周年申報"
        actions={
          <div className="flex gap-2">
            <Button variant="primary" onClick={() => setIsCreateOpen(true)}>
              新增案件
            </Button>
            <Button asChild>
              <Link
                to="/work-queue"
                search={{
                  view: "team",
                  owner: "all",
                  workType: "all",
                  sla: "all",
                  priority: "all",
                  status: "all",
                }}
              >
                開啟工作隊列
              </Link>
            </Button>
          </div>
        }
      />

      {actorScope?.active &&
      (actorScope.role === "Admin" || actorScope.role === "Manager") &&
      !includeFixtures ? (
        <BulkSelectionToolbar
          actorScope={JSON.stringify(actorScope)}
          resource="annual_return_case"
          filters={bulkFilters}
          page={visibleCases.map((c) => ({
            id: c.id,
            label: `${c.companyName} · ${c.returnYear}`,
          }))}
          pageSize={pageLimit}
          total={totalsQuery.isError ? null : (totals?.total ?? null)}
        />
      ) : null}
      <CreateCaseDialog
        key={JSON.stringify(actorScope)}
        open={isCreateOpen}
        onOpenChange={setIsCreateOpen}
        companies={eligibleCompaniesQuery.data ?? []}
        companySearch={companySearch}
        onCompanySearch={setCompanySearch}
        templates={activeTemplatesQuery.data ?? []}
        owners={assignmentOptionsQuery.data?.owners ?? []}
        isLoading={
          eligibleCompaniesQuery.isPending ||
          activeTemplatesQuery.isPending ||
          assignmentOptionsQuery.isPending
        }
        hasError={
          eligibleCompaniesQuery.isError ||
          activeTemplatesQuery.isError ||
          assignmentOptionsQuery.isError
        }
        onCreated={(caseId) => {
          void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.all });
          void navigate({ to: "/annual-returns/$id", params: { id: caseId } });
        }}
      />

      {/* A fixed string, never query.error.message: the client rehydrates and
          rethrows the verbatim server error, which is a postgres ECONNREFUSED
          with host and port, or the DATABASE_URL message. */}
      {casesQuery.isError && !casesQuery.data ? (
        <p role="alert" className="text-sm text-destructive">
          周年申報資料暫時無法載入，請稍後再試。
        </p>
      ) : null}

      {workItemsQuery.isError ? (
        <p role="status" className="text-sm text-status-yellow-text">
          分配及 SLA 資料暫時無法載入，下方案件資料不受影響。
        </p>
      ) : null}

      {/* Was `cases.length === BOARD_PAGE_SIZE`, an exact-equality guess that
          could be absent while truncation had happened. The server says whether
          another page exists. */}
      {nextCursor ? (
        <p role="status" className="text-sm text-muted-foreground">
          顯示 {visibleCases.length} 筆，還有更多。
        </p>
      ) : null}

      {totalsQuery.isError ? (
        <p role="alert" className="text-sm text-destructive">
          未取得當前範圍統計。請重新載入；已讀取案件仍可查閱。
        </p>
      ) : null}
      <div className="grid gap-3 md:grid-cols-4 xl:grid-cols-8">
        <Metric label="7 日內到期" value={totals?.dueIn7 ?? null} />
        <Metric label="30 日內到期" value={totals?.dueIn30 ?? null} />
        <Metric label="逾期未完成（案）" value={totals?.overdueCases ?? null} />
        <Metric label="高風險（範圍內）" value={totals?.highRisk ?? null} />
        <Metric label="待核對文件（份）" value={totals?.missingDocumentCount ?? null} />
        <Metric label="有待核對文件（案）" value={totals?.casesWithMissingDocuments ?? null} />
        <Metric label="待付款" value={totals?.paymentPending ?? null} />
        <Metric label="範圍內案件" value={totals?.total ?? null} />
      </div>
      <p className="text-xs text-muted-foreground">
        統計覆蓋目前完整授權及篩選範圍；未完成指標排除
        已遞交／已完成。待核對包括已收到但未覆核文件，追件原因以案件完成度為準。
      </p>
      <p className="text-sm text-muted-foreground">
        {includeFixtures
          ? "診斷範圍：包含測試資料；測試與歷史資料不會外發。"
          : "正式範圍：排除測試資料；歷史資料只供查閱。"}
      </p>
      {allowFixtureDiagnostics ? (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={includeFixtures}
            onChange={(event) => setIncludeFixtures(event.target.checked)}
          />
          包含測試資料（Admin 診斷）
        </label>
      ) : null}

      <section className="rounded-lg border bg-card">
        <div className="grid gap-3 border-b p-4 sm:grid-cols-2 lg:grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))]">
          <Input
            aria-label="搜尋公司"
            className="w-full"
            placeholder="搜尋公司"
            value={search.q ?? ""}
            onChange={(event) => update({ q: event.target.value })}
          />
          <div className="min-w-0">
            <Input
              aria-label="搜尋負責同事"
              aria-describedby="owner-search-hint"
              className="w-full"
              placeholder="搜尋負責同事"
              value={ownerSearch}
              onChange={(event) => setOwnerSearch(event.target.value)}
            />
            <p id="owner-search-hint" className="mt-1 text-xs text-muted-foreground">
              最多200項；涵蓋全部獲授權同事。
            </p>
          </div>
          <Select
            aria-label="按負責同事篩選"
            className="w-full"
            value={search.ownerId ?? ""}
            onChange={(event) => update({ ownerId: event.target.value || undefined })}
          >
            <option value="">全部負責同事</option>
            {search.ownerId && !owners.some((o) => o.id === search.ownerId) ? (
              <option value={search.ownerId}>已選負責同事（搜尋其他同事不會改變篩選）</option>
            ) : null}
            {owners.map((owner) => (
              <option key={owner.id} value={owner.id}>
                {owner.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="按狀態篩選"
            className="w-full"
            value={search.status ?? ""}
            onChange={(event) =>
              update({ status: (event.target.value as AnnualReturnStatus) || undefined })
            }
          >
            <option value="">全部狀態</option>
            {ANNUAL_RETURN_STATUSES.map((status) => (
              <option key={status} value={status}>
                {annualReturnStatusLabel(status)}
              </option>
            ))}
          </Select>
          <Select
            aria-label="按風險篩選"
            className="w-full"
            value={search.risk ?? ""}
            onChange={(event) => update({ risk: (event.target.value as RiskLevel) || undefined })}
          >
            <option value="">全部風險級別</option>
            <option value="red">{riskLevelLabel("red")}</option>
            <option value="orange">{riskLevelLabel("orange")}</option>
            <option value="yellow">{riskLevelLabel("yellow")}</option>
            <option value="green">{riskLevelLabel("green")}</option>
          </Select>
          <label className="flex items-center gap-2 text-sm sm:col-span-2 lg:col-span-5">
            <input
              type="checkbox"
              checked={search.overdueOnly === true}
              onChange={(event) => update({ overdueOnly: event.target.checked ? true : undefined })}
            />
            只顯示已逾期
          </label>
        </div>

        <div className="overflow-x-auto">
          <div className={BOARD_GRID_MIN_WIDTH}>
            <div
              className={`hidden gap-3 border-b px-4 py-3 text-xs font-medium uppercase tracking-wide text-muted-foreground lg:grid ${BOARD_GRID_COLUMNS}`}
            >
              <span>公司</span>
              <span>到期日</span>
              <span>狀態</span>
              <span>負責同事</span>
              <span>清單</span>
              <span>付款</span>
              <span className="text-right">開啟</span>
            </div>

            <div className="divide-y">
              {visibleCases.map((case_) => (
                <BoardRow
                  key={case_.id}
                  caseItem={case_}
                  today={today}
                  workItem={workItemsByCase.get(case_.id)}
                  workItemsUnavailable={
                    workItemsQuery.isError ||
                    (!workItemsByCase.has(case_.id) &&
                      (workItemsQuery.isPending ||
                        (workItemsQuery.data?.length ?? 0) >= 200 ||
                        !contextCaseIds.includes(case_.id)))
                  }
                />
              ))}
            </div>
          </div>
        </div>

        {casesQuery.isPending ? <LoadingRows label="正在載入周年申報案件…" rows={5} /> : null}

        {/* Gated on isError as well as isPending. payments.tsx omits the isError
            half and so renders "unavailable" and "nothing to review" together. */}
        {nextCursor ? (
          <div className="border-t p-4">
            {casesQuery.isFetchNextPageError ? (
              <p role="alert" className="mb-2 text-sm text-destructive">
                未能載入下一頁，請重試。
              </p>
            ) : null}
            <Button
              disabled={casesQuery.isFetchingNextPage}
              onClick={() => void casesQuery.fetchNextPage({ cancelRefetch: false })}
            >
              {casesQuery.isFetchingNextPage
                ? "載入中…"
                : casesQuery.isFetchNextPageError
                  ? "重試下一頁"
                  : "載入更多"}
            </Button>
          </div>
        ) : null}
        {!casesQuery.isPending && !casesQuery.isError && visibleCases.length === 0 ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">
            沒有符合篩選條件的周年申報案件。
          </p>
        ) : null}
      </section>
    </main>
  );
}

function BoardRow({
  caseItem,
  today,
  workItem,
  workItemsUnavailable,
}: {
  caseItem: AnnualReturnCase;
  today: string;
  workItem: PersistedWorkItem | undefined;
  workItemsUnavailable: boolean;
}) {
  const daysRemaining = daysBetween(today, caseItem.filingDueDate);
  const required = caseItem.checklist.filter((item) => item.required);
  const verified = required.filter((item) => item.status === "Verified");

  return (
    <div className={`grid gap-3 px-4 py-3 text-sm lg:grid ${BOARD_GRID_COLUMNS}`}>
      <div className="min-w-0">
        <p className="truncate font-medium">{caseItem.companyName}</p>
        <span className="text-xs text-muted-foreground">
          {dataOriginLabel(caseItem.dataOrigin)}
        </span>
        <p className="truncate text-sm text-muted-foreground">
          {caseItem.returnYear} · 結算日 {formatDate(caseItem.madeUpDate)}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          SLA:{" "}
          {workItemsUnavailable
            ? "待確認，請開啟工作隊列核對"
            : workItem
              ? labelValue(workItem.escalationState)
              : "沒有工作項目"}
        </p>
      </div>
      <Field
        label="到期日"
        value={
          <>
            <p>{formatDate(caseItem.filingDueDate)}</p>
            {hasOpenFilingDeadline(caseItem.currentStatus) ? (
              <p className="text-xs text-muted-foreground">
                {formatDueDate(caseItem.filingDueDate, daysRemaining).split(" · ")[1]}
              </p>
            ) : null}
          </>
        }
      />
      <Field
        label="狀態"
        value={
          <div className="space-y-1">
            <StatusPill tone={caseItem.riskLevel}>{riskLevelLabel(caseItem.riskLevel)}</StatusPill>
            <p>{annualReturnStatusLabel(caseItem.currentStatus)}</p>
          </div>
        }
      />
      <Field label="負責同事" value={caseItem.ownerName} />
      <Field label="清單" value={`已核對 ${verified.length}/${required.length}`} />
      <Field
        label="付款"
        value={
          <>
            <p>{paymentStatusLabel(caseItem.payment?.status ?? "Not invoiced")}</p>
            <p className="text-xs text-muted-foreground">已提醒 {caseItem.remindersSent} 次</p>
          </>
        }
      />
      <div className="flex justify-start lg:justify-end">
        <Button asChild size="sm">
          <Link to="/annual-returns/$id" params={{ id: caseItem.id }}>
            開啟
          </Link>
        </Button>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-xs uppercase tracking-wide text-muted-foreground lg:hidden">{label}</p>
      <div className="truncate">{value}</div>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="rounded-md border bg-background px-3 py-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="mt-2 text-lg font-semibold">{value ?? "—"}</p>
    </div>
  );
}
