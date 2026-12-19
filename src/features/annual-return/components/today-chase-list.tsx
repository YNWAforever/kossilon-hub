import { useQuery } from "@tanstack/react-query";
import { CircleAlert, Clock3, FileText, Mail, MessageCircle } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AuthenticatedActor } from "@/features/auth/types";
import { SKIP_REASON_LABEL } from "@/features/operations/reminder-labels";
import { getTodayReminderDecisions } from "@/features/operations/today-reminders-server";
import type { TodayDecision } from "@/features/operations/today-reminders";
import { dailyReturnPath, type DailyViewSearch } from "../daily-view-state";
import type { OutstandingDocument, WorkViewRow } from "../work-views";
import type { ActionItem } from "@/features/workspace/action-model";
import { ActionCard } from "@/features/workspace/action-home";

function documentName(item: OutstandingDocument) {
  return item.status === "Rejected" ? `已退回 ${item.label}` : `欠缺${item.label}`;
}

function Evidence({ row }: { row: WorkViewRow }) {
  const [first, ...rest] = row.evidence ?? [];
  // Preserve the existing disclosure if a page from an older build is still open.
  if (!first)
    return (
      <details>
        <summary className="min-h-11 cursor-pointer py-3">查看阻礙事項</summary>
        <p className="break-words">{row.blocker}</p>
      </details>
    );
  return (
    <div className="flex min-w-0 items-start gap-2">
      <FileText aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p>{documentName(first)}</p>
        {rest.length > 0 && (
          <details>
            <summary className="min-h-11 cursor-pointer py-3 text-xs font-medium text-primary">
              另有 {rest.length} 項
            </summary>
            <ul className="space-y-1 text-muted-foreground">
              {rest.map((item, index) => (
                <li key={index}>{documentName(item)}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  );
}

function reminderLabel(decision: TodayDecision | undefined) {
  switch (decision?.status) {
    case "eligible":
      return decision.channel === "email"
        ? { icon: Mail, text: "符合電郵提醒條件", tone: "text-status-blue-text" }
        : { icon: MessageCircle, text: "符合 WhatsApp 提醒條件", tone: "text-status-blue-text" };
    case "skipped":
      return {
        icon: CircleAlert,
        text: SKIP_REASON_LABEL[decision.reason],
        tone: "text-status-orange-text",
      };
    case "requires_review":
      return {
        icon: CircleAlert,
        text: "文件已退回 · 需人手跟進",
        tone: "text-status-orange-text",
      };
    case "historical":
      return { icon: Clock3, text: "歷史匯入 · 不會自動提醒", tone: "text-muted-foreground" };
    case "none":
      return { icon: Clock3, text: "本次沒有自動提醒", tone: "text-muted-foreground" };
    default:
      return { icon: CircleAlert, text: "提醒狀態未能確認", tone: "text-muted-foreground" };
  }
}

export function TodayChaseList({
  actor,
  search,
  rows,
  pageKey,
}: {
  actor: AuthenticatedActor | null;
  search: DailyViewSearch;
  rows: WorkViewRow[];
  pageKey: string;
}) {
  const caseIds = rows.map((row) => row.caseId);
  const enabled = !!actor?.active && actor.role !== "Client" && caseIds.length > 0;
  const preview = useQuery({
    queryKey: ["annual-return", "today-reminders", actor, search, caseIds, pageKey],
    queryFn: ({ signal }) => getTodayReminderDecisions({ data: { caseIds, q: search.q }, signal }),
    enabled,
    retry: false,
    gcTime: 0,
    refetchOnMount: "always",
  });
  // A refetch or denial must never leave a previously eligible decision on screen.
  const decisions = new Map<string, TodayDecision>();
  if (enabled && preview.isSuccess && preview.fetchStatus === "idle") {
    for (const decision of preview.data) {
      const { caseId } = decision;
      decisions.set(caseId, decisions.has(caseId) ? { caseId, status: "unknown" } : decision);
    }
  }
  const missing = caseIds.some(
    (id) => !decisions.has(id) || decisions.get(id)?.status === "unknown",
  );

  return (
    <div className="space-y-3">
      {enabled && missing && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/30 px-4 py-2 text-sm"
          role="status"
        >
          {preview.isFetching ? (
            "正在核對提醒…"
          ) : (
            <>
              <span>部分提醒資料未能載入，仍可開啟案件。</span>
              <Button
                className="min-h-11"
                onClick={() => void preview.refetch({ cancelRefetch: false })}
              >
                重試提醒預覽
              </Button>
            </>
          )}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        {rows.map((row) => {
          const decision = decisions.get(row.caseId);
          const { icon: Icon, text, tone } = reminderLabel(decision);
          const item: ActionItem = {
            id: `annual:${row.caseId}`,
            companyId: row.companyId,
            companyName: row.companyName,
            workLabel: `${row.returnYear} 周年申報 · 等待文件`,
            nextStep: "向客戶跟進尚未提交的文件",
            reason: "先核對缺少或已退回的文件，再決定下一步。",
            dueLabel:
              row.daysRemaining < 0
                ? `已逾期 ${-row.daysRemaining} 日`
                : row.daysRemaining === 0
                  ? "今日到期"
                  : `尚餘 ${row.daysRemaining} 日`,
            urgency:
              row.daysRemaining < 0
                ? "overdue"
                : row.daysRemaining === 0
                  ? "today"
                  : row.daysRemaining <= 7
                    ? "soon"
                    : "normal",
            primaryLabel: "跟進文件",
            primaryTarget: {
              kind: "annual-return",
              id: row.caseId,
              returnTo: dailyReturnPath(search),
            },
            ...(row.companyId
              ? {
                  secondaryLabel: "公司檔案",
                  secondaryTarget: {
                    kind: "company" as const,
                    id: row.companyId,
                    returnTo: dailyReturnPath(search),
                  },
                }
              : {}),
            details: [
              { label: "負責同事", value: row.ownerName },
              { label: "申報到期日", value: row.filingDueDate },
            ],
          };
          return (
            <ActionCard
              key={row.caseId}
              item={item}
              extra={
                <>
                  <Evidence row={row} />
                  {!preview.isFetching ? (
                    <div className={`flex items-start gap-2 text-[13px] ${tone}`}>
                      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                      <span>
                        <span>{text}</span>
                        {decision?.status === "skipped" && " · 不會自動提醒"}
                      </span>
                    </div>
                  ) : null}
                </>
              }
            />
          );
        })}
      </div>
    </div>
  );
}
