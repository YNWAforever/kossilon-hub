import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CircleAlert, Clock3, FileText, Mail, MessageCircle, UserRound } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { AuthenticatedActor } from "@/features/auth/types";
import { SKIP_REASON_LABEL } from "@/features/operations/reminder-labels";
import { getTodayReminderDecisions } from "@/features/operations/today-reminders-server";
import type { TodayDecision } from "@/features/operations/today-reminders";
import { dailyReturnPath, type DailyViewSearch } from "../daily-view-state";
import type { OutstandingDocument, WorkViewRow } from "../work-views";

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
    <>
      {enabled && missing && (
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-4 py-2 text-sm"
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
      <ul aria-label="周年申報追件" className="divide-y">
        {rows.map((row) => {
          const decision = decisions.get(row.caseId);
          const { icon: Icon, text, tone } = reminderLabel(decision);
          const days = row.daysRemaining;
          return (
            <li
              key={row.caseId}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-3 p-4 text-sm lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1.6fr)_8rem_auto]"
            >
              <div className="min-w-0 [overflow-wrap:anywhere]">
                <p className="font-semibold">{row.companyName}</p>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
                  {row.returnYear} · {row.ownerName}
                </p>
              </div>
              <div className="col-start-2 row-start-1 text-right tabular-nums lg:col-start-3 lg:text-left">
                <p className={days < 0 ? "font-semibold text-status-red-text" : "font-medium"}>
                  {days < 0 ? `已逾期 ${-days} 日` : days === 0 ? "今日到期" : `尚餘 ${days} 日`}
                </p>
                <time dateTime={row.filingDueDate} className="text-xs text-muted-foreground">
                  {row.filingDueDate}
                </time>
              </div>
              <div className="col-span-2 min-w-0 space-y-1 lg:col-span-1 lg:col-start-2 lg:row-start-1">
                <Evidence row={row} />
                {!preview.isFetching && (
                  <div className={`flex items-start gap-2 text-[13px] ${tone}`}>
                    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span>
                      <span>{text}</span>
                      {decision?.status === "skipped" && " · 不會自動提醒"}
                    </span>
                  </div>
                )}
              </div>
              <Button
                asChild
                className="col-span-2 min-h-11 lg:col-span-1 lg:col-start-4 lg:row-start-1"
              >
                <Link
                  to="/annual-returns/$id"
                  params={{ id: row.caseId }}
                  search={{ returnTo: dailyReturnPath(search) }}
                >
                  開啟案件
                </Link>
              </Button>
            </li>
          );
        })}
      </ul>
    </>
  );
}
