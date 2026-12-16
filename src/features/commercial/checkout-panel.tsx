import { useRef } from "react";
import { Button } from "@/components/ui/button";
import type { Mutator } from "./commercial-control-panel";
import type { CommercialInvoiceView, CommercialStatus } from "./repository";
import { changeCommercialCheckout } from "./server-fns";

type Props = {
  checkout: NonNullable<CommercialStatus["checkout"]>;
  pending: boolean;
  mutate: Mutator;
};
type Attempt = Props["checkout"]["sessions"][number];
type Receipt = Props["checkout"]["receipts"][number];
type Exception = Props["checkout"]["exceptions"][number];
const labels: Record<Attempt["status"], string> = {
  open: "待模擬付款",
  expired: "已過期",
  superseded: "餘額已更改",
  settled: "模擬結清",
  failed: "模擬失敗",
};
const kinds: Record<Receipt["kind"], string> = {
  "payment.succeeded": "付款成功",
  "payment.failed": "付款失敗",
  "refund.succeeded": "退款",
  chargeback: "拒付",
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
  conflict: "同一事件編號的內容不符",
};
const date = new Intl.DateTimeFormat("zh-HK", {
  timeZone: "Asia/Hong_Kong",
  dateStyle: "medium",
  timeStyle: "short",
});
const amount = new Intl.NumberFormat("en-HK", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const formatTime = (value: string) => date.format(new Date(value));
const formatMoney = (cents: number, currency = "HKD") =>
  `${currency} ${amount.format(cents / 100)}`;

export function InvoiceCheckout({
  invoice,
  checkout,
  pending,
  mutate,
}: Props & { invoice: CommercialInvoiceView }) {
  const key = useRef<string | null>(null);
  const history = checkout.sessions.filter((item) => item.invoiceId === invoice.id);
  const payable = invoice.summary.pendingCents === 0 ? invoice.summary.availableToRecordCents : 0;
  const open = history.find((item) => item.status === "open" && item.amountCents === payable);
  const settled = history.find((item) => item.status === "settled");
  const active = open ?? settled;
  if (!history.length && (!checkout.enabled || !payable)) return null;

  async function start() {
    key.current ??= crypto.randomUUID();
    const data = {
      action: "start" as const,
      idempotencyKey: key.current,
      expectedCents: payable,
      invoiceId: invoice.id,
    };
    if (await mutate(() => changeCommercialCheckout({ data }), "已開始模擬付款，請選擇測試結果。"))
      key.current = null;
  }
  function simulate(session: Attempt, kind: Receipt["kind"]) {
    const data = { action: "simulate" as const, sessionId: session.id, kind };
    return mutate(() => changeCommercialCheckout({ data }), "模擬付款已入賬，沒有實際扣款。");
  }
  const actions: Receipt["kind"][] = open
    ? ["payment.succeeded", "payment.failed"]
    : ["refund.succeeded", "chargeback"];
  return (
    <section
      aria-label={`${invoice.invoiceNumber} 模擬付款`}
      className="space-y-2 rounded-md bg-muted/50 p-3 text-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h5 className="font-semibold">模擬付款 · 不會實際扣款</h5>
          {open ? (
            <p className="mt-1 text-muted-foreground">
              {formatMoney(open.amountCents)} · 有效至 {formatTime(open.expiresAt)}
            </p>
          ) : null}
        </div>
        {checkout.enabled && payable > 0 && !active ? (
          <Button size="sm" disabled={pending} onClick={() => void start()}>
            開始模擬付款
          </Button>
        ) : null}
        {checkout.enabled && active ? (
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
      {history.length ? (
        <details>
          <summary className="cursor-pointer font-medium">模擬付款紀錄（{history.length}）</summary>
          <ul className="mt-2 divide-y">
            {history.map((session) => (
              <li key={session.id} className="break-words py-1">
                {formatTime(session.createdAt)} · {session.createdBy} ·{" "}
                {formatMoney(session.amountCents)} ·{" "}
                {session.status === "open" && session.amountCents !== payable
                  ? labels.superseded
                  : labels[session.status]}
                <span className="block break-all text-muted-foreground">{session.id}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

export function Reconciliation({ checkout, pending, mutate }: Props) {
  const unresolved = checkout.exceptions.filter((row) => !row.acknowledgedAt);
  const reviewed = checkout.exceptions.filter((row) => row.acknowledgedAt);
  return (
    <section className="space-y-3 rounded-lg border p-4" aria-label="模擬付款對賬">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">模擬付款對賬</h3>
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
          ? "僅限測試。請在下方賬單選擇模擬付款，無須輸入卡資料。"
          : "模擬付款已停用，僅供查閱。"}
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
        <summary className="cursor-pointer font-medium">模擬事件回條及查閱紀錄</summary>
        {checkout.receipts.length === 0 ? (
          <p className="mt-2 text-muted-foreground">尚無事件回條。</p>
        ) : null}
        <ul className="mt-2 divide-y">
          {checkout.receipts.map((item) => (
            <li key={item.id} className="break-all py-2">
              {formatTime(item.receivedAt)} · {item.invoiceNumber ?? "未配對"} · {kinds[item.kind]}{" "}
              · {formatMoney(item.amountCents, item.currency)} · {results[item.disposition]}
              <span className="block text-muted-foreground">
                {item.actor ?? "已驗證的模擬事件"} · {item.eventId} · 回條 {item.id}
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
