import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { currentDataMode, type DataMode } from "@/features/runtime/data-mode";
import { reminderMilestoneLabel } from "@/lib/reminder-cadence";

import type {
  ReminderPreview,
  ReminderPreviewRow,
  ReminderPreviewSkipReason,
  ReminderPreviewStatus,
} from "./reminder-preview";
import { getReminderPreview } from "./server-fns";

/**
 * Read-only preview of the reminder borrow the sweeps would draw next tick.
 *
 * The operations screen already says whether the scheduler runs; this says what
 * it would decide, because the first useful fact after months without a sweep is
 * not a number of candidates but which of them would silently skip. A missing
 * contact is data, so it is also the one thing the screen is allowed to link to.
 *
 * The panel never sends and never awards eligibility: `legacy_hold` and an
 * exhausted cadence are shown as staff work, and the count of what would be
 * queued is kept separate from what was already queued.
 */

const SKIP_REASON_LABEL: Record<ReminderPreviewSkipReason, string> = {
  no_primary_contact: "沒有主要聯絡人",
  unreachable_primary_contact: "主要聯絡人沒有電話或電郵",
  no_configured_channel: "未設定通知頻道",
  no_portal_origin: "未設定客戶網站網址",
};

const KIND_LABEL: Record<ReminderPreviewRow["kind"], string> = {
  annual_return: "周年申報",
  service_subscription: "服務續期",
};

const STATUS_LABEL: Record<ReminderPreviewStatus, string> = {
  eligible: "可發送",
  skipped: "不會發送",
  requires_review: "需人手處理",
};

export function ReminderPreviewPanel({ dataMode = currentDataMode() }: { dataMode?: DataMode }) {
  const query = useQuery({
    queryKey: ["operations", "reminder-preview"],
    queryFn: () => getReminderPreview(),
    // Demo mode has no database, and the operations route already replaces this
    // screen with a demo notice; guarding here keeps the panel inert anywhere
    // else it is later mounted.
    enabled: dataMode === "production",
    retry: false,
  });

  if (dataMode !== "production") return null;

  if (query.isLoading) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在讀取提醒預覽…
      </p>
    );
  }

  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm text-status-red-text">
        無法讀取提醒預覽；未知並不等於沒有提醒。
      </p>
    );
  }

  return <ReminderPreviewCard preview={query.data} />;
}

export function ReminderPreviewCard({ preview }: { preview: ReminderPreview }) {
  const actionable = preview.rows.filter((row) => row.status !== "eligible");
  const eligible = preview.rows.filter((row) => row.status === "eligible");

  return (
    <section className="rounded-lg border bg-card">
      <div className="border-b p-4">
        <h2 className="text-base font-semibold">提醒預覽</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          唯讀；顯示下一次自動提醒會處理的個案，不會派送任何訊息。
        </p>
      </div>

      <div className="space-y-4 p-4">
        <dl className="grid grid-cols-3 gap-x-4 text-sm tabular-nums">
          <div>
            <dt className="text-muted-foreground">可發送</dt>
            <dd data-testid="reminder-preview-eligible">{preview.counts.eligible}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">不會發送</dt>
            <dd data-testid="reminder-preview-skipped">{preview.counts.skipped}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground">需人手處理</dt>
            <dd data-testid="reminder-preview-review">{preview.counts.requiresReview}</dd>
          </div>
        </dl>

        {preview.counts.total === 0 ? (
          <p className="text-sm text-muted-foreground">目前沒有到期的自動提醒。</p>
        ) : null}

        {preview.truncated.annual || preview.truncated.subscriptions ? (
          <p role="status" className="text-sm text-status-yellow-text">
            已達讀取上限；以上數字只計入已讀取的個案，不是全部。
          </p>
        ) : null}

        {actionable.length > 0 ? (
          <PreviewTable
            title="需要處理"
            rows={actionable}
            showDecision
            emptyMessage="沒有需要處理的提醒。"
          />
        ) : null}

        {eligible.length > 0 ? (
          <PreviewTable title="可發送" rows={eligible} showDecision={false} />
        ) : null}
      </div>
    </section>
  );
}

function PreviewTable(input: {
  title: string;
  rows: ReminderPreviewRow[];
  showDecision: boolean;
  emptyMessage?: string;
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-semibold">{input.title}</h3>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" className="px-2 py-1 font-medium">
                公司
              </th>
              <th scope="col" className="px-2 py-1 font-medium">
                項目
              </th>
              <th scope="col" className="px-2 py-1 font-medium">
                到期／續期日
              </th>
              {input.showDecision ? (
                <th scope="col" className="px-2 py-1 font-medium">
                  情況
                </th>
              ) : null}
              {input.showDecision ? (
                <th scope="col" className="px-2 py-1 font-medium">
                  修正
                </th>
              ) : (
                <th scope="col" className="px-2 py-1 font-medium">
                  頻道
                </th>
              )}
            </tr>
          </thead>
          <tbody className="divide-y">
            {input.rows.map((row) => (
              <tr key={`${row.kind}:${row.referenceId}:${row.milestone}`}>
                <td className="px-2 py-2">{row.companyName}</td>
                <td className="px-2 py-2 text-muted-foreground">
                  {KIND_LABEL[row.kind]} · {reminderMilestoneLabel(row.milestone)}
                </td>
                <td className="px-2 py-2 tabular-nums">{row.dueDate}</td>
                {input.showDecision ? (
                  <>
                    <td className="px-2 py-2">
                      <DecisionLabel row={row} />
                    </td>
                    <td className="px-2 py-2">
                      <ReviewLink row={row} />
                    </td>
                  </>
                ) : (
                  <td className="px-2 py-2">{row.channel === "whatsapp" ? "WhatsApp" : "電郵"}</td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {input.rows.length === 0 && input.emptyMessage ? (
        <p className="text-sm text-muted-foreground">{input.emptyMessage}</p>
      ) : null}
    </div>
  );
}

function DecisionLabel({ row }: { row: ReminderPreviewRow }) {
  if (row.status === "skipped" && row.reason) return <>{SKIP_REASON_LABEL[row.reason]}</>;
  if (row.review === "legacy_hold") return <>舊有續期紀錄待核對</>;
  if (row.review === "rejected_document") return <>文件已退回，追發週期已用完</>;
  return <>{STATUS_LABEL[row.status]}</>;
}

function ReviewLink({ row }: { row: ReminderPreviewRow }) {
  if (row.reviewTarget === "contacts") {
    return (
      <Link
        to="/clients/$id"
        params={{ id: row.companyId }}
        hash="contacts"
        className="font-medium text-primary hover:underline"
      >
        到聯絡人
      </Link>
    );
  }
  if (row.reviewTarget === "service-subscriptions") {
    return (
      <Link
        to="/clients/$id"
        params={{ id: row.companyId }}
        hash="service-subscriptions"
        className="font-medium text-primary hover:underline"
      >
        到服務續期
      </Link>
    );
  }
  if (row.reviewTarget === "annual-return-case") {
    return (
      <Link
        to="/annual-returns/$id"
        params={{ id: row.referenceId }}
        className="font-medium text-primary hover:underline"
      >
        開啟案件
      </Link>
    );
  }
  return <span className="text-muted-foreground">—</span>;
}
