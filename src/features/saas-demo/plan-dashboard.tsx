import { useState } from "react";
import { Select } from "@/components/ui/field";
import { demoPlans, demoPlanUsage, type DemoPlan, type UsageScenario } from "./plan-usage";
import type { DemoRole, Scenario } from "./scenario";

const number = new Intl.NumberFormat("en-HK");
const scenarios = {
  under: "低於 Starter 上限",
  at: "達到 Starter 上限",
  over: "超出 Starter 上限",
} satisfies Record<UsageScenario, string>;
const stateLabels = { under: "尚有餘額", at: "已達上限", over: "超出上限" };

export function PlanDashboard({ demo, role }: { demo: Scenario; role: DemoRole }) {
  const [scenario, setScenario] = useState<UsageScenario>("under");
  const [plan, setPlan] = useState<DemoPlan>("starter");
  const usage = demoPlanUsage(demo, role, scenario, plan);
  if (!usage) return null;

  return (
    <section
      className="grid gap-5 rounded-xl border bg-card p-4 sm:p-6"
      aria-labelledby="plans-title"
    >
      <div>
        <h2 id="plans-title" className="text-xl font-semibold">
          方案與用量
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          示例事務所的軟件方案 · 僅作比較，不收費或限制工作
        </p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1.5 text-sm">
          用量情境
          <Select
            value={scenario}
            onChange={(event) => setScenario(event.target.value as UsageScenario)}
          >
            {Object.entries(scenarios).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid min-w-0 gap-1.5 text-sm">
          比較方案
          <Select value={plan} onChange={(event) => setPlan(event.target.value as DemoPlan)}>
            {Object.entries(demoPlans).map(([value, item]) => (
              <option key={value} value={value}>
                {item.label}
              </option>
            ))}
          </Select>
        </label>
      </div>
      <div className="grid gap-3 rounded-lg border bg-muted p-4">
        <div role="status" className="grid gap-1" aria-atomic="true">
          <h3 className="font-semibold">
            {demoPlans[plan].label} · {stateLabels[usage.status]}
          </h3>
          <p className="text-2xl font-semibold tabular-nums">
            {number.format(usage.used)} / {number.format(usage.limit)}
          </p>
          <p className="text-sm">
            {usage.status === "over"
              ? `活躍公司超額 ${number.format(usage.overage)} 間`
              : `活躍公司尚餘 ${number.format(usage.remaining)} 個名額`}
          </p>
        </div>
        <progress
          aria-label="方案容量使用量"
          className="h-2.5 w-full accent-primary"
          max={usage.limit}
          value={Math.min(usage.used, usage.limit)}
        />
        {usage.status !== "under" && (
          <p className="text-sm">可比較容量更大的示例方案。申報工作可照常繼續。</p>
        )}
      </div>
      <div className="grid gap-3">
        <h3 className="font-semibold">示例方案上限</h3>
        <dl className="grid gap-2 sm:grid-cols-3">
          {Object.entries(demoPlans).map(([value, item]) => (
            <div
              key={value}
              className={
                value === plan ? "rounded-lg border border-primary p-3" : "rounded-lg border p-3"
              }
            >
              <dt className="font-medium">
                {item.label}
                {value === plan && <span className="text-sm"> · 比較中</span>}
              </dt>
              <dd className="text-sm text-muted-foreground">
                最多 {number.format(item.limit)} 間活躍公司
              </dd>
            </div>
          ))}
        </dl>
      </div>
      <details className="rounded-lg border px-3 py-2 text-sm">
        <summary className="cursor-pointer font-medium">用量如何計算？</summary>
        <p className="mt-2">
          此情境有 {number.format(usage.portfolio)} 間公司，其中 {number.format(usage.archived)}{" "}
          間已封存。另有 {number.format(usage.pendingImport)} 間只在匯入預覽。
        </p>
        <p className="mt-2 text-muted-foreground">
          每間活躍公司只計一次。多宗申報或續期不會重複計算。已封存公司及匯入預覽不計入用量。本頁不會更改示例工作清單。
        </p>
      </details>
    </section>
  );
}
