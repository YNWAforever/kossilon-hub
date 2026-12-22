import { useRef } from "react";
import { Button } from "@/components/ui/button";
import type { Mutator } from "./commercial-control-panel";
import type { MockEvent } from "./mock-checkout";
import type { CommercialInvoiceView, CommercialStatus } from "./repository";
import { changeCommercialCheckout } from "./server-fns";
import { formatDateTime } from "@/lib/format-date";
import { formatHKD } from "@/lib/format-money";

type Props = {
  checkout: NonNullable<CommercialStatus["checkout"]>;
  pending: boolean;
  mutate: Mutator;
};
type Attempt = Props["checkout"]["sessions"][number];
type Receipt = Props["checkout"]["receipts"][number];
type Exception = Props["checkout"]["exceptions"][number];
/** What the simulator can produce. A won dispute only ever comes from Stripe. */
type SimulatedKind = MockEvent["kind"];
const mockLabels: Record<Attempt["status"], string> = {
  creating: "正在建立付款",
  open: "待模擬付款",
  expired: "已過期",
  superseded: "餘額已更改",
  settled: "模擬結清",
  failed: "模擬失敗",
};
const stripeLabels: Record<Attempt["status"], string> = {
  creating: "正在建立 Stripe 測試付款",
  open: "待 Stripe 測試付款",
  expired: "Stripe 測試付款已過期",
  superseded: "餘額已更改",
  settled: "Stripe 測試已結清",
  failed: "Stripe 測試付款失敗",
};
const kinds: Record<Receipt["kind"], string> = {
  "payment.succeeded": "付款成功",
  "payment.failed": "付款失敗",
  "refund.succeeded": "退款",
  chargeback: "拒付",
  "chargeback.won": "拒付爭議勝訴",
};
const results: Record<Receipt["disposition"], string> = {
  settled: "模擬入賬",
  review: "待核對",
  failed: "失敗",
  conflict: "事件衝突",
};
const reasons: Record<Exception["reason"], string> = {
  workspace: "工作區不符",
  account: "收款帳戶不符",
  session: "找不到付款記錄",
  invoice: "賬單編號不符",
  currency: "幣別不符",
  amount: "金額不符",
  chronology: "事件時間無效",
  stale: "事件或付款已過期",
  ordering: "事件次序不符",
  balance: "賬單餘額已變更或有待批收款",
  failed: "付款失敗",
  refund: "退款待核對",
  chargeback: "拒付待核對",
  chargeback_won: "拒付爭議勝訴，款項已恢復，請核對",
  conflict: "同一事件編號的內容不符",
};
const formatTime = (value: string) => formatDateTime(value);
const amount = new Intl.NumberFormat("en-HK", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const formatMoney = (cents: number, currency = "HKD") =>
  currency === "HKD" ? formatHKD(cents / 100) : `${currency} ${amount.format(cents / 100)}`;

export function InvoiceCheckout({
  invoice,
  checkout,
  pending,
  mutate,
}: Props & { invoice: CommercialInvoiceView }) {
  const key = useRef<string | null>(null);
  const stripeMode = checkout.mode === "stripe_test";
  const provider = stripeMode ? "stripe" : checkout.mode === "mock" ? "mock" : null;
  const history = checkout.sessions.filter((item) => item.invoiceId === invoice.id);
  const currentHistory = provider ? history.filter((item) => item.provider === provider) : [];
  const payable = invoice.summary.pendingCents === 0 ? invoice.summary.availableToRecordCents : 0;
  const open = currentHistory.find(
    (item) =>
      (item.status === "open" || item.status === "creating") && item.amountCents === payable,
  );
  const settled = currentHistory.find((item) => item.status === "settled");
  const active = open ?? settled;
  // A refund or chargeback can leave a settled invoice payable again.
  const canStart = checkout.enabled && payable > 0 && !open;
  if (!history.length && (!checkout.enabled || !payable)) return null;

  async function start() {
    key.current ??= crypto.randomUUID();
    const data = {
      action: "start" as const,
      idempotencyKey: key.current,
      expectedCents: payable,
      invoiceId: invoice.id,
    };
    const result = await mutate(
      () => changeCommercialCheckout({ data }),
      stripeMode
        ? "已建立 Stripe 測試付款，正在前往託管付款頁。"
        : "已開始模擬付款，請選擇測試結果。",
    );
    if (result) {
      key.current = null;
      if (result.redirectUrl) window.location.assign(result.redirectUrl);
    }
  }
  async function resume(session: Attempt) {
    const result = await mutate(
      () => changeCommercialCheckout({ data: { action: "resume", sessionId: session.id } }),
      "Stripe 測試付款狀態已同步。",
    );
    if (result?.redirectUrl) window.location.assign(result.redirectUrl);
  }
  function simulate(session: Attempt, kind: SimulatedKind) {
    const data = { action: "simulate" as const, sessionId: session.id, kind };
    return mutate(() => changeCommercialCheckout({ data }), "模擬付款已入賬，沒有實際扣款。");
  }
  const actions: SimulatedKind[] = open
    ? ["payment.succeeded", "payment.failed"]
    : ["refund.succeeded", "chargeback"];
  const showStripeStart = stripeMode && canStart;
  const showStripeResume =
    stripeMode &&
    checkout.enabled &&
    active !== undefined &&
    (active.status === "open" || active.status === "creating");
  return (
    <section
      aria-label={`${invoice.invoiceNumber} ${stripeMode ? "Stripe 測試付款" : "模擬付款"}`}
      className="space-y-2 rounded-md bg-muted/50 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h5 className="font-semibold">
            {stripeMode ? "Stripe 測試模式付款 · 不會有真實扣款" : "模擬付款 · 不會實際扣款"}
          </h5>
          {open ? (
            <p className="mt-1 text-muted-foreground">
              {formatMoney(open.amountCents)} · 有效至 {formatTime(open.expiresAt)}
            </p>
          ) : null}
        </div>
        {showStripeStart ? (
          <Button size="sm" disabled={pending} onClick={() => void start()}>
            前往 Stripe 測試付款
          </Button>
        ) : null}
        {showStripeResume ? (
          <Button size="sm" disabled={pending} onClick={() => void resume(active)}>
            繼續 Stripe 測試付款
          </Button>
        ) : null}
        {!stripeMode && canStart ? (
          <Button size="sm" disabled={pending} onClick={() => void start()}>
            開始模擬付款
          </Button>
        ) : null}
        {!stripeMode && checkout.enabled && active ? (
          <div className="flex flex-wrap gap-2">
            {actions
              .filter(
                (kind) =>
                  !checkout.receipts.some(
                    (row) => row.sessionId === active.id && row.kind === kind && row.actor !== null,
                  ),
              )
              .map((kind) => (
                <Button
                  key={kind}
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => void simulate(active, kind)}
                >
                  模擬{kinds[kind]}
                </Button>
              ))}
          </div>
        ) : null}
      </div>
      {history
        .filter((session) => session.providerExpiryState === "failed")
        .map((session) => (
          <p
            key={`expiry-${session.id}`}
            role="alert"
            className="rounded-md bg-status-yellow-soft px-2 py-1 text-xs text-status-yellow-text"
          >
            Stripe 付款連結未能自動失效，客戶仍可能用舊連結付款。系統會在下次操作時重試；
            如持續失敗，請在 Stripe 測試後台手動作廢 {session.providerSessionId ?? session.id}。
          </p>
        ))}
      {history.length ? (
        <details>
          <summary className="cursor-pointer font-medium">
            {stripeMode ? "Stripe 測試付款紀錄" : "模擬付款紀錄"}（{history.length}）
          </summary>
          <ul className="mt-2 divide-y">
            {history.map((session) => {
              const labels = session.provider === "stripe" ? stripeLabels : mockLabels;
              return (
                <li key={session.id} className="break-words py-1">
                  {formatTime(session.createdAt)} · {session.createdBy} ·{" "}
                  {formatMoney(session.amountCents)} ·{" "}
                  {session.status === "open" && session.amountCents !== payable
                    ? labels.superseded
                    : labels[session.status]}
                  <span className="block break-all text-muted-foreground">
                    {session.provider === "stripe" ? "Stripe 測試模式" : "模擬付款"} ·{" "}
                    {session.providerSessionId ?? session.id}
                    {session.providerExpiryState === "expired"
                      ? " · Stripe 連結已失效"
                      : session.providerExpiryState === "pending"
                        ? " · Stripe 連結待失效"
                        : session.providerExpiryState === "failed"
                          ? " · Stripe 連結未能失效"
                          : session.providerExpiryState === "paid"
                            ? " · 客戶已用舊連結付款，已轉交覆核"
                            : ""}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export function Reconciliation({ checkout, pending, mutate }: Props) {
  const stripeMode = checkout.mode === "stripe_test";
  const unresolved = checkout.exceptions.filter((row) => !row.acknowledgedAt);
  const reviewed = checkout.exceptions.filter((row) => row.acknowledgedAt);
  return (
    <section
      className="space-y-3 rounded-lg border p-4"
      aria-label={stripeMode ? "Stripe 測試付款對賬" : "模擬付款對賬"}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{stripeMode ? "Stripe 測試付款對賬" : "模擬付款對賬"}</h3>
        <span
          className={`rounded-md px-2 py-1 text-xs ${unresolved.length ? "bg-status-yellow-soft text-status-yellow-text" : "bg-muted"}`}
        >
          {unresolved.length
            ? `${unresolved.length}${unresolved.length === 100 ? "+" : ""} 項待查閱`
            : "沒有待查閱項目"}
        </span>
      </header>
      <p className="text-xs leading-5 text-muted-foreground">
        {checkout.enabled
          ? stripeMode
            ? "僅限 Stripe 測試模式。付款頁由 Stripe 託管，無真實扣款，請使用測試卡。"
            : "僅限測試。請在下方賬單選擇模擬付款，無須輸入卡資料。"
          : "付款功能已停用，僅供查閱。"}
        查閱退款、拒付或其他異常不會變更餘額。
      </p>
      {unresolved.length ? (
        <ul className="divide-y text-xs">
          {unresolved.map((item) => (
            <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <div className="min-w-0">
                <p className="font-semibold">
                  {reasons[item.reason]} · {item.invoiceNumber ?? "未配對"} ·{" "}
                  {formatMoney(item.amountCents, item.currency)}
                </p>
                <p className="mt-1 break-all text-muted-foreground">
                  {formatTime(item.receivedAt)} · {kinds[item.kind]} · {item.eventId}
                </p>
              </div>
              {checkout.enabled ? (
                <Button
                  disabled={pending}
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    void mutate(
                      () =>
                        changeCommercialCheckout({
                          data: { action: "acknowledge", exceptionId: item.id },
                        }),
                      "已記錄查閱人及時間，餘額不變。",
                    )
                  }
                >
                  標記已查閱
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <details className="text-xs">
        <summary className="cursor-pointer font-medium">付款事件回條及查閱紀錄</summary>
        {checkout.receipts.length === 0 ? (
          <p className="mt-2 text-muted-foreground">尚無事件回條。</p>
        ) : null}
        <ul className="mt-2 divide-y">
          {checkout.receipts.map((item) => (
            <li key={item.id} className="break-all py-2">
              {formatTime(item.receivedAt)} ·{" "}
              {item.provider === "stripe" ? "Stripe 測試模式" : "模擬付款"} ·{" "}
              {item.invoiceNumber ?? "未配對"} · {kinds[item.kind]} ·{" "}
              {formatMoney(item.amountCents, item.currency)} ·{" "}
              {item.provider === "stripe" && item.disposition === "settled"
                ? "測試模式入賬"
                : results[item.disposition]}
              <span className="block text-muted-foreground">
                {item.actor ??
                  (item.provider === "stripe"
                    ? item.verificationMethod === "provider_status_lookup"
                      ? "由 Stripe 查詢核實"
                      : "已驗證的 Stripe 測試事件"
                    : "已驗證的模擬事件")}{" "}
                · {item.eventId} · 回條 {item.id}
              </span>
            </li>
          ))}
        </ul>
        {reviewed.length ? (
          <ul className="mt-2 divide-y">
            {reviewed.map((item) => (
              <li key={item.id} className="break-all py-2">
                {formatTime(item.acknowledgedAt!)} · {item.acknowledgedBy} 已查閱 ·{" "}
                {reasons[item.reason]} · {item.eventId}
              </li>
            ))}
          </ul>
        ) : null}
        <p className="mt-2 text-muted-foreground">
          最多顯示最近 100 張回條及 100 項異常。待查閱項目優先。
        </p>
      </details>
    </section>
  );
}
