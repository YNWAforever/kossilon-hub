import type { ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
  AlertTriangle,
  ChevronDown,
  Clock3,
  Inbox,
  ListFilter,
  ReceiptText,
  RotateCcw,
  UserRoundCheck,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/field";
import {
  ESCALATION_STATE_LABELS,
  WORK_ITEM_STATUS_LABELS,
  workTypeLabel,
} from "@/features/work-items/labels";
import type {
  QueueTriageItem,
  QueueWorkloadSummary,
  TriageGroupDefinition,
  TriageGroupKey,
  TriageSignals,
} from "@/features/work-items/triage";
import { triageSignals } from "@/features/work-items/triage";
import { cn } from "@/lib/utils";

export type QueueCaseLink =
  | { to: "/annual-returns/$id"; id: string }
  | { to: "/corporate-changes/$id"; id: string };

export type QueueFilterKey = "owner" | "workType" | "sla" | "priority" | "status";

export type QueueFilterOption = {
  value: string;
  label: string;
};

function TriageGroupIcon({ group }: { group: TriageGroupKey }) {
  const className = "h-4 w-4";
  switch (group) {
    case "receipt_exception":
      return <ReceiptText aria-hidden="true" className={className} />;
    case "overdue":
      return <AlertTriangle aria-hidden="true" className={className} />;
    case "unassigned":
      return <UserRoundCheck aria-hidden="true" className={className} />;
    case "client_waiting":
      return <Clock3 aria-hidden="true" className={className} />;
    case "firm_work":
      return <Inbox aria-hidden="true" className={className} />;
  }
}

function triageTone(group: TriageGroupKey): string {
  switch (group) {
    case "receipt_exception":
      return "text-status-orange-text";
    case "overdue":
      return "text-destructive";
    case "unassigned":
      return "text-status-blue-text";
    case "client_waiting":
      return "text-status-yellow-text";
    case "firm_work":
      return "text-muted-foreground";
  }
}

export function QueueTriageOverview({
  groups,
  selected,
  scopeLabel = "本頁",
  onSelect,
}: {
  groups: readonly (TriageGroupDefinition & { count: number })[];
  selected: "all" | TriageGroupKey;
  scopeLabel?: string;
  onSelect: (group: "all" | TriageGroupKey) => void;
}) {
  return (
    <section
      aria-labelledby="work-queue-triage-heading"
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="work-queue-triage-heading" className="text-base font-semibold">
            團隊分流
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {scopeLabel}只按最高優先事項歸入一組，其他事實仍顯示於項目上。
          </p>
        </div>
        {selected !== "all" ? (
          <Button size="sm" variant="ghost" onClick={() => onSelect("all")}>
            顯示全部分流
          </Button>
        ) : null}
      </div>
      <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-5">
        {groups.map((group) => {
          const active = selected === group.key;
          return (
            <Button
              key={group.key}
              type="button"
              variant="ghost"
              aria-pressed={active}
              onClick={() => onSelect(active ? "all" : group.key)}
              className={cn(
                "flex h-auto min-h-28 w-full shrink flex-col items-stretch justify-start gap-0 whitespace-normal rounded-lg border p-3 text-left",
                active
                  ? "border-primary bg-primary/5 shadow-sm"
                  : "border-border bg-background hover:bg-muted/40",
              )}
            >
              <span className="flex items-center justify-between gap-2">
                <span
                  className={cn("flex h-7 w-7 items-center justify-center", triageTone(group.key))}
                >
                  <TriageGroupIcon group={group.key} />
                </span>
                <span className="text-xl font-semibold tabular-nums text-foreground">
                  {group.count}
                </span>
              </span>
              <span
                className={cn("mt-2 block text-sm font-semibold leading-5", triageTone(group.key))}
              >
                {group.label}
              </span>
              <span className="mt-2 block text-xs leading-relaxed text-muted-foreground">
                {group.description}
              </span>
            </Button>
          );
        })}
      </div>
    </section>
  );
}

export function QueueFilterPanel({
  owner,
  workType,
  effectiveSla,
  priority,
  status,
  breachedView,
  owners,
  workTypes,
  activeFilters,
  onFilterChange,
  onReset,
}: {
  owner: string;
  workType: string;
  effectiveSla: "all" | "none" | "warning" | "breach" | "acknowledged";
  priority: "all" | "high" | "normal";
  status: "all" | "open" | "in_progress" | "blocked";
  breachedView: boolean;
  owners: readonly QueueFilterOption[];
  workTypes: readonly string[];
  activeFilters: readonly string[];
  onFilterChange: (key: QueueFilterKey, value: string) => void;
  onReset: () => void;
}) {
  const advancedCount =
    Number(owner !== "all") +
    Number(workType !== "all") +
    Number(!breachedView && effectiveSla !== "all") +
    Number(priority !== "all") +
    Number(status !== "all");
  return (
    <section aria-label="工作隊列篩選" className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-card px-4 py-3 text-sm">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">目前篩選</span>
          {activeFilters.length === 0 ? (
            <span className="text-xs text-muted-foreground">未套用篩選條件</span>
          ) : (
            activeFilters.map((label) => (
              <span
                key={label}
                className="inline-flex min-h-6 items-center rounded-full bg-muted px-2.5 text-xs font-medium text-foreground"
              >
                {label}
              </span>
            ))
          )}
        </div>
        {activeFilters.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={onReset}>
            <RotateCcw aria-hidden="true" className="h-3.5 w-3.5" />
            重設篩選
          </Button>
        ) : null}
      </div>
      <details className="group rounded-lg border border-border bg-card">
        <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 rounded-lg px-4 py-2 text-sm font-medium hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <span className="flex items-center gap-2">
            <ListFilter aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
            進階篩選
            <span className="text-xs font-normal text-muted-foreground">
              {advancedCount > 0
                ? `已套用 ${advancedCount} 項`
                : "負責同事、工作類型、SLA、優先次序及狀態"}
            </span>
          </span>
          <ChevronDown
            aria-hidden="true"
            className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180"
          />
        </summary>
        <div className="grid gap-3 border-t border-border p-4 sm:grid-cols-2 xl:grid-cols-5">
          <label className="min-w-0 text-xs font-medium text-muted-foreground">
            負責同事
            <Select
              aria-label="按負責同事篩選"
              size="sm"
              value={owner}
              onChange={(event) => onFilterChange("owner", event.target.value)}
              className="mt-1 w-full"
            >
              <option value="all">全部負責同事</option>
              <option value="unassigned">未分配</option>
              {owners.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="min-w-0 text-xs font-medium text-muted-foreground">
            工作類型
            <Select
              aria-label="按工作類型篩選"
              size="sm"
              value={workType}
              onChange={(event) => onFilterChange("workType", event.target.value)}
              className="mt-1 w-full"
            >
              <option value="all">全部工作類型</option>
              {workTypes.map((value) => (
                <option key={value} value={value}>
                  {workTypeLabel(value)}
                </option>
              ))}
            </Select>
          </label>
          <label className="min-w-0 text-xs font-medium text-muted-foreground">
            SLA 狀態
            <Select
              aria-label="按 SLA 狀態篩選"
              size="sm"
              value={effectiveSla}
              disabled={breachedView}
              onChange={(event) => onFilterChange("sla", event.target.value)}
              className="mt-1 w-full"
            >
              <option value="all">全部 SLA 狀態</option>
              <option value="none">{ESCALATION_STATE_LABELS.none}</option>
              <option value="warning">{ESCALATION_STATE_LABELS.warning}</option>
              <option value="breach">{ESCALATION_STATE_LABELS.breach}</option>
              <option value="acknowledged">{ESCALATION_STATE_LABELS.acknowledged}</option>
            </Select>
          </label>
          <label className="min-w-0 text-xs font-medium text-muted-foreground">
            優先次序
            <Select
              aria-label="按優先次序篩選"
              size="sm"
              value={priority}
              onChange={(event) => onFilterChange("priority", event.target.value)}
              className="mt-1 w-full"
            >
              <option value="all">全部優先次序</option>
              <option value="high">高（70 或以上）</option>
              <option value="normal">一般</option>
            </Select>
          </label>
          <label className="min-w-0 text-xs font-medium text-muted-foreground">
            工作狀態
            <Select
              aria-label="按狀態篩選"
              size="sm"
              value={status}
              onChange={(event) => onFilterChange("status", event.target.value)}
              className="mt-1 w-full"
            >
              <option value="all">全部狀態</option>
              <option value="open">{WORK_ITEM_STATUS_LABELS.open}</option>
              <option value="in_progress">{WORK_ITEM_STATUS_LABELS.in_progress}</option>
              <option value="blocked">{WORK_ITEM_STATUS_LABELS.blocked}</option>
            </Select>
          </label>
        </div>
      </details>
    </section>
  );
}

export function QueueWorkloadSummary({
  summary,
  scopeLabel = "本頁",
}: {
  summary: QueueWorkloadSummary;
  scopeLabel?: string;
}) {
  if (summary.total === 0) return null;
  return (
    <section
      aria-label={`${scopeLabel}工作量摘要`}
      className="rounded-xl border border-border bg-card p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          <Users aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
          工作量摘要
        </h2>
        <p className="text-xs text-muted-foreground">
          {scopeLabel}共 {summary.total} 項
          {summary.unassigned > 0 ? ` · 未分配 ${summary.unassigned} 項` : ""}
        </p>
      </div>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">按負責同事</h3>
          <ul className="mt-2 flex flex-wrap gap-2">
            {summary.owners.map((owner) => (
              <li
                key={owner.key}
                className="inline-flex min-h-8 flex-wrap items-center gap-x-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
              >
                <span className="font-medium">{owner.label}</span>
                <span className="tabular-nums text-muted-foreground">{owner.total} 項</span>
                {owner.overdue > 0 ? (
                  <span className="font-medium tabular-nums text-destructive">
                    {owner.overdue} 逾時
                  </span>
                ) : null}
                {owner.atRisk > 0 ? (
                  <span className="font-medium tabular-nums text-amber-700">
                    {owner.atRisk} 有風險
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">按團隊（已指派工作）</h3>
          {summary.teams.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">本頁沒有已指派的團隊工作。</p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {summary.teams.map((team) => (
                <li
                  key={team.key}
                  className="inline-flex min-h-8 flex-wrap items-center gap-x-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-xs"
                >
                  <span className="font-medium">{team.label}</span>
                  <span className="tabular-nums text-muted-foreground">{team.total} 項</span>
                  {team.overdue > 0 ? (
                    <span className="font-medium tabular-nums text-destructive">
                      {team.overdue} 逾時
                    </span>
                  ) : null}
                  {team.atRisk > 0 ? (
                    <span className="font-medium tabular-nums text-amber-700">
                      {team.atRisk} 有風險
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}

export function WorkQueueSlaPill({
  state,
}: {
  state: "none" | "warning" | "breach" | "acknowledged";
}) {
  return (
    <span
      className={cn(
        "inline-flex min-h-7 items-center gap-1 rounded-md border px-2 text-xs font-medium",
        state === "breach" && "border-destructive/40 bg-destructive/10 text-destructive",
        state === "warning" && "border-amber-300 bg-amber-50 text-amber-800",
        state === "acknowledged" && "bg-muted/40",
      )}
    >
      {state === "breach" ? (
        <AlertTriangle aria-hidden="true" className="h-3.5 w-3.5" />
      ) : (
        <Clock3 aria-hidden="true" className="h-3.5 w-3.5" />
      )}
      {ESCALATION_STATE_LABELS[state]}
    </span>
  );
}

function SecondarySignalChips({
  item,
  signals,
}: {
  item: QueueTriageItem;
  signals: TriageSignals;
}) {
  const labels = [
    signals.clientWaiting ? "等客戶回覆" : null,
    signals.receiptException ? "回件待核對" : null,
    item.escalationState === "warning" ? "SLA 有風險" : null,
  ].filter((label): label is string => Boolean(label));
  if (labels.length === 0) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {labels.map((label) => (
        <span
          key={label}
          className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground"
        >
          {label}
        </span>
      ))}
    </div>
  );
}

export function GuidedWorkQueueCard({
  item,
  asRow = false,
  companyName,
  nextStep,
  caseLink,
  returnTo,
  workTypeText,
  reference,
  ownerLabel,
  ownerTeamName,
  statusLabel,
  priority,
  slaState,
  slaDueText,
  secondaryDueLabel,
  secondaryDueText,
  blockerSummary,
  blockerContent,
  actions,
}: {
  item: QueueTriageItem;
  asRow?: boolean;
  companyName: string;
  nextStep: string;
  caseLink: QueueCaseLink | null;
  returnTo: string;
  workTypeText: string;
  reference?: string | null;
  ownerLabel: string;
  ownerTeamName?: string | null;
  statusLabel: string;
  priority: number;
  slaState: "none" | "warning" | "breach" | "acknowledged";
  slaDueText: string;
  secondaryDueLabel?: string;
  secondaryDueText?: string | null;
  blockerSummary: string;
  blockerContent?: ReactNode;
  actions?: ReactNode;
}) {
  const signals: TriageSignals = triageSignals(item);
  return (
    <article
      role={asRow ? "row" : undefined}
      data-work-item-id={item.id}
      className={cn(
        "grid min-w-0 gap-4 px-4 py-4 text-sm transition-colors hover:bg-muted/20 md:grid-cols-2",
        actions
          ? "xl:grid-cols-[minmax(0,1.55fr)_minmax(0,0.8fr)_minmax(0,1.15fr)_minmax(0,0.9fr)_auto] xl:items-start"
          : "xl:grid-cols-[minmax(0,1.55fr)_minmax(0,0.8fr)_minmax(0,1.15fr)_minmax(0,0.9fr)] xl:items-start",
      )}
    >
      <div role={asRow ? "cell" : undefined} className="min-w-0">
        <p className="truncate text-xs font-medium text-muted-foreground">{companyName}</p>
        {caseLink ? (
          <Link
            to={caseLink.to}
            params={{ id: caseLink.id }}
            search={{ returnTo }}
            className="mt-1 inline-block font-semibold leading-5 text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          >
            {nextStep}
          </Link>
        ) : (
          <p className="mt-1 font-semibold leading-5">{nextStep}</p>
        )}
        <p className="mt-1 text-xs text-muted-foreground">
          {workTypeText}
          {reference ? ` · 案件 ${reference}` : ""}
        </p>
      </div>
      <div role={asRow ? "cell" : undefined} className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          負責同事
        </p>
        <p className="mt-1 truncate font-medium">{ownerLabel}</p>
        {ownerTeamName ? (
          <p className="mt-0.5 truncate text-xs text-muted-foreground">{ownerTeamName}</p>
        ) : null}
      </div>
      <div role={asRow ? "cell" : undefined} className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          阻礙事項
        </p>
        <div className="mt-1 min-w-0 leading-5">{blockerContent ?? blockerSummary}</div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground">
            {statusLabel}
          </span>
          <span className="text-[11px] tabular-nums text-muted-foreground">
            優先次序 {priority}
          </span>
        </div>
        <SecondarySignalChips item={item} signals={signals} />
      </div>
      <div role={asRow ? "cell" : undefined} className="min-w-0">
        <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          到期與 SLA
        </p>
        <div className="mt-1">
          <WorkQueueSlaPill state={slaState} />
        </div>
        <p className="mt-1.5 text-xs leading-5 text-muted-foreground">SLA：{slaDueText}</p>
        {secondaryDueText ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {secondaryDueLabel ?? "法定日"}：{secondaryDueText}
          </p>
        ) : null}
      </div>
      {actions ? (
        <div
          role={asRow ? "cell" : undefined}
          className="flex items-start gap-2 md:col-span-2 xl:col-span-1 xl:justify-end"
        >
          {actions}
        </div>
      ) : null}
    </article>
  );
}
