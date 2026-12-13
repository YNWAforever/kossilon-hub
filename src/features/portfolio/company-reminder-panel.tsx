import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  activateCompanyReminders,
  pauseCompanyReminders,
  previewCompanyReminders,
} from "./server-fns";
import type { ActivationPreview } from "./repository";
import { refreshReminderViews } from "./invalidate";

export function CompanyReminderPanel({
  companyId,
  active,
  canManage,
}: {
  companyId: string;
  active?: boolean | null;
  canManage: boolean;
}) {
  const client = useQueryClient();
  const [review, setReview] = useState<ActivationPreview>();
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function act(action: "preview" | "activate" | "pause") {
    if (pending || !canManage) return;
    setPending(true);
    setError("");
    setReview(undefined);
    setConfirmed(false);
    try {
      if (action === "preview") {
        const result = await previewCompanyReminders({ data: { companyId } });
        if (result.companyId !== companyId || result.active) throw new Error("Changed");
        setReview(result);
      } else {
        if (action === "activate") {
          if (!review || !confirmed || review.blocked || review.companyId !== companyId) return;
          await activateCompanyReminders({
            data: { companyId, token: review.token, confirmed: true },
          });
        } else await pauseCompanyReminders({ data: { companyId } });
        await refreshReminderViews(client);
      }
    } catch {
      setError(
        action === "pause"
          ? "未能確認暫停，請重新核對狀態。"
          : "資料可能已更新，請核對公司資料並重新預覽。",
      );
      await refreshReminderViews(client);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="space-y-3 rounded-md border bg-muted/30 p-3 text-sm" aria-busy={pending}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p aria-live="polite" className="font-medium">
            {active == null
              ? "暫時無法核實自動提醒狀態"
              : active
                ? "自動提醒已啟用"
                : "自動提醒已暫停"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            更改主要聯絡人會暫停提醒。已開始發送的電郵無法撤回。
          </p>
        </div>
        {canManage &&
          active != null &&
          (active ? (
            <Button size="sm" disabled={pending} onClick={() => void act("pause")}>
              暫停提醒
            </Button>
          ) : (
            <Button size="sm" disabled={pending} onClick={() => void act("preview")}>
              {review ? "重新預覽" : "預覽啟用"}
            </Button>
          ))}
      </div>
      {error && (
        <p role="alert" className="text-status-red-text">
          {error}
        </p>
      )}
      {canManage && active === false && review && review.companyId === companyId && (
        <div className="space-y-3 border-t pt-3 [overflow-wrap:anywhere]">
          <div>
            <p className="font-semibold">
              {review.companyName} · {review.businessDate}（香港）
            </p>
            <p className="mt-1">收件人 {review.recipient ?? "未設定"}</p>
          </div>
          {review.cancelled > 0 && (
            <p className="text-status-orange-text">
              過往暫停時共取消 {review.cancelled} 封提醒，啟用後不會補發。請核對發送紀錄並跟進。
            </p>
          )}
          {review.blocked ? (
            <p role="alert" className="text-status-orange-text">
              {review.blocked}
            </p>
          ) : (
            <>
              <p>
                下一輪符合條件的電郵 · 周年申報 {review.annual} 封 · 服務續期 {review.renewals} 封
              </p>
              {review.reviewCount > 0 && (
                <p className="text-status-orange-text">另有 {review.reviewCount} 項須人手覆核。</p>
              )}
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0 accent-primary"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                />
                已核對收件人，同意此公司現在及日後符合條件的提醒由系統定時發送。
              </label>
              <Button
                variant="primary"
                disabled={!confirmed || pending}
                onClick={() => void act("activate")}
              >
                啟用此公司提醒
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
