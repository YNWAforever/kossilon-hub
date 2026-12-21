import { useState } from "react";
import { parseMoney, rejectMoneyInput } from "./money-input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, BarChart3, CheckCircle2, ReceiptText, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { InvoiceCheckout, Reconciliation } from "./checkout-panel";
import {
  changeCommercialCollection,
  changeCommercialSubscription,
  getCommercialStatus,
  recordCommercialUsageSnapshot,
} from "./server-fns";
import type {
  CommercialActionResult,
  CommercialInvoiceView,
  CommercialPaymentView,
  CommercialStatus,
  CommercialSubscriptionEventView,
  CommercialUsageSnapshotView,
} from "./repository";
import type { SubscriptionStatus } from "./entitlements";
import { PAYMENT_METHODS, PAYMENT_METHOD_LABELS, type PaymentMethod } from "./collections";
import { LIMIT_LABELS } from "./entitlements";
import { PLAN_KEYS, PLAN_KEY_LABELS, GIB, type LimitDimension, type PlanKey } from "./plans";

const money = new Intl.NumberFormat("zh-HK", {
  style: "currency",
  currency: "HKD",
  maximumFractionDigits: 2,
});
const integer = new Intl.NumberFormat("en-HK");
const statusLabels: Record<SubscriptionStatus, string> = {
  trial: "試用",
  active: "生效",
  grace: "寬限",
  read_only: "只讀標示",
  cancelled: "已取消",
};
const attentionLabels = {
  "subscription-unconfigured": "尚未記錄訂閱",
  "trial-ended": "試用期已屆滿",
  "grace-ended": "寬限期已屆滿",
  "read-only": "已標示只讀，但不會封鎖現有案件",
  cancelled: "訂閱已標示取消",
  "price-unrecorded": "未記錄合約月費，未能計算毛利",
} as const;
const entitlementStatusLabels = {
  ok: "正常",
  warning: "接近上限",
  "at-limit": "已達上限",
  exceeded: "超出上限",
} as const;
const invoiceStatusLabels = {
  open: "未收款",
  partial: "部分收款",
  paid: "已結清",
  void: "已作廢",
  partially_refunded: "已部分退款（尚欠餘額）",
  refunded: "已退款（尚欠全數）",
} as const;
const paymentStatusLabels = {
  pending: "待另一名管理員審核",
  approved: "已批准入賬",
  rejected: "已拒絕",
} as const;
const providerEventTypeLabels: Record<string, string> = {
  initialized: "建立訂閱",
  "plan-changed": "更新方案",
  "status-changed": "更新狀態",
  "limits-overridden": "更新限額 override",
  "price-updated": "更新月費",
  "invoice-created": "建立賬單",
  "payment-recorded": "登記收款",
  "payment-approved": "批准收款",
  "payment-rejected": "拒絕收款",
  "credit-note-issued": "發出貸項",
  "invoice-voided": "作廢賬單",
};

function formatBytes(value: number): string {
  if (value >= GIB) return `${(value / GIB).toFixed(value % GIB === 0 ? 0 : 2)} GiB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(1)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${integer.format(value)} B`;
}

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    dateStyle: "medium",
    timeStyle: "short",
  });
}

function newKey(): string {
  return crypto.randomUUID();
}

function todayHkt(): string {
  const shifted = new Date(Date.now() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

function inDaysHkt(days: number): string {
  const shifted = new Date(Date.now() + days * 86_400_000 + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export type Mutator = (
  action: () => Promise<CommercialActionResult>,
  success: string,
) => Promise<CommercialActionResult | null>;

export function CommercialControlPanel({ actorScope }: { actorScope: string }) {
  const client = useQueryClient();
  const queryKey = ["commercial", "control", actorScope] as const;
  const query = useQuery({
    queryKey,
    queryFn: () => getCommercialStatus(),
    gcTime: 0,
    retry: false,
    refetchInterval: 60_000,
  });
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);

  async function mutate(
    action: () => Promise<CommercialActionResult>,
    success: string,
  ): Promise<CommercialActionResult | null> {
    if (pending) return null;
    setPending(true);
    setNotice(null);
    try {
      const result = await action();
      if (!result?.ok) {
        setNotice({
          text: "未能完成操作。請核對管理員權限、版本、金額及狀態後重新整理。",
          error: true,
        });
        return null;
      }
      setNotice({
        text: result.outcome === "mock-review" ? "模擬事件已列入對賬清單，賬單餘額不變。" : success,
      });
      return result;
    } catch {
      setNotice({ text: "未能完成操作；沒有自動重試。", error: true });
      return null;
    } finally {
      await client.invalidateQueries({ queryKey });
      setPending(false);
    }
  }

  if (query.isPending) {
    return (
      <p role="status" className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
        正在讀取商業方案、賬單及用量…
      </p>
    );
  }
  if (query.isError || !query.data) {
    return (
      <section
        aria-label="商業方案與收款"
        className="rounded-lg border bg-card p-4 text-sm text-muted-foreground"
      >
        商業控制未部署、尚未執行遷移 0095，或只限已核實的正式環境管理員。
      </section>
    );
  }
  const data = query.data;
  return (
    <section
      aria-labelledby="commercial-heading"
      className="space-y-5 rounded-xl border bg-card p-5 text-sm"
    >
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="commercial-heading" className="font-display text-lg font-semibold">
            商業方案、賬單及用量
          </h2>
          <p className="mt-1 max-w-3xl text-xs leading-5 text-muted-foreground">
            方案限額只供參考，不會封鎖現有工作。人工收款及模擬付款只供內部記錄，不會扣款、寄出賬單或發送電郵。
          </p>
        </div>
        <Button size="sm" variant="outline" disabled={pending} onClick={() => void query.refetch()}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
          重新整理
        </Button>
      </header>

      {notice ? (
        <p
          role={notice.error ? "alert" : "status"}
          className={
            notice.error
              ? "rounded-md bg-status-red-soft p-3 text-status-red-text"
              : "rounded-md bg-status-green-soft p-3 text-status-green-text"
          }
        >
          {notice.text}
        </p>
      ) : null}

      <SubscriptionOverview data={data} />
      {data.checkout ? (
        <Reconciliation checkout={data.checkout} pending={pending} mutate={mutate} />
      ) : null}
      <SubscriptionActions data={data} pending={pending} mutate={mutate} />
      <InvoiceSection data={data} pending={pending} mutate={mutate} />
      <UsageSection
        data={data}
        pending={pending}
        onRecord={() => mutate(() => recordCommercialUsageSnapshot(), "已記錄本月用量及成本估算。")}
      />
      <AuditTrail data={data} />
    </section>
  );
}

function SubscriptionOverview({ data }: { data: CommercialStatus }) {
  const { subscription, entitlement } = data;
  return (
    <div className="space-y-4 rounded-lg border p-4" aria-label="訂閱與標準用量">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-semibold">
            {subscription ? PLAN_KEY_LABELS[subscription.planKey] : "尚未建立訂閱紀錄"}
          </h3>
          <p className="text-xs text-muted-foreground">
            {subscription
              ? `${statusLabels[subscription.status]} · 版本 ${subscription.revision} · ${
                  subscription.monthlyPriceCents === null
                    ? "合約月費未記錄"
                    : `合約月費 ${money.format(subscription.monthlyPriceCents / 100)}`
                } · ${subscription.currency}`
              : "建立後才可開立賬單及記錄用量快照。不會自動啟用任何服務或訊息。"}
          </p>
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {entitlement.blocksWrites === false ? (
            <>
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
              只觀察，不封鎖寫入
            </>
          ) : (
            <>
              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
              狀態待核實
            </>
          )}
        </div>
      </div>
      {subscription?.trialEndsAt ? (
        <p className="text-xs text-muted-foreground">
          試用到期：{formatDate(subscription.trialEndsAt)}
        </p>
      ) : null}
      {subscription?.graceEndsAt ? (
        <p className="text-xs text-muted-foreground">
          寬限到期：{formatDate(subscription.graceEndsAt)}
        </p>
      ) : null}
      {entitlement.attention.length > 0 ? (
        <ul
          role="alert"
          className="rounded-md bg-status-yellow-soft p-3 text-xs text-status-yellow-text"
        >
          {entitlement.attention.map((item) => (
            <li key={item}>{attentionLabels[item]}</li>
          ))}
        </ul>
      ) : null}
      {entitlement.limits.length > 0 ? (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-medium">維度</th>
                <th className="py-1 pr-3 font-medium">目前用量</th>
                <th className="py-1 pr-3 font-medium">有效上限</th>
                <th className="py-1 pr-3 font-medium">來源</th>
                <th className="py-1 font-medium">狀態</th>
              </tr>
            </thead>
            <tbody>
              {entitlement.limits.map((item) => (
                <tr key={item.dimension} className="border-t">
                  <td className="py-1.5 pr-3">{LIMIT_LABELS[item.dimension]}</td>
                  <td className="py-1.5 pr-3 tabular-nums">
                    {item.dimension === "storageBytes"
                      ? formatBytes(item.used)
                      : integer.format(item.used)}
                  </td>
                  <td className="py-1.5 pr-3 tabular-nums">
                    {item.dimension === "storageBytes"
                      ? formatBytes(item.limit)
                      : integer.format(item.limit)}
                  </td>
                  <td className="py-1.5 pr-3">
                    {item.source === "override" ? "管理員 override" : "方案預設"}
                  </td>
                  <td className="py-1.5">{entitlementStatusLabels[item.status]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">尚未有可比較的方案限額。</p>
      )}
    </div>
  );
}

function SubscriptionActions({
  data,
  pending,
  mutate,
}: {
  data: CommercialStatus;
  pending: boolean;
  mutate: Mutator;
}) {
  const { subscription } = data;
  if (!subscription) {
    return (
      <form
        className="grid gap-3 rounded-lg border p-4"
        aria-label="建立訂閱紀錄"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          const values = new FormData(form);
          const status = String(values.get("status")) as "trial" | "active";
          const planKey = String(values.get("plan")) as PlanKey;
          const reason = String(values.get("reason") ?? "").trim();
          const price = parseMoney(values.get("price"));
          if (Number.isNaN(price)) return rejectMoneyInput(form, "price");
          if (reason.length < 3) return;
          const ok = await mutate(
            () =>
              changeCommercialSubscription({
                data: {
                  action: "initialize",
                  planKey,
                  status,
                  trialDays: status === "trial" ? Number(values.get("trialDays")) : null,
                  monthlyPriceCents: price,
                  reason,
                },
              }),
            "已建立訂閱紀錄。",
          );
          if (ok) form.reset();
        }}
      >
        <h3 className="font-semibold">建立第一筆訂閱紀錄</h3>
        <div className="grid gap-3 md:grid-cols-3">
          <label className="grid gap-1">
            訂閱方案
            <Select name="plan" defaultValue="starter">
              {PLAN_KEYS.map((key) => (
                <option key={key} value={key}>
                  {PLAN_KEY_LABELS[key]}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1">
            訂閱狀態
            <Select name="status" defaultValue="trial">
              <option value="trial">試用</option>
              <option value="active">生效</option>
            </Select>
          </label>
          <label className="grid gap-1">
            試用日數
            <Input name="trialDays" type="number" min={1} max={90} defaultValue={30} />
          </label>
          <label className="grid gap-1">
            合約月費（HKD）
            <Input name="price" inputMode="decimal" placeholder="可稍後記錄" />
          </label>
          <label className="grid gap-1 md:col-span-2">
            紀錄原因
            <Input name="reason" required minLength={3} placeholder="例如：已簽署試用協議" />
          </label>
        </div>
        <Button type="submit" size="sm" disabled={pending}>
          建立訂閱紀錄
        </Button>
      </form>
    );
  }
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-semibold">調整方案、狀態、月費及限額</summary>
      <p className="mt-2 text-xs text-muted-foreground">
        每項變更都要求原因，並以目前版本防止覆蓋其他管理員的更新。限額只作觀察提示。
      </p>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <form
          aria-label="更新訂閱方案"
          className="grid gap-2 rounded-md border p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            const ok = await mutate(
              () =>
                changeCommercialSubscription({
                  data: {
                    action: "change-plan",
                    expectedRevision: subscription.revision,
                    planKey: String(values.get("plan")) as PlanKey,
                    reason: String(values.get("reason") ?? "").trim(),
                  },
                }),
              "已更新訂閱方案。",
            );
            if (ok) form.reset();
          }}
        >
          <label className="grid gap-1">
            新方案
            <Select name="plan" defaultValue={subscription.planKey}>
              {PLAN_KEYS.map((key) => (
                <option key={key} value={key}>
                  {PLAN_KEY_LABELS[key]}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1">
            原因
            <Input name="reason" required minLength={3} />
          </label>
          <Button type="submit" size="sm" disabled={pending}>
            更新方案
          </Button>
        </form>

        <form
          aria-label="更新訂閱狀態"
          className="grid gap-2 rounded-md border p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            const status = String(values.get("status")) as SubscriptionStatus;
            const ok = await mutate(
              () =>
                changeCommercialSubscription({
                  data: {
                    action: "change-status",
                    expectedRevision: subscription.revision,
                    status,
                    termDays:
                      status === "trial" || status === "grace"
                        ? Number(values.get("termDays"))
                        : null,
                    reason: String(values.get("reason") ?? "").trim(),
                  },
                }),
              "已更新訂閱狀態。",
            );
            if (ok) form.reset();
          }}
        >
          <label className="grid gap-1">
            新狀態
            <Select name="status" defaultValue={subscription.status}>
              {Object.entries(statusLabels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </Select>
          </label>
          <label className="grid gap-1">
            試用或寬限日數
            <Input name="termDays" type="number" min={1} max={90} defaultValue={30} />
          </label>
          <label className="grid gap-1">
            原因
            <Input name="reason" required minLength={3} />
          </label>
          <Button type="submit" size="sm" disabled={pending}>
            更新狀態
          </Button>
        </form>

        <form
          aria-label="更新合約月費"
          className="grid gap-2 rounded-md border p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            const raw = String(values.get("price") ?? "").trim();
            const price = raw === "" ? null : parseMoney(raw);
            if (Number.isNaN(price)) return rejectMoneyInput(form, "price");
            const ok = await mutate(
              () =>
                changeCommercialSubscription({
                  data: {
                    action: "set-price",
                    expectedRevision: subscription.revision,
                    monthlyPriceCents: price,
                    reason: String(values.get("reason") ?? "").trim(),
                  },
                }),
              "已更新合約月費。",
            );
            if (ok) form.reset();
          }}
        >
          <label className="grid gap-1">
            合約月費（HKD，留空清除）
            <Input
              name="price"
              inputMode="decimal"
              defaultValue={
                subscription.monthlyPriceCents === null
                  ? ""
                  : String(subscription.monthlyPriceCents / 100)
              }
            />
          </label>
          <label className="grid gap-1">
            原因
            <Input name="reason" required minLength={3} />
          </label>
          <Button type="submit" size="sm" disabled={pending}>
            更新月費
          </Button>
        </form>

        <form
          aria-label="更新限額 override"
          className="grid gap-2 rounded-md border p-3"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const values = new FormData(form);
            const optional = (name: LimitDimension) => {
              const raw = String(values.get(name) ?? "").trim();
              return raw === "" ? null : Number(raw);
            };
            const storageGiB = optional("storageBytes");
            const overrides = {
              activeCompanies: optional("activeCompanies"),
              staffSeats: optional("staffSeats"),
              storageBytes: storageGiB === null ? null : Math.round(storageGiB * GIB),
              monthlyScans: optional("monthlyScans"),
              monthlyOutboundMessages: optional("monthlyOutboundMessages"),
            };
            if (
              Object.values(overrides).some(
                (value) => value !== null && (!Number.isInteger(value) || value <= 0),
              )
            )
              return;
            const ok = await mutate(
              () =>
                changeCommercialSubscription({
                  data: {
                    action: "override-limits",
                    expectedRevision: subscription.revision,
                    overrides,
                    reason: String(values.get("reason") ?? "").trim(),
                  },
                }),
              "已更新限額 override。",
            );
            if (ok) form.reset();
          }}
        >
          <h4 className="font-medium">限額 override（留空跟隨方案）</h4>
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ["activeCompanies", "活躍公司", subscription.overrides.activeCompanies],
                ["staffSeats", "員工座位", subscription.overrides.staffSeats],
                [
                  "storageBytes",
                  "儲存 GiB",
                  subscription.overrides.storageBytes === null
                    ? null
                    : subscription.overrides.storageBytes / GIB,
                ],
                ["monthlyScans", "每月掃描", subscription.overrides.monthlyScans],
                [
                  "monthlyOutboundMessages",
                  "每月外送",
                  subscription.overrides.monthlyOutboundMessages,
                ],
              ] as const
            ).map(([name, label, defaultValue]) => (
              <label key={name} className="grid gap-1">
                {label}
                <Input
                  name={name}
                  type="number"
                  min={name === "storageBytes" ? "0.001" : 1}
                  step={name === "storageBytes" ? "0.001" : 1}
                  defaultValue={defaultValue ?? ""}
                />
              </label>
            ))}
          </div>
          <label className="grid gap-1">
            原因
            <Input name="reason" required minLength={3} />
          </label>
          <Button type="submit" size="sm" disabled={pending}>
            更新限額 override
          </Button>
        </form>
      </div>
    </details>
  );
}

function InvoiceSection({
  data,
  pending,
  mutate,
}: {
  data: CommercialStatus;
  pending: boolean;
  mutate: Mutator;
}) {
  return (
    <div className="space-y-3 rounded-lg border p-4" aria-label="賬單與人工收款">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="font-semibold">賬單與人工收款</h3>
          <p className="text-xs text-muted-foreground">
            只記錄內部 HKD 應收及人工收款憑證。收款由一名管理員登記，另一名管理員審批後才計入已收。
          </p>
        </div>
      </div>
      {!data.subscription ? (
        <p className="text-xs text-muted-foreground">請先建立訂閱紀錄，才可開立賬單。</p>
      ) : (
        <CreateInvoiceForm pending={pending} mutate={mutate} />
      )}
      {data.invoices.length === 0 ? (
        <p className="text-xs text-muted-foreground">尚未有賬單紀錄。</p>
      ) : (
        <div className="space-y-3">
          {data.invoices.map((invoice) => (
            <InvoiceCard
              key={invoice.id}
              invoice={invoice}
              checkout={data.checkout}
              pending={pending}
              mutate={mutate}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function CreateInvoiceForm({ pending, mutate }: { pending: boolean; mutate: Mutator }) {
  return (
    <form
      aria-label="建立內部賬單"
      className="grid gap-2 rounded-md border p-3 md:grid-cols-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const amountCents = parseMoney(values.get("amount"));
        if (Number.isNaN(amountCents)) return rejectMoneyInput(form, "amount");
        const description = String(values.get("description") ?? "").trim();
        const dueDate = String(values.get("dueDate") ?? "");
        if (!amountCents || amountCents <= 0 || description.length < 3 || !dueDate) return;
        const ok = await mutate(
          () =>
            changeCommercialCollection({
              data: {
                action: "create-invoice",
                idempotencyKey: newKey(),
                description,
                amountCents,
                currency: "HKD",
                dueDate,
                periodStart: null,
                periodEnd: null,
              },
            }),
          "已建立內部賬單紀錄，未發送任何賬單或電郵。",
        );
        if (ok) form.reset();
      }}
    >
      <label className="grid gap-1 md:col-span-2">
        賬單說明
        <Input
          name="description"
          required
          minLength={3}
          placeholder="例如：2027 年 1 月 SaaS 方案月費"
        />
      </label>
      <label className="grid gap-1">
        金額（HKD）
        <Input name="amount" inputMode="decimal" required placeholder="0.00" />
      </label>
      <label className="grid gap-1">
        到期日
        <Input name="dueDate" type="date" required defaultValue={inDaysHkt(30)} />
      </label>
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        className="md:col-span-4 md:justify-self-start"
      >
        建立內部賬單
      </Button>
    </form>
  );
}

function InvoiceCard({
  invoice,
  checkout,
  pending,
  mutate,
}: {
  invoice: CommercialInvoiceView;
  checkout: CommercialStatus["checkout"];
  pending: boolean;
  mutate: Mutator;
}) {
  const pendingPayments = invoice.payments.filter((payment) => payment.status === "pending");
  const history = invoice.payments.filter((payment) => payment.status !== "pending");
  const canVoid =
    invoice.voidedAt === null &&
    invoice.summary.approvedCents === 0 &&
    invoice.summary.simulatedCents === 0 &&
    invoice.summary.pendingCents === 0 &&
    invoice.summary.creditedCents === 0;
  return (
    <article className="space-y-3 rounded-md border p-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="font-medium">
            {invoice.invoiceNumber} · {invoice.description}
          </h4>
          <p className="text-xs text-muted-foreground">
            {invoice.createdBy} · 到期 {invoice.dueDate}
            {invoice.summary.overdue ? " · 已逾期" : ""}
          </p>
        </div>
        <span className="rounded-full bg-muted px-2 py-0.5 text-xs">
          {invoice.summary.reversedCents > 0 || invoice.summary.status !== "paid"
            ? invoiceStatusLabels[invoice.summary.status]
            : invoice.summary.providerTestCents > 0
              ? "Stripe 測試已結清"
              : invoice.summary.simulatedCents > 0
                ? "模擬結清"
                : invoiceStatusLabels[invoice.summary.status]}
        </span>
      </div>
      <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-7">
        <div>
          <dt className="text-muted-foreground">總額</dt>
          <dd className="font-medium tabular-nums">{money.format(invoice.amountCents / 100)}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">已批准</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.approvedCents / 100)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">模擬入賬</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.simulatedCents / 100)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Stripe 測試入賬</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.providerTestCents / 100)}
          </dd>
        </div>
        {invoice.summary.reversedCents > 0 ? (
          <div>
            <dt className="text-muted-foreground">已退款／拒付</dt>
            <dd className="font-medium tabular-nums text-destructive">
              {money.format(invoice.summary.reversedCents / 100)}
            </dd>
          </div>
        ) : null}
        <div>
          <dt className="text-muted-foreground">待審批</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.pendingCents / 100)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">貸項</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.creditedCents / 100)}
          </dd>
        </div>
        <div>
          <dt className="text-muted-foreground">未收餘額</dt>
          <dd className="font-medium tabular-nums">
            {money.format(invoice.summary.outstandingCents / 100)}
          </dd>
        </div>
      </dl>
      {checkout ? (
        <InvoiceCheckout invoice={invoice} checkout={checkout} pending={pending} mutate={mutate} />
      ) : null}
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer text-xs font-medium">收款憑證、審批及貸項</summary>
        <div className="mt-3 space-y-3">
          {invoice.voidedAt ? (
            <p className="text-xs text-muted-foreground">已作廢：{invoice.voidReason}</p>
          ) : (
            <>
              {invoice.summary.availableToRecordCents > 0 ? (
                <RecordPaymentForm
                  invoice={invoice}
                  receivedOn={todayHkt()}
                  pending={pending}
                  mutate={mutate}
                />
              ) : null}
              {pendingPayments.length > 0 ? (
                <div className="space-y-2">
                  <h5 className="text-xs font-medium">待審批收款</h5>
                  {pendingPayments.map((payment) => (
                    <PendingPaymentRow
                      key={payment.id}
                      payment={payment}
                      pending={pending}
                      mutate={mutate}
                    />
                  ))}
                </div>
              ) : null}
              {history.length > 0 ? (
                <ul className="space-y-1 text-xs">
                  {history.map((payment) => (
                    <li key={payment.id}>
                      {PAYMENT_METHOD_LABELS[payment.method]} · {payment.reference} ·{" "}
                      {money.format(payment.amountCents / 100)} ·{" "}
                      {paymentStatusLabels[payment.status]}
                      {payment.reviewReason ? ` · ${payment.reviewReason}` : ""}
                    </li>
                  ))}
                </ul>
              ) : null}
              {invoice.credits.length > 0 ? (
                <ul className="text-xs">
                  {invoice.credits.map((credit) => (
                    <li key={credit.id}>
                      貸項 {money.format(credit.amountCents / 100)} · {credit.reason} ·{" "}
                      {credit.issuedBy}
                    </li>
                  ))}
                </ul>
              ) : null}
              {invoice.summary.availableToRecordCents > 0 ? (
                <CreditNoteForm invoice={invoice} pending={pending} mutate={mutate} />
              ) : null}
              {canVoid ? (
                <VoidInvoiceForm invoice={invoice} pending={pending} mutate={mutate} />
              ) : null}
            </>
          )}
        </div>
      </details>
    </article>
  );
}

function RecordPaymentForm({
  invoice,
  receivedOn,
  pending,
  mutate,
}: {
  invoice: CommercialInvoiceView;
  receivedOn: string;
  pending: boolean;
  mutate: Mutator;
}) {
  return (
    <form
      aria-label={`登記收款 ${invoice.invoiceNumber}`}
      className="grid gap-2 rounded-md border p-2 md:grid-cols-5"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const amountCents = parseMoney(values.get("amount"));
        if (Number.isNaN(amountCents)) return rejectMoneyInput(form, "amount");
        const method = String(values.get("method")) as PaymentMethod;
        const reference = String(values.get("reference") ?? "").trim();
        const date = String(values.get("receivedOn") ?? "");
        if (!amountCents || amountCents <= 0 || reference.length < 3 || !date) return;
        const ok = await mutate(
          () =>
            changeCommercialCollection({
              data: {
                action: "record-payment",
                invoiceId: invoice.id,
                amountCents,
                method,
                reference,
                receivedOn: date,
              },
            }),
          "已登記待審批收款，未發出收據或電郵。",
        );
        if (ok) form.reset();
      }}
    >
      <label className="grid gap-1">
        收款金額（HKD）
        <Input name="amount" inputMode="decimal" required />
      </label>
      <label className="grid gap-1">
        收款方式
        <Select name="method" defaultValue="fps">
          {PAYMENT_METHODS.map((method) => (
            <option key={method} value={method}>
              {PAYMENT_METHOD_LABELS[method]}
            </option>
          ))}
        </Select>
      </label>
      <label className="grid gap-1">
        銀行／FPS 憑證編號
        <Input name="reference" required minLength={3} />
      </label>
      <label className="grid gap-1">
        收款日
        <Input name="receivedOn" type="date" required defaultValue={receivedOn} />
      </label>
      <Button type="submit" size="sm" disabled={pending} className="self-end">
        登記待審批收款
      </Button>
    </form>
  );
}

function PendingPaymentRow({
  payment,
  pending,
  mutate,
}: {
  payment: CommercialPaymentView;
  pending: boolean;
  mutate: Mutator;
}) {
  const [reason, setReason] = useState("");
  async function review(decision: "approved" | "rejected") {
    if (reason.trim().length < 3) return;
    await mutate(
      () =>
        changeCommercialCollection({
          data: {
            action: "review-payment",
            paymentId: payment.id,
            decision,
            reason: reason.trim(),
          },
        }),
      decision === "approved" ? "已批准收款入賬。" : "已拒絕此收款憑證。",
    );
  }
  return (
    <div className="space-y-2 rounded-md border p-2 text-xs">
      <p>
        {payment.submittedBy} 登記 · {PAYMENT_METHOD_LABELS[payment.method]} · {payment.reference} ·{" "}
        {money.format(payment.amountCents / 100)} · 收款日 {payment.receivedOn}
      </p>
      {payment.canReview ? (
        <div className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1">
            審批備註 {payment.reference}
            <Input
              aria-label={`審批備註 ${payment.reference}`}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          </label>
          <Button
            type="button"
            size="sm"
            disabled={pending || reason.trim().length < 3}
            onClick={() => void review("approved")}
          >
            批准入賬
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending || reason.trim().length < 3}
            onClick={() => void review("rejected")}
          >
            拒絕入賬
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">須由另一名管理員審核此收款。</p>
      )}
    </div>
  );
}

function CreditNoteForm({
  invoice,
  pending,
  mutate,
}: {
  invoice: CommercialInvoiceView;
  pending: boolean;
  mutate: Mutator;
}) {
  return (
    <form
      aria-label={`發出貸項 ${invoice.invoiceNumber}`}
      className="grid gap-2 rounded-md border p-2 md:grid-cols-4"
      onSubmit={async (event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form);
        const amountCents = parseMoney(values.get("amount"));
        if (Number.isNaN(amountCents)) return rejectMoneyInput(form, "amount");
        const reason = String(values.get("reason") ?? "").trim();
        if (!amountCents || amountCents <= 0 || reason.length < 3) return;
        const ok = await mutate(
          () =>
            changeCommercialCollection({
              data: {
                action: "issue-credit",
                idempotencyKey: newKey(),
                invoiceId: invoice.id,
                amountCents,
                reason,
              },
            }),
          "已發出貸項紀錄，未發送任何通知。",
        );
        if (ok) form.reset();
      }}
    >
      <label className="grid gap-1">
        貸項金額（HKD）
        <Input name="amount" inputMode="decimal" required />
      </label>
      <label className="grid gap-1 md:col-span-2">
        貸項原因
        <Input name="reason" required minLength={3} />
      </label>
      <Button type="submit" size="sm" disabled={pending} className="self-end">
        發出貸項通知
      </Button>
    </form>
  );
}

function VoidInvoiceForm({
  invoice,
  pending,
  mutate,
}: {
  invoice: CommercialInvoiceView;
  pending: boolean;
  mutate: Mutator;
}) {
  return (
    <form
      aria-label={`作廢賬單 ${invoice.invoiceNumber}`}
      className="flex flex-wrap items-end gap-2 rounded-md border p-2"
      onSubmit={async (event) => {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const reason = String(values.get("reason") ?? "").trim();
        if (reason.length < 3) return;
        await mutate(
          () =>
            changeCommercialCollection({
              data: { action: "void-invoice", invoiceId: invoice.id, reason },
            }),
          "已作廢內部賬單。",
        );
      }}
    >
      <label className="grid gap-1">
        作廢原因
        <Input name="reason" required minLength={3} />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        作廢賬單
      </Button>
    </form>
  );
}

function UsageSection({
  data,
  pending,
  onRecord,
}: {
  data: CommercialStatus;
  pending: boolean;
  onRecord: () => Promise<CommercialActionResult | null>;
}) {
  const { usage, snapshots } = data;
  const currentRecorded = snapshots.some((snapshot) => snapshot.periodStart === usage.periodStart);
  return (
    <div className="space-y-3 rounded-lg border p-4" aria-label="實際用量與成本估算">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="flex items-center gap-2 font-semibold">
            <BarChart3 className="h-4 w-4" aria-hidden="true" />
            實際用量、成本及毛利
          </h3>
          <p className="text-xs text-muted-foreground">
            期間 {usage.periodStart} 至 {usage.periodEnd}
            （香港時間，結束日不含）。成本為規劃估算，並非供應商賬單。
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          disabled={pending || currentRecorded}
          onClick={() => void onRecord()}
        >
          {currentRecorded ? "本月已記錄" : "記錄本月用量快照"}
        </Button>
      </div>
      <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-4">
        <div className="rounded-md border p-3">
          <dt className="text-muted-foreground">估算成本</dt>
          <dd className="mt-1 font-medium tabular-nums">
            {money.format(usage.costEstimateCents / 100)}
          </dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-muted-foreground">合約月費</dt>
          <dd className="mt-1 font-medium tabular-nums">
            {usage.revenueEstimateCents === null
              ? "未記錄"
              : money.format(usage.revenueEstimateCents / 100)}
          </dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-muted-foreground">估算毛利</dt>
          <dd className="mt-1 font-medium tabular-nums">
            {usage.grossMarginCents === null
              ? "未能計算"
              : `${money.format(usage.grossMarginCents / 100)}${
                  usage.marginBps === null ? "" : ` · ${(usage.marginBps / 100).toFixed(1)}%`
                }`}
          </dd>
        </div>
        <div className="rounded-md border p-3">
          <dt className="text-muted-foreground">成本模型</dt>
          <dd className="mt-1 break-all font-medium">{data.costModel.version}</dd>
        </div>
      </dl>
      <details className="rounded-md border p-3">
        <summary className="cursor-pointer text-xs font-medium">成本估算明細</summary>
        <p className="mt-2 text-xs text-muted-foreground">
          固定 {money.format(usage.costEstimate.fixedCents / 100)} · 儲存{" "}
          {usage.costEstimate.billableStorageGiB} GiB（
          {money.format(usage.costEstimate.storageCents / 100)}）· 掃描{" "}
          {integer.format(usage.documentsScanned)} 次（
          {money.format(usage.costEstimate.scanCents / 100)}）· 外送{" "}
          {integer.format(usage.outboundMessages)} 次（
          {money.format(usage.costEstimate.outboundCents / 100)}）
        </p>
      </details>
      <div className="overflow-x-auto">
        <h4 className="mb-2 text-xs font-medium">已記錄的月度快照</h4>
        {snapshots.length === 0 ? (
          <p className="text-xs text-muted-foreground">尚未記錄快照。快照只寫入本地商業紀錄。</p>
        ) : (
          <SnapshotTable snapshots={snapshots} />
        )}
      </div>
    </div>
  );
}

function SnapshotTable({ snapshots }: { snapshots: CommercialUsageSnapshotView[] }) {
  return (
    <table className="w-full min-w-[760px] text-left text-xs">
      <thead className="text-muted-foreground">
        <tr>
          <th className="py-1 pr-3 font-medium">期間</th>
          <th className="py-1 pr-3 font-medium">公司／員工</th>
          <th className="py-1 pr-3 font-medium">儲存</th>
          <th className="py-1 pr-3 font-medium">掃描／外送</th>
          <th className="py-1 pr-3 font-medium">成本</th>
          <th className="py-1 pr-3 font-medium">月費／毛利</th>
          <th className="py-1 font-medium">記錄人</th>
        </tr>
      </thead>
      <tbody>
        {snapshots.map((snapshot) => (
          <tr key={snapshot.id} className="border-t">
            <td className="py-1.5 pr-3">
              {snapshot.periodStart} → {snapshot.periodEnd}
            </td>
            <td className="py-1.5 pr-3 tabular-nums">
              {snapshot.usage.activeCompanies}／{snapshot.usage.activeStaff}
            </td>
            <td className="py-1.5 pr-3 tabular-nums">{formatBytes(snapshot.usage.storageBytes)}</td>
            <td className="py-1.5 pr-3 tabular-nums">
              {snapshot.usage.documentsScanned}／{snapshot.usage.outboundMessages}
            </td>
            <td className="py-1.5 pr-3 tabular-nums">
              {money.format(snapshot.costEstimateCents / 100)}
            </td>
            <td className="py-1.5 pr-3 tabular-nums">
              {snapshot.revenueEstimateCents === null
                ? "未記錄"
                : `${money.format(snapshot.revenueEstimateCents / 100)}${
                    snapshot.grossMarginCents === null
                      ? ""
                      : ` / ${money.format(snapshot.grossMarginCents / 100)}`
                  }`}
            </td>
            <td className="py-1.5">
              {snapshot.recordedBy} · {formatDate(snapshot.observedAt)}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AuditTrail({ data }: { data: CommercialStatus }) {
  return (
    <details className="rounded-lg border p-4">
      <summary className="flex cursor-pointer items-center gap-2 font-semibold">
        <ReceiptText className="h-4 w-4" aria-hidden="true" />
        商業變更紀錄
      </summary>
      <div className="mt-3 grid gap-4 lg:grid-cols-2">
        <SubscriptionEvents events={data.subscriptionEvents} />
        <CollectionEvents events={data.collectionEvents} />
      </div>
    </details>
  );
}

function SubscriptionEvents({ events }: { events: CommercialSubscriptionEventView[] }) {
  return (
    <div>
      <h4 className="text-xs font-medium">訂閱變更</h4>
      {events.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">尚無紀錄。</p>
      ) : (
        <ul className="mt-1 space-y-1 text-xs">
          {events.map((event) => (
            <li key={event.seq}>
              {formatDate(event.createdAt)} · {event.actor} ·{" "}
              {providerEventTypeLabels[event.eventType] ?? event.eventType} · {event.reason}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function CollectionEvents({ events }: { events: CommercialStatus["collectionEvents"] }) {
  return (
    <div>
      <h4 className="text-xs font-medium">賬單及收款</h4>
      {events.length === 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">尚無紀錄。</p>
      ) : (
        <ul className="mt-1 space-y-1 text-xs">
          {events.map((event) => (
            <li key={event.seq}>
              {formatDate(event.createdAt)} · {event.actor} ·{" "}
              {providerEventTypeLabels[event.eventType] ?? event.eventType} · {event.invoiceNumber}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
