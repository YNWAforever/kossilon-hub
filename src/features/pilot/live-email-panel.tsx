import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  changePilotLiveEmail,
  getPilotLiveEmailState,
  type LiveEmailActionResult,
} from "./live-email-server";
import type { LiveEmailApprovalView, LiveEmailMessageStatus } from "./live-email-repository";
import type { LiveEmailReadiness } from "./live-email";

const messageStatusLabels: Record<LiveEmailMessageStatus, string> = {
  sending: "送出中／待核對",
  accepted: "供應商已接受",
  delivered: "已送達",
  bounced: "退信，已抑制",
  complained: "投訴，已抑制",
  suppressed: "供應商抑制",
  failed: "供應商拒絕",
  uncertain: "結果未確定，不重試",
  cancelled: "送出前取消",
};
const approvalStateLabels: Record<LiveEmailApprovalView["state"], string> = {
  open: "可發送一次",
  consumed: "已使用",
  expired: "已過期",
  revoked: "已撤銷",
  inactive: "目前不可用",
};
const suppressionLabels = {
  bounce: "退信",
  complaint: "投訴",
  provider_suppressed: "供應商抑制",
} as const;
const readinessMessages: Record<
  Exclude<LiveEmailReadiness["reason"], "approved-internal-only">,
  string
> = {
  disabled: "未設定 KOSSILON_LIVE_EMAIL_STAGE=internal；內部實郵保持停用。",
  "invalid-config": "供應商憑證、寄件人、內部收件人或回覆地址未完整配置，內部實郵保持停用。",
  "profile-locked": "目前運作設定或緊急暫停不允許內部實郵。",
};

function clock(value: string) {
  return new Date(value).toLocaleString("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function resultMessage(result: LiveEmailActionResult): { text: string; attention: boolean } {
  if (!result.ok) {
    return {
      text: "未能完成。請核對內部地址、負責人、抑制名單、配額及暫停設定；沒有自動重試。",
      attention: true,
    };
  }
  switch (result.outcome) {
    case "approved":
      return { text: "已記錄內部測試批准，只限所選內部地址的一次發送。", attention: false };
    case "revoked":
      return { text: "已撤銷內部測試批准。", attention: false };
    case "not-found":
      return { text: "批准不存在或已撤銷。", attention: true };
    case "accepted":
      return {
        text: result.duplicate
          ? "此批准已有送出紀錄，沒有再次呼叫供應商。"
          : "供應商已接受內部測試郵件，回執已記錄。",
        attention: false,
      };
    case "delivered":
      return { text: "供應商確認內部測試郵件已送達。", attention: false };
    case "bounced":
    case "complained":
    case "suppressed":
      return { text: "供應商回報異常，地址已加入抑制名單。", attention: true };
    case "unavailable":
      return { text: "暫時未能取得供應商狀態，沒有變更紀錄。", attention: true };
    case "failed":
      return {
        text: "供應商拒絕發送，沒有自動重試。",
        attention: true,
      };
    case "uncertain":
      return {
        text: "發送結果未確定，此批准已鎖定，不會自動重試。",
        attention: true,
      };
    case "cancelled":
      return { text: "送出前檢查未通過，已取消，沒有呼叫供應商。", attention: true };
    case "duplicate":
      return {
        text: "此批准已有送出或保留紀錄，沒有再次呼叫供應商；請先核對狀態。",
        attention: true,
      };
  }
  return { text: "操作未完成；沒有自動重試。", attention: true };
}

export function PilotLiveEmailPanel() {
  const query = useQuery({
    queryKey: ["pilot", "live-email"],
    queryFn: () => getPilotLiveEmailState(),
    retry: false,
    refetchInterval: 30000,
  });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [attention, setAttention] = useState(false);

  if (query.isPending) {
    return (
      <p role="status" className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
        正在讀取內部實郵準備狀態…
      </p>
    );
  }
  if (!query.data) {
    return (
      <p role="status" className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
        內部實郵準備未部署、未開放，或只限已核實的預覽管理員。
      </p>
    );
  }
  const { state } = query.data;
  const { readiness, approval, messages, suppressions, quota, owners } = state;
  const ready = readiness.configured;

  async function run(data: Parameters<typeof changePilotLiveEmail>[0]["data"]) {
    if (pending) return;
    setPending(true);
    setMessage("");
    try {
      const result = await changePilotLiveEmail({ data });
      const presentation = resultMessage(result);
      setMessage(presentation.text);
      setAttention(presentation.attention);
    } catch {
      setMessage("未能完成操作；沒有自動重試。");
      setAttention(true);
    } finally {
      await query.refetch();
      setPending(false);
    }
  }

  async function approve(form: HTMLFormElement) {
    const entries = new FormData(form);
    const ownerUserId = String(entries.get("owner") ?? "");
    const recipient = String(entries.get("recipient") ?? "");
    const expiresInHours = Number(entries.get("hours"));
    if (!ownerUserId || !recipient) return;
    await run({ action: "approve", ownerUserId, recipient, expiresInHours });
  }

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4 text-sm" aria-label="內部實郵準備">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">內部實郵準備</h2>
          <p className="text-muted-foreground">
            只寄給部署時核准的內部地址。不使用客戶通知佇列、公司提醒、聯絡人或登入電郵。
          </p>
        </div>
        <span
          className={
            ready
              ? "rounded-full bg-status-yellow-soft px-2 py-0.5 text-xs text-status-yellow-text"
              : "rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
          }
        >
          {ready ? "保護預覽 · 只限內部" : "未啟用"}
        </span>
      </header>

      <dl className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">供應商</dt>
          <dd className="font-medium">Resend</dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">寄件人</dt>
          <dd className="font-medium break-all">{ready ? readiness.fromAddress : "未綁定"}</dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">回覆處理</dt>
          <dd className="font-medium break-all">
            {ready ? `${readiness.replyTo}（回覆只送到內部信箱）` : "未綁定"}
          </dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-xs text-muted-foreground">24 小時發送配額</dt>
          <dd className="font-medium">
            {quota.used} / {quota.limit} · 剩餘 {quota.remaining}
          </dd>
        </div>
      </dl>

      {ready ? (
        <p className="text-xs leading-5 text-muted-foreground">
          內部收件人：{readiness.recipients.join("、")}
        </p>
      ) : (
        <p className="rounded-md bg-muted p-3 text-xs leading-5">
          {readinessMessages[readiness.reason]}
          供應商金鑰與內部地址只由受保護的部署設定提供，請勿在此頁或聊天貼上。
        </p>
      )}

      {owners.length === 0 ? (
        <p className="rounded-md bg-muted p-3 text-xs leading-5">
          批准內部測試需要另一名有效職員擔任負責人。目前沒有符合條件的職員。
        </p>
      ) : null}

      {!ready && approval && !approval.revokedAt && !approval.consumedAt ? (
        <Button
          size="sm"
          variant="outline"
          disabled={pending}
          onClick={() => void run({ action: "revoke", id: approval.id })}
        >
          撤銷內部批准
        </Button>
      ) : null}

      {message ? (
        <p
          role={attention ? "alert" : "status"}
          className={
            attention
              ? "rounded-md bg-status-red-soft p-3 text-status-red-text"
              : "rounded-md bg-status-green-soft p-3 text-status-green-text"
          }
        >
          {message}
        </p>
      ) : null}

      {suppressions.length > 0 ? (
        <div role="alert" className="rounded-md bg-status-red-soft p-3 text-status-red-text">
          <p className="font-medium">已抑制的內部地址</p>
          <ul>
            {suppressions.map((item) => (
              <li key={item.email}>
                {item.email} · {suppressionLabels[item.reason]} · {clock(item.createdAt)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {ready ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-3">
            <h3 className="font-semibold">內部測試批准</h3>
            {approval ? (
              <div className="space-y-2 rounded-md border p-3">
                <p className="break-all font-medium">{approval.recipient}</p>
                <p>
                  {approvalStateLabels[approval.state]} · {approval.approver} 批准 ·{" "}
                  {approval.owner} 負責
                </p>
                <p className="text-xs text-muted-foreground">
                  {clock(approval.expiresAt)} 到期 · 每個批准只可送出一次
                </p>
                {approval.suppressed ? (
                  <p role="alert" className="text-status-red-text">
                    此地址已被抑制，不能發送。
                  </p>
                ) : null}
                <div className="flex flex-wrap gap-2">
                  {approval.canSend ? (
                    <Button
                      size="sm"
                      disabled={pending}
                      onClick={() => void run({ action: "send", id: approval.id })}
                    >
                      發送內部測試
                    </Button>
                  ) : null}
                  {!approval.revokedAt ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending}
                      onClick={() => void run({ action: "revoke", id: approval.id })}
                    >
                      撤銷內部批准
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-muted-foreground">尚未有內部測試批准。</p>
            )}
            {owners.length > 0 ? (
              <form
                className="space-y-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  void approve(event.currentTarget);
                }}
              >
                <label className="block">
                  內部收件人
                  <Select name="recipient" required defaultValue="">
                    <option value="" disabled>
                      選擇已核准內部地址
                    </option>
                    {readiness.recipients.map((recipient) => (
                      <option key={recipient} value={recipient}>
                        {recipient}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="block">
                  負責職員
                  <Select name="owner" required defaultValue="">
                    <option value="" disabled>
                      選擇另一名有效職員
                    </option>
                    {owners.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </Select>
                </label>
                <label className="block">
                  有效時數
                  <Input name="hours" type="number" min={1} max={24} defaultValue={1} required />
                </label>
                <Button type="submit" size="sm" variant="outline" disabled={pending}>
                  {approval && !approval.revokedAt ? "撤銷舊批准並批准內部測試" : "批准內部測試"}
                </Button>
              </form>
            ) : null}
          </div>

          <div className="space-y-3">
            <h3 className="font-semibold">最近內部測試回執</h3>
            {messages.length === 0 ? (
              <p className="text-muted-foreground">尚未送出內部實郵測試。</p>
            ) : (
              <ul className="space-y-2">
                {messages.map((item) => (
                  <li key={item.id} className="rounded-md border p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="break-all font-medium">{item.recipient}</span>
                      <strong>{messageStatusLabels[item.status]}</strong>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                      更新於 {clock(item.updatedAt)}
                      {item.terminalAt ? ` · 終止於 ${clock(item.terminalAt)}` : ""}
                    </p>
                    {item.canReconcile ? (
                      <Button
                        className="mt-2"
                        size="sm"
                        variant="outline"
                        disabled={pending}
                        onClick={() => void run({ action: "reconcile", id: item.id })}
                      >
                        核對送達
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      ) : null}

      <p className="border-t pt-3 text-xs leading-5 text-muted-foreground">
        客戶通知佇列及公司提醒維持停用。內部實郵只使用固定測試內容，不會寫入聯絡人或公司紀錄，也不會自動重試不確定的發送。
      </p>
    </section>
  );
}
