import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Check, CircleDot, Clock3 } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ActionUrgency } from "./action-model";
import { InternalLink } from "@/components/internal-link";
import { returnLabel } from "@/features/workspace/return-label";

export type CaseWorkspaceStepState = "done" | "current" | "upcoming";
export type CaseWorkspaceStep = {
  label: string;
  state: CaseWorkspaceStepState;
};

export type CaseWorkspaceSection = {
  key: string;
  label: string;
  content: ReactNode;
};

export type CaseNextStep = {
  title: string;
  description: ReactNode;
  dueLabel?: string;
  urgency?: ActionUrgency;
  action?: ReactNode;
  actionPanel?: ReactNode;
};

export type CaseGuidanceKind = "none" | "checklist" | "advance" | "complete";

const urgencyClass: Record<ActionUrgency, string> = {
  overdue: "bg-status-red-soft text-status-red-text",
  today: "bg-status-orange-soft text-status-orange-text",
  soon: "bg-status-yellow-soft text-status-yellow-text",
  normal: "bg-muted text-muted-foreground",
};

export function CaseMetaItem({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="text-muted-foreground">{label}</span>
      <span className="min-w-0 break-words font-medium text-foreground">{children}</span>
    </div>
  );
}

export function CaseNextActionToggle({
  open,
  onToggle,
  label = "處理下一步",
}: {
  open: boolean;
  onToggle: () => void;
  label?: string;
}) {
  return (
    <Button
      type="button"
      variant="primary"
      className="min-h-11"
      aria-expanded={open}
      aria-controls="case-next-action"
      onClick={onToggle}
    >
      {open ? "收起下一步" : label}
      <ArrowRight aria-hidden="true" className={cn("transition-transform", open && "rotate-90")} />
    </Button>
  );
}

export function CaseInlineActionPanel({
  title,
  description,
  onClose,
  children,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <section
      id="case-next-action"
      aria-label="下一步操作"
      className="mt-4 rounded-lg border border-border bg-background p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-base font-semibold">{title}</h3>
          {description ? <p className="mt-1 text-sm text-muted-foreground">{description}</p> : null}
        </div>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          收起
        </Button>
      </div>
      <div className="mt-4 space-y-3">{children}</div>
    </section>
  );
}

export function CaseWorkspaceShell({
  eyebrow = "工作",
  title,
  subtitle,
  backHref,
  backLabel,
  headerActions,
  notice,
  meta,
  steps,
  nextStep,
  sections,
  initialSection,
  activeSection,
  onActiveSectionChange,
  sectionsLabel = "案件分區",
}: {
  eyebrow?: string;
  title: string;
  subtitle?: ReactNode;
  backHref: string;
  backLabel?: string;
  headerActions?: ReactNode;
  notice?: ReactNode;
  meta?: ReactNode;
  steps: readonly CaseWorkspaceStep[];
  nextStep: CaseNextStep;
  sections: readonly CaseWorkspaceSection[];
  initialSection?: string;
  activeSection?: string;
  onActiveSectionChange?: (key: string) => void;
  sectionsLabel?: string;
}) {
  const [internalActive, setInternalActive] = useState(initialSection ?? sections[0]?.key ?? "");
  const activeKey = activeSection ?? internalActive;
  const active = sections.find((section) => section.key === activeKey) ?? sections[0];
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  function selectSection(key: string) {
    if (activeSection === undefined) setInternalActive(key);
    onActiveSectionChange?.(key);
  }

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (!["ArrowRight", "ArrowLeft", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const nextIndex =
      event.key === "ArrowRight"
        ? (index + 1) % sections.length
        : event.key === "ArrowLeft"
          ? (index - 1 + sections.length) % sections.length
          : event.key === "Home"
            ? 0
            : sections.length - 1;
    const next = sections[nextIndex]!;
    selectSection(next.key);
    tabRefs.current[next.key]?.focus();
  }

  return (
    <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
      <PageHeader
        eyebrow={eyebrow}
        title={title}
        subtitle={subtitle}
        actions={
          <>
            <Button asChild variant="outline" className="min-h-11">
              <InternalLink href={backHref}>
                {backLabel ?? returnLabel(backHref, "返回工作")}
              </InternalLink>
            </Button>
            {headerActions}
          </>
        }
      />
      {notice}

      {meta ? (
        <section
          aria-label="案件摘要"
          className="flex flex-wrap items-center gap-x-6 gap-y-2 border-y border-border py-3 text-sm"
        >
          {meta}
        </section>
      ) : null}

      <section
        aria-label="下一步"
        className="rounded-xl border border-primary/20 bg-primary/[0.04] p-4 md:p-5"
      >
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-primary">
              <CircleDot aria-hidden="true" className="size-4" />
              下一步
            </p>
            <h2 className="mt-2 break-words font-display text-xl font-semibold">
              {nextStep.title}
            </h2>
            <p className="mt-1 max-w-3xl text-sm text-muted-foreground">{nextStep.description}</p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {nextStep.dueLabel ? (
              <span
                className={cn(
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
                  urgencyClass[nextStep.urgency ?? "normal"],
                )}
              >
                <Clock3 aria-hidden="true" className="size-3.5" />
                {nextStep.dueLabel}
              </span>
            ) : null}
            {nextStep.action}
          </div>
        </div>

        {nextStep.actionPanel ?? <div id="case-next-action" hidden />}

        <ol className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {steps.map((step, index) => (
            <li
              key={step.label}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-lg border px-3 py-2 text-sm",
                step.state === "current" &&
                  "border-primary/40 bg-background font-medium text-foreground",
                step.state === "done" && "bg-background/70 text-muted-foreground",
                step.state === "upcoming" && "border-dashed text-muted-foreground",
              )}
            >
              <span
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                  step.state === "done" && "bg-status-green-soft text-status-green-text",
                  step.state === "current" && "bg-primary text-primary-foreground",
                  step.state === "upcoming" && "bg-muted text-muted-foreground",
                )}
              >
                {step.state === "done" ? (
                  <Check aria-hidden="true" className="size-3.5" />
                ) : (
                  index + 1
                )}
              </span>
              {step.label}
            </li>
          ))}
        </ol>
      </section>

      <div
        role="tablist"
        aria-label={sectionsLabel}
        className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap"
      >
        {sections.map((section, index) => {
          const selected = section.key === active?.key;
          return (
            <Button
              key={section.key}
              ref={(node) => {
                tabRefs.current[section.key] = node;
              }}
              id={`case-section-${section.key}`}
              type="button"
              role="tab"
              variant={selected ? "primary" : "outline"}
              aria-selected={selected}
              aria-controls={`case-panel-${section.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => selectSection(section.key)}
              onKeyDown={(event) => moveTab(event, index)}
              className="h-auto min-h-11 justify-center px-3 py-2"
            >
              {section.label}
            </Button>
          );
        })}
      </div>

      {sections.map((section) =>
        section.key === active?.key ? (
          <div
            key={section.key}
            id={`case-panel-${section.key}`}
            role="tabpanel"
            aria-labelledby={`case-section-${section.key}`}
            className="space-y-4"
          >
            {section.content}
          </div>
        ) : (
          <div
            key={section.key}
            id={`case-panel-${section.key}`}
            role="tabpanel"
            aria-labelledby={`case-section-${section.key}`}
            hidden
          />
        ),
      )}
    </main>
  );
}
