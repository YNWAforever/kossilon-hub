import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowRight, Building2, Check, CircleDot } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ActionLinkTarget, ActionUrgency } from "./action-model";
import { ActionLink } from "./action-link";

export type WorkspaceStepState = "done" | "current" | "upcoming";

export type WorkspaceStep = {
  label: string;
  state: WorkspaceStepState;
};

export type CompanyWorkspaceSection = {
  key: string;
  label: string;
  content: ReactNode;
};

export type CompanyNextStep = {
  title: string;
  description: string;
  dueLabel?: string;
  urgency?: ActionUrgency;
  steps: WorkspaceStep[];
  action?: { label: string; target: ActionLinkTarget };
};

const urgencyClass: Record<ActionUrgency, string> = {
  overdue: "bg-status-red-soft text-status-red-text",
  today: "bg-status-orange-soft text-status-orange-text",
  soon: "bg-status-yellow-soft text-status-yellow-text",
  normal: "bg-muted text-muted-foreground",
};

export function CompanyWorkspaceShell({
  title,
  crNumber,
  brNumber,
  statusLabel,
  ownerName,
  teamName,
  nextStep,
  headerActions,
  notice,
  sections,
  initialSection,
}: {
  title: string;
  crNumber: string;
  brNumber: string;
  statusLabel: string;
  ownerName: string;
  teamName: string;
  nextStep: CompanyNextStep;
  headerActions?: ReactNode;
  notice?: ReactNode;
  sections: CompanyWorkspaceSection[];
  initialSection?: string;
}) {
  const [activeKey, setActiveKey] = useState(initialSection ?? sections[0]?.key ?? "");
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const active = sections.find((section) => section.key === activeKey) ?? sections[0];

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
    setActiveKey(next.key);
    tabRefs.current[next.key]?.focus();
  }

  return (
    <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
      <PageHeader
        eyebrow="客戶工作台"
        title={title}
        subtitle={`CR ${crNumber} · BR ${brNumber}`}
        actions={headerActions}
      />
      {notice}

      <section className="flex flex-wrap items-start justify-between gap-3 border-y border-border py-3 text-sm">
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          <span>
            <span className="text-muted-foreground">狀態</span>{" "}
            <span className="font-medium">{statusLabel}</span>
          </span>
          <span>
            <span className="text-muted-foreground">負責同事</span>{" "}
            <span className="font-medium">{ownerName}</span>
          </span>
          <span>
            <span className="text-muted-foreground">團隊</span>{" "}
            <span className="font-medium">{teamName}</span>
          </span>
        </div>
      </section>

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
                  "rounded-full px-2.5 py-1 text-xs font-medium",
                  urgencyClass[nextStep.urgency ?? "normal"],
                )}
              >
                {nextStep.dueLabel}
              </span>
            ) : null}
            {nextStep.action ? (
              <Button asChild variant="primary" className="min-h-11">
                <ActionLink target={nextStep.action.target}>
                  {nextStep.action.label}
                  <ArrowRight aria-hidden="true" />
                </ActionLink>
              </Button>
            ) : null}
          </div>
        </div>

        <ol className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {nextStep.steps.map((step, index) => (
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
        aria-label="公司工作台分區"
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
              id={`company-section-${section.key}`}
              type="button"
              role="tab"
              variant={selected ? "primary" : "outline"}
              aria-selected={selected}
              aria-controls={`company-panel-${section.key}`}
              tabIndex={selected ? 0 : -1}
              onClick={() => setActiveKey(section.key)}
              onKeyDown={(event) => moveTab(event, index)}
              className="h-auto min-h-11 justify-center gap-2 px-3 py-2"
            >
              <Building2 aria-hidden="true" className="size-4 sm:hidden" />
              {section.label}
            </Button>
          );
        })}
      </div>

      {sections.map((section) =>
        section.key === active?.key ? (
          <div
            key={section.key}
            id={`company-panel-${section.key}`}
            role="tabpanel"
            aria-labelledby={`company-section-${section.key}`}
          >
            {section.content}
          </div>
        ) : (
          <div
            key={section.key}
            id={`company-panel-${section.key}`}
            role="tabpanel"
            aria-labelledby={`company-section-${section.key}`}
            hidden
          />
        ),
      )}
    </main>
  );
}
