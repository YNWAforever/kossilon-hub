import { useRef, useState } from "react";
import {
  ArrowUpCircle,
  CalendarClock,
  CreditCard,
  PauseCircle,
  PlayCircle,
  ShieldAlert,
} from "lucide-react";
import { demoPlans } from "../../src/features/saas-demo/plans";
import type { Command, Firm } from "./model";
import { changePlanRank, subscriptionEntitlement, type PlanName } from "./subscriptions";

const labels = {
  trialing: "試用中",
  trial_expired: "試用已到期",
  active: "已啟用",
  suspended: "已暫停",
  cancelled: "已取消",
};
const reasons = {
  suspended: "訂閱已暫停。恢復後才可新增公司。",
  cancelled: "訂閱已取消。此示例不可再新增公司。",
  trial_expired: "試用已到期。啟用示例訂閱後才可新增公司。",
  plan_limit: "已達方案公司上限。新增公司前請升級方案。",
  invalid_usage: "未能核對公司用量。",
};
const movements = {
  trial_started: "試用開始",
  activated: "啟用",
  suspended: "暫停",
  resumed: "恢復",
  cancelled: "取消",
  plan_changed: "改為",
};
const date = new Intl.DateTimeFormat("zh-HK", {
  timeZone: "Asia/Hong_Kong",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const stamp = new Intl.DateTimeFormat("zh-HK", {
  timeZone: "Asia/Hong_Kong",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
type Confirmation = {
  command: Command;
  title: string;
  text: string;
  action: string;
  destructive?: boolean;
};

export function SubscriptionPanel({
  firm,
  now,
  busy,
  onChange,
}: {
  firm: Firm;
  now: number;
  busy: boolean;
  onChange: (command: Command) => void;
}) {
  const sub = firm.subscription;
  const limit = demoPlans[firm.plan].limit;
  const used = firm.receipt?.companies ?? 0;
  const policy = subscriptionEntitlement(sub, limit, new Date(now), used);
  const [target, setTarget] = useState<PlanName>(firm.plan);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  function confirm(
    command: Command,
    title: string,
    text: string,
    action: string,
    destructive = false,
  ) {
    setConfirmation({ command, title, text, action, destructive });
    dialog.current?.showModal();
  }
  function choosePlan() {
    const direction = changePlanRank(firm.plan, target);
    if (!direction || direction === "same") return;
    const from = demoPlans[firm.plan],
      to = demoPlans[target];
    const note =
      direction === "upgrade"
        ? `公司上限由 ${from.limit.toLocaleString("en-US")} 增至 ${to.limit.toLocaleString("en-US")}。`
        : `已核實用量 ${used.toLocaleString("en-US")}；新上限 ${to.limit.toLocaleString("en-US")}。降級只會在用量不超限時允許。`;
    confirm(
      { action: "changePlan", id: firm.id, revision: sub.revision, plan: target },
      direction === "upgrade" ? "確認升級方案" : "確認降級方案",
      `由 ${from.label} 改為 ${to.label}。${note}${sub.status === "suspended" ? " 變更方案不會恢復已暫停的訂閱。" : ""}`,
      "確認變更",
    );
  }
  return (
    <section aria-label="訂閱與用量" className="subscription">
      <div className="row">
        <h3>
          <CreditCard />
          訂閱與用量
        </h3>
        <span className={"subscription-state " + policy.status}>{labels[policy.status]}</span>
      </div>
      <p className="subscription-meta">
        <CalendarClock />
        {sub.status === "trialing"
          ? `試用期至 ${date.format(new Date(sub.trialEndsAt))}`
          : sub.status === "active"
            ? "已由平台管理員在本機啟用"
            : sub.status === "suspended"
              ? "工作空間保留；新增公司容量已暫停"
              : "本機示例已取消；未刪除工作空間"}
      </p>
      <div className="usage-title">
        <strong>公司用量</strong>
        <span>
          {used.toLocaleString("en-US")} / {limit.toLocaleString("en-US")}
        </span>
      </div>
      <progress
        aria-label="方案公司用量"
        aria-valuetext={`${used} / ${limit}`}
        max={limit}
        value={Math.min(used, limit)}
      />
      <p className={"capacity " + (policy.canAdd ? "available" : "denied")}>
        <strong>
          {policy.canAdd
            ? `政策允許新增 · 尚餘 ${policy.remaining.toLocaleString("en-US")} 間`
            : policy.reason
              ? reasons[policy.reason]
              : ""}
        </strong>
        <small>
          {policy.overage > 0 ? `超出上限 ${policy.overage.toLocaleString("en-US")} 間。` : ""}
          以最近一次核實的示例公司數計算。
        </small>
      </p>
      <div className="subscription-actions">
        {sub.status === "trialing" && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => onChange({ action: "activate", id: firm.id, revision: sub.revision })}
          >
            <PlayCircle />
            啟用示例訂閱
          </button>
        )}
        {sub.status === "active" && (
          <button
            disabled={busy}
            onClick={() => {
              confirm(
                { action: "suspend", id: firm.id, revision: sub.revision },
                "暫停示例訂閱？",
                "暫停後不會新增公司容量，工作空間及設定會保留。提醒保持暫停，不會發出通知。",
                "確認暫停",
                true,
              );
            }}
          >
            <PauseCircle />
            暫停訂閱
          </button>
        )}
        {sub.status === "suspended" && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => onChange({ action: "resume", id: firm.id, revision: sub.revision })}
          >
            <PlayCircle />
            恢復訂閱
          </button>
        )}
        {sub.status !== "cancelled" && (
          <button
            disabled={busy}
            onClick={() => {
              confirm(
                { action: "cancel", id: firm.id, revision: sub.revision },
                "取消示例訂閱？",
                "取消後不可再啟用、恢復或變更方案。工作空間及操作紀錄保留，方便核對。此操作不會刪除資料。",
                "確認取消",
                true,
              );
            }}
          >
            <ShieldAlert />
            取消訂閱
          </button>
        )}
      </div>
      {sub.status !== "cancelled" && (
        <div className="plan-change">
          <label>
            目標方案
            <select
              disabled={busy}
              value={target}
              onChange={(e) => setTarget(e.target.value as PlanName)}
            >
              {Object.entries(demoPlans).map(([id, plan]) => (
                <option key={id} value={id}>
                  {plan.label} · {plan.limit.toLocaleString("en-US")} 間公司
                </option>
              ))}
            </select>
          </label>
          <button disabled={busy || target === firm.plan} onClick={choosePlan}>
            <ArrowUpCircle />
            變更方案
          </button>
        </div>
      )}
      <p className="fineprint">本機生命周期紀錄 · 不會收款、開票或自動續期。</p>
      <details className="subscription-history">
        <summary>訂閱紀錄 · {sub.history.length}</summary>
        <ul>
          {[...sub.history].reverse().map((entry, i) => (
            <li key={i}>
              <time dateTime={entry.at}>{stamp.format(new Date(entry.at))}</time>
              {movements[entry.event]}
              {entry.event === "plan_changed"
                ? `：${entry.previousPlan ? demoPlans[entry.previousPlan].label : ""} → ${demoPlans[entry.plan].label}`
                : ""}
              {entry.event === "suspended" ? "（手動）" : ""}
            </li>
          ))}
        </ul>
      </details>
      <dialog ref={dialog} aria-labelledby="confirm-title">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!confirmation || busy) return;
            dialog.current?.close();
            onChange(confirmation.command);
          }}
        >
          <h2 id="confirm-title">{confirmation?.title}</h2>
          <p>{confirmation?.text}</p>
          <div className="actions">
            <button
              type="button"
              onClick={() => {
                dialog.current?.close();
                setConfirmation(null);
              }}
            >
              返回
            </button>
            <button
              type="submit"
              disabled={busy}
              className={confirmation?.destructive ? "destructive-button" : "primary"}
            >
              {confirmation?.action}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
