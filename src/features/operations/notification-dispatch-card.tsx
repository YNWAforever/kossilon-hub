import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { userErrorMessage } from "@/lib/user-error-message";

import { Button } from "@/components/ui/button";
import { dispatchDueNotifications } from "@/features/notifications/runtime-dispatch";
import { formatHongKongTimestamp } from "@/features/whatsapp/conversations";

import { useRuntimeCapabilities } from "./use-runtime-capabilities";

/**
 * The only way a queued notification leaves this deployment today.
 *
 * The live scheduler's approved job set contains no dispatch pass, so a message
 * written to the outbox waits for an operator. That was deliberate for the
 * pilot but unstated: no control existed that could flush the queue, so
 * "operator triggered" described something that did not exist.
 *
 * Two facts are shown rather than hidden. With no channel configured nothing can
 * be delivered, so the button says why it is disabled instead of failing after
 * the click. And the dispatch pass settles messages too old to be worth sending
 * before it claims anything, so those are counted under their own label — a
 * quiet run and a purge must not look alike.
 */
export function NotificationDispatchCard(input: { canDispatch: boolean }) {
  // The capability report is a network read. Anyone who cannot dispatch has no
  // reason to cause it, and a page that has never fetched it must not start to
  // just because this panel exists -- an unmocked fetch here broke the
  // operations screen in its own interaction tests.
  if (!input.canDispatch) return null;
  return <DispatchPanel />;
}

function DispatchPanel() {
  const capability = useRuntimeCapabilities();
  const [lastRun, setLastRun] = useState<string | null>(null);
  const dispatch = useMutation({
    mutationFn: () => dispatchDueNotifications({ data: {} }),
    onSuccess: () => setLastRun(new Date().toISOString()),
  });

  const channels = [
    capability.configured.email === true ? "電郵" : null,
    capability.configured.whatsapp === true ? "WhatsApp" : null,
  ].filter(Boolean);
  const summary = dispatch.data;
  // Present once the staleness guard is deployed; read defensively so this screen
  // does not depend on the order the two changes land in.
  const staleSuperseded =
    (summary as { staleSuperseded?: number } | undefined)?.staleSuperseded ?? 0;

  return (
    <section className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b p-4">
        <h2 className="text-base font-semibold">通知派送</h2>
        <Button
          type="button"
          onClick={() => dispatch.mutate()}
          disabled={!capability.loaded || channels.length === 0 || dispatch.isPending}
        >
          {dispatch.isPending ? "派送中…" : "派送待處理通知"}
        </Button>
      </div>
      <div className="space-y-2 p-4 text-sm">
        {!capability.loaded ? (
          <p role="status" className="text-muted-foreground">
            正在讀取頻道設定。
          </p>
        ) : channels.length === 0 ? (
          <p role="status" className="text-status-yellow-text">
            未設定通知頻道，派送無法送出任何訊息。
          </p>
        ) : (
          <p className="text-muted-foreground">頻道：{channels.join("、")}</p>
        )}

        {lastRun ? (
          <p className="text-muted-foreground">上次派送：{formatHongKongTimestamp(lastRun)}</p>
        ) : null}

        {dispatch.isError ? (
          <p role="alert" className="text-status-red-text">
            派送失敗：{userErrorMessage(dispatch.error, "未知錯誤")}
          </p>
        ) : null}

        {summary ? (
          <dl className="grid grid-cols-3 gap-x-4 gap-y-1 tabular-nums">
            <div>
              <dt className="text-muted-foreground">領取</dt>
              <dd>{summary.claimed}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">送出</dt>
              <dd>{summary.sent}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">重試</dt>
              <dd>{summary.retried}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">失敗</dt>
              <dd>{summary.permanentlyFailed}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">過舊略過</dt>
              <dd>{staleSuperseded}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">送出未記錄</dt>
              <dd>{summary.sentButUnrecorded}</dd>
            </div>
          </dl>
        ) : null}

        {summary && summary.claimed === 0 && staleSuperseded === 0 ? (
          <p className="text-muted-foreground">沒有待派送的通知。</p>
        ) : null}
      </div>
    </section>
  );
}
