import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  BellOff,
  Building2,
  Check,
  ChevronRight,
  CircleAlert,
  Clock3,
  Database,
  HardDrive,
  KeyRound,
  Layers3,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { demoPlans } from "../../src/features/saas-demo/plans";
import { PRODUCT_NAME } from "../../src/lib/brand";
import { steps, stepNames, statuses, templates, type Firm, type Command } from "./model";
import { SubscriptionPanel } from "./subscription-panel";
import { subscriptionStatus } from "./subscriptions";
import { BackupPanel } from "./backup-panel";
import { emptyBackupState, type BackupCommand, type BackupState } from "./backups";

const events = {
  create: "已登記",
  retry: "重試",
  verify: "重新核實",
  passed: "通過",
  failed: "未通過",
  disposed: "已移除本機資源",
};
const help = {
  workspace: "請檢查本機 Docker 及 PostgreSQL 18 映像，然後重試。",
  schema: "請檢查資料庫版本及遷移清單，系統不會覆寫已有資料。",
  identity: "請核對示例管理員與事務所的關聯。",
  storage: "請檢查私人儲存空間的擁有者與權限。",
  verify: "請核對本機容器、資料隔離及提醒狀態。未通過前不能交付。",
};
const format = new Intl.DateTimeFormat("zh-HK", {
  timeZone: "Asia/Hong_Kong",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
function Badge({ f }: { f: Firm }) {
  return <span className={"badge " + f.status}>{statuses[f.status]}</span>;
}
function Details({
  f,
  now,
  busy,
  submit,
  backup,
  submitBackup,
}: {
  f: Firm;
  now: number;
  busy: boolean;
  submit: (c: Command) => void;
  backup: BackupState;
  submitBackup: (c: BackupCommand) => void;
}) {
  const receipt = f.receipt,
    done = receipt ? steps.length : steps.indexOf(f.step);
  const disposed = f.history.at(-1)?.event === "disposed";
  return (
    <section aria-label="工作空間詳情" className="panel details">
      <div className="row">
        <span className="overline">工作空間詳情</span>
        <Badge f={f} />
      </div>
      <h2>{templates[f.firm]}</h2>
      <p className="sub">
        {demoPlans[f.plan].label} · {f.firm.toUpperCase()} · 第 {f.attempt} 次
      </p>
      <div className="row progress">
        <strong>自動開通</strong>
        <span>
          {done} / {steps.length}
        </span>
      </div>
      <ol className="steps">
        {steps.map((s, i) => (
          <li
            key={s}
            className={i < done ? "passed" : i === done ? "current" : ""}
            aria-current={i === done ? "step" : undefined}
          >
            <span>{i < done ? <Check size={14} /> : i + 1}</span>
            {stepNames[s]}
            <small>{i < done ? "完成" : i === done ? statuses[f.status] : "等候"}</small>
          </li>
        ))}
      </ol>
      {f.status === "blocked" && (
        <div className="issue">
          <strong>
            <CircleAlert size={17} />
            {disposed ? "已移除本機資源" : stepNames[f.step] + "未完成"}
          </strong>
          <p>{disposed ? "可再次開通全新的示例工作空間。" : help[f.step]}</p>
          <button
            disabled={busy}
            onClick={() => submit({ action: "retry", id: f.id, attempt: f.attempt })}
          >
            <RefreshCw />
            {disposed ? "再次開通" : "重試此步驟"}
          </button>
        </div>
      )}
      {receipt && (
        <>
          <div className="verified">
            <strong>
              <ShieldCheck size={18} />
              隔離檢查通過
            </strong>
            <p>上次核實時間 {format.format(new Date(f.history.at(-1)!.at))}</p>
            <p>
              提醒已暫停 · {receipt.contacts} 位聯絡人 · {receipt.outbox} 封待發訊息
            </p>
          </div>
          <div className="row verify">
            <span>
              示例公司 {receipt.companies} / {demoPlans[f.plan].limit.toLocaleString("en-US")}
            </span>
            <button
              disabled={busy}
              onClick={() => submit({ action: "verify", id: f.id, attempt: f.attempt })}
            >
              <RefreshCw />
              重新核實
            </button>
          </div>
          <SubscriptionPanel
            key={`${f.id}-${f.subscription.revision}`}
            firm={f}
            now={now}
            busy={busy}
            onChange={submit}
          />
          <details>
            <summary>本機資源</summary>
            <dl>
              {(
                [
                  ["工作空間", receipt.workspace],
                  ["資料庫", receipt.database],
                  ["模擬身份來源", receipt.issuer],
                  ["私人目錄", receipt.storage],
                ] as const
              ).map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
      <BackupPanel firm={f} state={backup} now={now} busy={busy} onChange={submitBackup} />
      <details>
        <summary>操作紀錄 · {f.history.length}</summary>
        <ul>
          {[...f.history].reverse().map((e, i) => (
            <li key={i}>
              <time dateTime={e.at}>{format.format(new Date(e.at))}</time> 第 {e.attempt} 次 ·{" "}
              {stepNames[e.step]} · {events[e.event]}
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
export function Dashboard({ token }: { token: string }) {
  const [firms, setFirms] = useState<Firm[]>([]),
    [backups, setBackups] = useState<BackupState[]>([]),
    [chosen, choose] = useState(""),
    [filter, setFilter] = useState("all"),
    [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const dialog = useRef<HTMLDialogElement>(null);
  const seq = useRef(0);
  const load = useCallback(async () => {
    const n = ++seq.current;
    try {
      const headers = { authorization: "Bearer " + token };
      const [firmsResponse, backupsResponse] = await Promise.all([
        fetch("/firms", { headers }),
        fetch("/backups", { headers }),
      ]);
      if (!firmsResponse.ok || !backupsResponse.ok) throw Error();
      const data: Firm[] = await firmsResponse.json();
      const states: BackupState[] = await backupsResponse.json();
      if (n === seq.current) {
        setFirms(data);
        setBackups(states);
        setNow(Date.now());
        setLoading(false);
        setError("");
      }
    } catch {
      if (n === seq.current) setError("未能讀取最新資料。請重新整理或使用新的管理員連結。");
    }
  }, [token]);
  const working = firms.filter((f) => f.status === "queued" || f.status === "running").length;
  const backupWorking = backups.some((state) => state.snapshots.some((item) => item.job !== null));
  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), working || backupWorking ? 650 : 15000);
    return () => clearInterval(id);
  }, [load, working, backupWorking]);
  const reset = () => {
    setSearch("");
    setFilter("all");
  };
  async function submit(command: Command) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/firms", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!res.ok) throw Error();
      const { id } = await res.json();
      if (command.action === "create") {
        dialog.current?.close();
        reset();
        choose(id);
      }
      await load();
    } catch {
      dialog.current?.close();
      setError("未能確認操作。請重新整理並核對現有紀錄。");
      await load();
    } finally {
      setBusy(false);
    }
  }
  async function submitBackup(command: BackupCommand) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/backups", {
        method: "POST",
        headers: { authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(command),
      });
      if (!res.ok) throw Error();
      await load();
    } catch {
      setError("未能確認備份操作。請重新整理並核對現有紀錄。");
      await load();
    } finally {
      setBusy(false);
    }
  }
  const visible = firms.filter(
    (f) =>
      (filter === "all" ||
        filter === f.status ||
        (filter === "pending" && ["queued", "running"].includes(f.status))) &&
      (f.firm + " " + templates[f.firm]).includes(search.trim().toLowerCase()),
  );
  const current = visible.find((f) => f.id === chosen) ?? visible[0];
  const remaining = Object.entries(templates).filter(
    ([firm]) => !firms.some((f) => f.firm === firm),
  );
  const totals = [
    ["all", "事務所", firms.length],
    ["ready", "已就緒", firms.filter((f) => f.status === "ready").length],
    ["pending", "開通中", working],
    ["blocked", "需處理", firms.filter((f) => f.status === "blocked").length],
  ] as const;
  const subscriptionCounts = (
    ["trialing", "trial_expired", "active", "suspended", "cancelled"] as const
  ).map((state) => ({
    state,
    label: {
      trialing: "試用中",
      trial_expired: "試用到期",
      active: "已啟用",
      suspended: "已暫停",
      cancelled: "已取消",
    }[state],
    count: firms.filter(
      (firm) =>
        firm.status === "ready" && subscriptionStatus(firm.subscription, new Date(now)) === state,
    ).length,
  }));
  return (
    <>
      <header>
        <div className="wrap row">
          <div className="brand">
            <Layers3 />
            {PRODUCT_NAME}
            <span>平台管理</span>
          </div>
          <span className="local">
            <ShieldCheck />
            本機演練
          </span>
        </div>
      </header>
      <main className="wrap">
        <div className="row title">
          <div>
            <h1>事務所管理</h1>
            <p>只使用虛構資料 · 香港時間</p>
          </div>
          <button
            className="primary"
            disabled={busy || loading || !remaining.length}
            onClick={() => dialog.current?.showModal()}
          >
            <Plus />
            新增事務所
          </button>
        </div>
        <div className="metrics">
          {totals.map(([value, label, n]) => (
            <button key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>
              <span>{label}</span>
              <b>{loading ? "—" : n}</b>
            </button>
          ))}
        </div>
        <div className="safety">
          <BellOff />
          提醒已暫停 · 電郵及 WhatsApp 發送已停用
        </div>
        <div className="subscription-summary" aria-label="訂閱概況">
          <strong>訂閱概況</strong>
          {subscriptionCounts.map((item) => (
            <span key={item.state}>
              {item.label} <b>{loading ? "—" : item.count}</b>
            </span>
          ))}
          <small>本機示例，不涉收款</small>
        </div>
        {error && (
          <p role="alert" className="issue">
            {error}
          </p>
        )}
        <div className="layout">
          <section className="panel registry" aria-label="事務所名冊">
            <div className="row">
              <h2>事務所名冊</h2>
              <button className="icon" aria-label="重新整理" onClick={() => void load()}>
                <RefreshCw />
              </button>
            </div>
            <div className="tools">
              <label>
                <Search />
                <input
                  type="search"
                  aria-label="搜尋事務所"
                  placeholder="搜尋名稱或代號"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <select
                aria-label="篩選狀態"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
              >
                {totals.map(([v, label]) => (
                  <option key={v} value={v}>
                    {v === "all" ? "全部狀態" : label}
                  </option>
                ))}
              </select>
            </div>
            <div className="head" aria-hidden="true">
              <span>事務所 / 代號</span>
              <span>方案</span>
              <span>狀態</span>
            </div>
            {visible.map((f) => (
              <button
                key={f.id}
                className="firm"
                aria-pressed={current?.id === f.id}
                onClick={() => choose(f.id)}
              >
                <span>
                  <strong>{templates[f.firm]}</strong>
                  <small>{f.firm.toUpperCase()}</small>
                </span>
                <span className="plan">{demoPlans[f.plan].label}</span>
                <Badge f={f} />
                <ChevronRight />
              </button>
            ))}
            {!visible.length && (
              <div className="empty">
                <Building2 />
                <strong>
                  {loading ? "正在載入…" : firms.length ? "沒有相符的事務所" : "尚未開通事務所"}
                </strong>
                {!loading &&
                  (firms.length ? (
                    <button onClick={reset}>清除篩選</button>
                  ) : (
                    <p>選擇「新增事務所」開始本機演練。</p>
                  ))}
              </div>
            )}
            <footer>
              <span role="status">
                顯示 {visible.length} / {firms.length} 間
              </span>
              {!remaining.length && <span>所有示例均已登記</span>}
            </footer>
          </section>
          {current ? (
            <Details
              key={current.id}
              f={current}
              backup={
                backups.find((item) => item.firmId === current.id) ?? emptyBackupState(current.id)
              }
              now={now}
              submit={submit}
              submitBackup={submitBackup}
              busy={busy}
            />
          ) : (
            <section className="panel overview">
              <h2>獨立工作空間</h2>
              <p>每間事務所均使用獨立的本機資源。</p>
              <p>
                <Database />
                PostgreSQL 申報資料庫
              </p>
              <p>
                <KeyRound />
                模擬身份及管理員
              </p>
              <p>
                <HardDrive />
                私人文件目錄
              </p>
              <p>
                <Clock3 />
                保留進度及重試紀錄
              </p>
            </section>
          )}
        </div>
        <dialog ref={dialog} aria-labelledby="new-title">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              void submit({
                action: "create",
                firm: data.get("firm") as Firm["firm"],
                plan: data.get("plan") as Firm["plan"],
              });
            }}
          >
            <div className="row">
              <h2 id="new-title">開通示例工作空間</h2>
              <button
                className="icon"
                type="button"
                aria-label="關閉"
                onClick={() => dialog.current?.close()}
              >
                <X />
              </button>
            </div>
            <label>
              示例事務所
              <select required name="firm">
                {remaining.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name} · {id.toUpperCase()}
                  </option>
                ))}
              </select>
            </label>
            <label>
              方案
              <select name="plan">
                {Object.entries(demoPlans).map(([id, p]) => (
                  <option key={id} value={id}>
                    {p.label} · {p.limit.toLocaleString("en-US")} 間公司
                  </option>
                ))}
              </select>
            </label>
            <p>將建立一間示例公司及一宗周年申報。提醒保持暫停，不會傳送邀請或收費。</p>
            <div className="actions">
              <button type="button" onClick={() => dialog.current?.close()}>
                取消
              </button>
              <button disabled={busy} className="primary" type="submit">
                確認開通
                <ArrowRight />
              </button>
            </div>
          </form>
        </dialog>
      </main>
    </>
  );
}
