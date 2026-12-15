import { useMutation } from "@tanstack/react-query";
import { CircleAlert, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { formatHongKongTimestamp } from "@/features/whatsapp/conversations";
import type { TrustAssessment, TrustLevel } from "./controls";
import type { PauseAllCompanyRemindersResult, ReminderSafetySnapshot } from "./reminders";
import { pauseAllCompanyReminders } from "./server-fns";

const LEVEL_LABEL: Record<TrustLevel, string> = {
  healthy: "控制正常",
  warning: "控制需跟進",
  critical: "控制即時風險",
  unknown: "控制未知",
};

const LEVEL_TONE: Record<TrustLevel, string> = {
  healthy: "bg-status-green-soft text-status-green-text",
  warning: "bg-status-yellow-soft text-status-yellow-text",
  critical: "bg-status-red-soft text-status-red-text",
  unknown: "bg-status-yellow-soft text-status-yellow-text",
};

function LevelBadge({ level }: { level: TrustLevel }) {
  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${LEVEL_TONE[level]}`}>
      {LEVEL_LABEL[level]}
    </span>
  );
}

export function TrustCentrePanel(input: {
  trust: TrustAssessment;
  reminderSafety: ReminderSafetySnapshot | null;
  canPauseAll: boolean;
  onChanged: () => void;
}) {
  const { trust } = input;
  const OverallIcon = trust.level === "healthy" ? ShieldCheck : ShieldAlert;
  return (
    <section aria-labelledby="trust-controls-title" className="rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="trust-controls-title" className="flex items-center gap-2 text-base font-semibold">
            <OverallIcon className="size-5" aria-hidden="true" />
            信任控制與即時警報
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            即時核對結構、排程、租約、隊列與備份還原。缺少證據會顯示為未知。
          </p>
        </div>
        <LevelBadge level={trust.level} />
      </div>
      <p className="mt-3 text-sm font-medium">{trust.summary}</p>

      {trust.alerts.length > 0 ? (
        <div className="mt-4 space-y-2">
          <h3 className="text-sm font-semibold">需要跟進的警報</h3>
          <ul aria-label="需要跟進的警報" className="space-y-2">
            {trust.alerts.map((entry) => (
              <li
                key={entry.id}
                className={`rounded-md px-3 py-2 text-sm ${
                  entry.severity === "critical"
                    ? "bg-status-red-soft text-status-red-text"
                    : "bg-status-yellow-soft text-status-yellow-text"
                }`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
                  <span className="font-medium">
                    {entry.severity === "critical" ? "嚴重" : "警告"} · {entry.title}
                  </span>
                </div>
                <p className="mt-1">{entry.summary}</p>
                <p className="mt-1">
                  負責人：{entry.owner} · 下一步：{entry.nextAction}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">目前沒有需要升級的警報。</p>
      )}

      <div className="mt-4 rounded-md border">
        <h3 className="border-b px-3 py-2 text-sm font-semibold">各項控制檢查</h3>
        <ul className="divide-y">
          {trust.controls.map((entry) => (
            <li key={entry.id} className="px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{entry.label}</span>
                <LevelBadge level={entry.level} />
              </div>
              <p className="mt-1">{entry.summary}</p>
              {entry.observedAt && ["backup", "restore", "storage"].includes(entry.id) ? (
                <p className="text-muted-foreground">
                  最近核對（香港時間）{" "}
                  <time dateTime={entry.observedAt}>
                    {formatHongKongTimestamp(entry.observedAt)}
                  </time>
                </p>
              ) : null}
              <p className="mt-1 text-muted-foreground">
                負責人：{entry.owner}
                {entry.nextAction ? ` · 下一步：${entry.nextAction}` : ""}
              </p>
            </li>
          ))}
        </ul>
      </div>

      <ReminderSafetyCard
        safety={input.reminderSafety}
        canPauseAll={input.canPauseAll}
        onChanged={input.onChanged}
      />
    </section>
  );
}

function ReminderSafetyCard(input: {
  safety: ReminderSafetySnapshot | null;
  canPauseAll: boolean;
  onChanged: () => void;
}) {
  return (
    <div className="mt-4 rounded-md border p-3">
      <h3 className="text-sm font-semibold">公司自動提醒：緊急暫停控制</h3>
      <p className="mt-1 text-sm text-muted-foreground">
        只影響公司自動提醒。已交給傳送供應商或已開始傳送的訊息可能已送出，不能靠暫停撤回。此控制不會發送任何訊息或改動主要聯絡人。
      </p>
      {input.safety ? (
        <dl className="mt-3 grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-muted-foreground">已啟用自動提醒的公司</dt>
            <dd className="text-lg font-semibold tabular-nums">{input.safety.activeCompanies}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">等待而未開始的提醒</dt>
            <dd className="text-lg font-semibold tabular-nums">
              {input.safety.queuedUnstartedReminders}
            </dd>
          </div>
          <div>
            <dt className="text-muted-foreground">可能已開始、不能撤回的提醒</dt>
            <dd className="text-lg font-semibold tabular-nums">{input.safety.inFlightReminders}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">已由暫停取消的提醒</dt>
            <dd className="text-lg font-semibold tabular-nums">{input.safety.cancelledByPause}</dd>
          </div>
        </dl>
      ) : (
        <p role="status" className="mt-3 text-sm text-status-yellow-text">
          未能讀取公司提醒安全數量。未知不代表零；緊急暫停仍會由資料庫內的現行啟用狀態執行。
        </p>
      )}
      {input.canPauseAll ? (
        <ActivePauseControl onChanged={input.onChanged} />
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">只有有效管理員可執行全域緊急暫停。</p>
      )}
    </div>
  );
}

function ActivePauseControl(input: { onChanged: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const pause = useMutation<PauseAllCompanyRemindersResult, Error, void>({
    mutationFn: () => pauseAllCompanyReminders({ data: { confirm: "pause-all" } }),
    retry: false,
    onSuccess: () => {
      setConfirming(false);
      input.onChanged();
    },
  });

  if (!confirming) {
    return (
      <div className="mt-3 space-y-2">
        <Button
          type="button"
          variant="destructive"
          onClick={() => {
            pause.reset();
            setConfirming(true);
          }}
        >
          緊急暫停所有公司提醒
        </Button>
        {pause.data ? <PauseOutcome result={pause.data} /> : null}
      </div>
    );
  }

  return (
    <div
      role="alertdialog"
      aria-labelledby="pause-all-title"
      aria-describedby="pause-all-detail"
      className="mt-3 space-y-3 rounded-md border border-destructive/40 bg-status-red-soft p-3 text-sm text-status-red-text"
    >
      <h4 id="pause-all-title" className="font-semibold">
        確認全域緊急暫停？
      </h4>
      <p id="pause-all-detail">
        這會暫停資料庫內所有公司自動提醒，取消尚未交給傳送供應商的排程提醒，並逐間公司寫入時間線。已開始傳送的訊息不能撤回。請確認需要停止所有公司自動提醒後才繼續。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="destructive"
          disabled={pause.isPending}
          onClick={() => pause.mutate()}
        >
          {pause.isPending ? "正在暫停…" : "確認暫停所有公司提醒"}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pause.isPending}
          onClick={() => {
            setConfirming(false);
            pause.reset();
          }}
        >
          取消
        </Button>
      </div>
      {pause.isError ? (
        <p role="alert">暫停操作未能確認。請重新載入，核對公司提醒狀態及人工跟進。</p>
      ) : null}
    </div>
  );
}

function PauseOutcome({ result }: { result: PauseAllCompanyRemindersResult }) {
  return (
    <p role="status" className="text-sm text-status-green-text">
      已暫停 {result.pausedCompanies} 間公司，取消 {result.cancelledQueuedReminders} 項未開始提醒。
      {result.inFlightRemindersNotCancelled > 0
        ? `另有 ${result.inFlightRemindersNotCancelled} 項可能已開始傳送，不能撤回，請人工跟進。`
        : "沒有可能已開始傳送的提醒。"}
    </p>
  );
}
