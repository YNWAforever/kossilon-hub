import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Building2, Clock3 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { cn } from "@/lib/utils";
import type { ActionGroupKey, ActionGroupModel, ActionItem, ActionUrgency } from "./action-model";
import { ActionLink } from "./action-link";

const urgencyClass: Record<ActionUrgency, string> = {
  overdue: "bg-status-red-soft text-status-red-text",
  today: "bg-status-orange-soft text-status-orange-text",
  soon: "bg-status-yellow-soft text-status-yellow-text",
  normal: "bg-muted text-muted-foreground",
};

export function ActionCard({ item, extra }: { item: ActionItem; extra?: ReactNode }) {
  return (
    <article
      className="flex h-full min-w-0 flex-col rounded-xl border bg-card p-4 shadow-sm"
      aria-label={`${item.companyName}：${item.workLabel}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {item.workLabel}
          </p>
          <h3 className="mt-1 break-words font-display text-lg font-semibold leading-tight">
            {item.companyName}
          </h3>
        </div>
        {item.dueLabel ? (
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
              urgencyClass[item.urgency ?? "normal"],
            )}
          >
            <Clock3 aria-hidden="true" className="size-3.5" />
            {item.dueLabel}
          </span>
        ) : null}
      </div>

      <p className="mt-4 text-sm font-medium text-foreground">{item.nextStep}</p>
      <p className="mt-1 break-words text-sm text-muted-foreground">{item.reason}</p>
      {extra ? <div className="mt-3 space-y-2 text-sm">{extra}</div> : null}

      {item.details && item.details.length > 0 ? (
        <details className="mt-3 text-sm">
          <summary className="flex min-h-11 cursor-pointer list-none items-center text-xs font-medium text-primary">
            <span className="underline-offset-4 hover:underline">查看詳情</span>
          </summary>
          <dl className="mt-1 grid gap-2 rounded-lg bg-muted/40 p-3 text-xs sm:grid-cols-2">
            {item.details.map((detail) => (
              <div key={`${detail.label}:${detail.value}`}>
                <dt className="text-muted-foreground">{detail.label}</dt>
                <dd className="break-words font-medium text-foreground">{detail.value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : null}

      <div className="mt-auto flex flex-wrap items-center gap-2 pt-4">
        <Button asChild variant="primary" className="min-h-11">
          <ActionLink target={item.primaryTarget}>
            {item.primaryLabel}
            <ArrowRight aria-hidden="true" />
          </ActionLink>
        </Button>
        {item.secondaryTarget && item.secondaryLabel ? (
          <ActionLink
            target={item.secondaryTarget}
            className="inline-flex min-h-11 items-center gap-1.5 px-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            <Building2 aria-hidden="true" className="size-4" />
            {item.secondaryLabel}
          </ActionLink>
        ) : null}
      </div>
    </article>
  );
}

export function ActionGrid({ items }: { items: readonly ActionItem[] }) {
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {items.map((item) => (
        <ActionCard key={item.id} item={item} />
      ))}
    </div>
  );
}

export function ActionHome({
  eyebrow = "主頁",
  title,
  subtitle,
  notice,
  groups,
  activeGroup,
  onGroupChange,
  advancedTools,
  renderGroupContent,
}: {
  eyebrow?: string;
  title: string;
  subtitle?: string;
  notice?: ReactNode;
  groups: ActionGroupModel[];
  activeGroup: ActionGroupKey;
  onGroupChange: (key: ActionGroupKey) => void;
  advancedTools?: ReactNode;
  renderGroupContent?: (group: ActionGroupModel) => ReactNode;
}) {
  const tabRefs = useRef<Partial<Record<ActionGroupKey, HTMLButtonElement | null>>>({});
  const active = groups.find((group) => group.key === activeGroup) ?? groups[0];

  function moveGroup(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(event.key)) return;
    event.preventDefault();
    const nextIndex =
      event.key === "ArrowRight"
        ? (index + 1) % groups.length
        : event.key === "ArrowLeft"
          ? (index - 1 + groups.length) % groups.length
          : event.key === "Home"
            ? 0
            : groups.length - 1;
    const next = groups[nextIndex]!;
    onGroupChange(next.key);
    tabRefs.current[next.key]?.focus();
  }

  return (
    <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
      <PageHeader eyebrow={eyebrow} title={title} subtitle={subtitle} />
      {notice}

      {advancedTools ? (
        <details className="rounded-lg border bg-card">
          <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">
            搜尋及更多選項
          </summary>
          <div className="border-t p-4">{advancedTools}</div>
        </details>
      ) : null}

      <div
        role="tablist"
        aria-label="工作分類"
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
      >
        {groups.map((group, index) => {
          const selected = group.key === active?.key;
          return (
            <Button
              key={group.key}
              ref={(node) => {
                tabRefs.current[group.key] = node;
              }}
              id={`action-group-${group.key}`}
              type="button"
              role="tab"
              variant={selected ? "primary" : "outline"}
              aria-selected={selected}
              aria-controls={`action-panel-${group.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => onGroupChange(group.key)}
              onKeyDown={(event) => moveGroup(event, index)}
              className="h-auto min-h-11 justify-center px-3 py-2"
            >
              {group.label}
            </Button>
          );
        })}
      </div>

      {/* All panels exist so every tab's aria-controls resolves. Only the active
          panel mounts its content, matching the focused-screen behaviour. */}
      {groups.map((group) =>
        group.key === active?.key ? (
          <section
            key={group.key}
            id={`action-panel-${group.key}`}
            role="tabpanel"
            aria-labelledby={`action-group-${group.key}`}
            className="space-y-4"
          >
            <div>
              <h2 className="font-display text-lg font-semibold">{group.label}</h2>
              <p className="mt-1 text-sm text-muted-foreground">{group.description}</p>
            </div>

            {group.loading ? (
              <p role="status" className="rounded-lg border bg-card p-4 text-sm">
                正在整理下一步工作…
              </p>
            ) : group.error ? (
              <div role="alert" className="rounded-lg border bg-card p-4 text-sm">
                <p>暫時未能載入這個分類的工作。現有清單不可視為完整。</p>
                {group.onRetry ? (
                  <Button className="mt-3 min-h-11" onClick={group.onRetry}>
                    重新載入
                  </Button>
                ) : null}
              </div>
            ) : group.items.length === 0 && !renderGroupContent ? (
              <p className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
                {group.emptyMessage}
              </p>
            ) : renderGroupContent ? (
              renderGroupContent(group)
            ) : (
              <ActionGrid items={group.items} />
            )}
          </section>
        ) : (
          <div
            key={group.key}
            id={`action-panel-${group.key}`}
            role="tabpanel"
            aria-labelledby={`action-group-${group.key}`}
            hidden
          />
        ),
      )}
    </main>
  );
}
