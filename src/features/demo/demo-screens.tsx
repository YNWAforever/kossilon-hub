import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { checklistItemText } from "@/lib/checklist-item-label";
import { WORK_VIEWS, type WorkViewKey } from "@/features/annual-return/work-views";
import { COMPANY_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/features/clients/labels";
import {
  CORPORATE_CHANGE_STATUS_LABELS,
  CORPORATE_CHANGE_TYPE_LABELS,
  CHECKLIST_ITEM_STATUS_LABELS as CORPORATE_CHECKLIST_LABELS,
} from "@/features/corporate-changes/labels";
import type {
  CorporateChangeStatus,
  CorporateChangeType,
} from "@/features/corporate-changes/types";
import {
  CHECKLIST_ITEM_STATUS_LABELS as INCORPORATION_CHECKLIST_LABELS,
  INCORPORATION_STATUS_LABELS,
} from "@/features/incorporation/labels";
import type { IncorporationStatus } from "@/features/incorporation/types";
import type { NarRowDisposition } from "@/features/nar-import/mapping";
import {
  ESCALATION_STATE_LABELS,
  WORK_ITEM_STATUS_LABELS,
  workTypeLabel,
} from "@/features/work-items/labels";
import {
  demoClient,
  demoClients,
  demoCorporateChange,
  demoCorporateChanges,
  demoImportsSnapshot,
  demoIncorporationCase,
  demoIncorporationCases,
  demoOperationsSnapshot,
  demoPilotSnapshot,
  demoTodayPage,
  demoWorkQueuePage,
  type DemoCorporateChange,
  type DemoWorkQueuePriority,
  type DemoWorkQueueSla,
  type DemoWorkQueueSort,
  type DemoWorkQueueStatus,
  type DemoWorkQueueView,
} from "./local-workspace";

function DemoNote({ children }: { children: string }) {
  return (
    <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
      {children}
    </p>
  );
}

export function DemoTodayScreen() {
  const [view, setView] = useState<WorkViewKey>("chaseToday");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"deadline" | "company">("deadline");
  const page = useMemo(() => demoTodayPage({ view, q, sort }), [view, q, sort]);
  const definition = WORK_VIEWS.find((item) => item.key === view)!;

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader eyebrow="今日工作" title="今日工作" />
      <DemoNote>以下是示範案件，只供本機檢視。開啟案件不會寫入正式資料，也不會發送提醒。</DemoNote>
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-sm">
          搜尋今日工作
          <Input className="min-h-11" value={q} onChange={(event) => setQ(event.target.value)} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          排列
          <Select
            className="min-h-11"
            value={sort}
            onChange={(event) => setSort(event.target.value as "deadline" | "company")}
          >
            <option value="deadline">到期日先後</option>
            <option value="company">公司名稱</option>
          </Select>
        </label>
      </div>
      <nav className="flex flex-wrap gap-2" aria-label="今日工作分類">
        {WORK_VIEWS.map((item) => (
          <Button
            key={item.key}
            aria-pressed={item.key === view}
            variant={item.key === view ? "primary" : "outline"}
            className="min-h-11"
            onClick={() => setView(item.key)}
            type="button"
          >
            {item.label} ({page.counts[item.key]})
          </Button>
        ))}
      </nav>
      <section className="rounded-lg border bg-card">
        <div className="border-b p-4">
          <h2 className="text-base font-semibold">{definition.label}</h2>
          <p className="mt-1 text-sm text-muted-foreground">{definition.description}</p>
        </div>
        {page.rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">
            {q ? "此搜尋沒有符合的工作。可清除搜尋或選擇另一分類。" : "現時沒有這一類工作。"}
          </p>
        ) : (
          <div className="divide-y">
            {page.rows.map((row) => (
              <div
                key={row.caseId}
                className="grid gap-2 p-4 text-sm md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_140px_auto] md:items-center"
              >
                <div className="min-w-0">
                  <p className="truncate font-medium">{row.companyName}</p>
                  <p className="text-xs text-muted-foreground">
                    {row.returnYear} · {row.ownerName}
                  </p>
                </div>
                <p className="text-muted-foreground">{row.blocker}</p>
                <p
                  className={
                    row.daysRemaining < 0 ? "text-status-red-text" : "text-muted-foreground"
                  }
                >
                  {row.daysRemaining < 0
                    ? `已逾期 ${-row.daysRemaining} 日`
                    : `尚餘 ${row.daysRemaining} 日`}
                </p>
                <Button asChild className="min-h-11 justify-self-start md:justify-self-end">
                  <Link to="/annual-returns/$id" params={{ id: row.caseId }}>
                    開啟案件
                  </Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
      <p className="text-sm text-muted-foreground">
        公司註冊及公司變更在示範模式沒有另備案件。周年申報的示範案件列於上方。
      </p>
    </main>
  );
}

export function DemoClientRegister() {
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const clients = demoClients().filter(
    (client) =>
      client.companyName.toLowerCase().includes(query) ||
      client.crNumber.toLowerCase().includes(query) ||
      client.brNumber.toLowerCase().includes(query),
  );

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader eyebrow="案件與客戶" title="客戶" />
      <DemoNote>客戶名冊顯示虛構公司。示範模式不能新增或修改客戶。</DemoNote>
      <section className="rounded-lg border bg-card">
        <div className="border-b p-4">
          <Input
            aria-label="搜尋公司名稱、CR 或 BR 號碼"
            placeholder="搜尋公司名稱、CR 或 BR 號碼"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </div>
        {clients.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">沒有符合的示範客戶。</p>
        ) : (
          <div className="divide-y">
            {clients.map((client) => (
              <div
                key={client.id}
                className="grid gap-2 p-4 text-sm md:grid-cols-[minmax(0,1.6fr)_140px_120px_auto] md:items-center"
              >
                <div>
                  <p className="font-medium">{client.companyName}</p>
                  <p className="text-xs text-muted-foreground">
                    {client.crNumber} · {client.brNumber}
                  </p>
                </div>
                <p>{client.ownerName}</p>
                <p>{PAYMENT_STATUS_LABELS[client.paymentStatus]}</p>
                <Button asChild className="min-h-11 justify-self-start md:justify-self-end">
                  <Link to="/clients/$id" params={{ id: client.id }}>
                    開啟
                  </Link>
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

export function DemoClientDetail({ clientId }: { clientId: string }) {
  const client = demoClient(clientId);
  if (!client) {
    return (
      <main className="flex-1 space-y-6 p-6">
        <PageHeader eyebrow="案件與客戶" title="客戶資料" />
        <p role="alert">找不到這間示範客戶。</p>
        <Button asChild variant="outline">
          <Link to="/clients">返回客戶</Link>
        </Button>
      </main>
    );
  }

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader eyebrow="案件與客戶" title={client.companyName} />
      <DemoNote>這是虛構客戶資料，只供本機檢視。提醒保持暫停。</DemoNote>
      <section className="grid gap-3 rounded-lg border bg-card p-4 text-sm md:grid-cols-2">
        <p>CR：{client.crNumber}</p>
        <p>BR：{client.brNumber}</p>
        <p>狀態：{COMPANY_STATUS_LABELS[client.status]}</p>
        <p>負責人：{client.ownerName}</p>
        <p>團隊：{client.teamName}</p>
        <p>付款：{PAYMENT_STATUS_LABELS[client.paymentStatus]}</p>
        <p>周年申報限期：{client.dueDate}</p>
        <p>
          主要聯絡人：{client.contactName} · {client.phone}
        </p>
      </section>
      <Button asChild>
        <Link to="/annual-returns/$id" params={{ id: client.caseId }}>
          開啟周年申報案件
        </Link>
      </Button>
    </main>
  );
}

export function DemoOperationsScreen() {
  const snapshot = demoOperationsSnapshot();
  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="管理"
        title="系統運作"
        subtitle="示範模式顯示虛構排程。所有提醒保持暫停。"
      />
      <DemoNote>{snapshot.note}</DemoNote>
      <section className="rounded-lg border bg-card p-4 text-sm">
        <h2 className="text-base font-semibold">排程</h2>
        <p className="mt-2">
          狀態：<span className="font-medium">{snapshot.scheduler.state}</span>
        </p>
        <p className="mt-1 text-muted-foreground">{snapshot.scheduler.summary}</p>
        <p className="mt-1">已發送訊息：{snapshot.messagesSent}</p>
        <p>提醒：全部暫停</p>
      </section>
      <section className="rounded-lg border bg-card">
        <div className="border-b p-4">
          <h2 className="text-base font-semibold">隊列</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-muted-foreground">
              <tr>
                <th className="px-4 py-2 font-medium">隊列</th>
                <th className="px-4 py-2 font-medium">待處理</th>
                <th className="px-4 py-2 font-medium">已到期</th>
                <th className="px-4 py-2 font-medium">處理中</th>
                <th className="px-4 py-2 font-medium">重試中</th>
                <th className="px-4 py-2 font-medium">已放棄</th>
              </tr>
            </thead>
            <tbody>
              {snapshot.queues.map((queue) => (
                <tr className="border-t" key={queue.label}>
                  <td className="px-4 py-2">{queue.label}</td>
                  <td className="px-4 py-2 tabular-nums">{queue.pending}</td>
                  <td className="px-4 py-2 tabular-nums">{queue.dueNow}</td>
                  <td className="px-4 py-2 tabular-nums">{queue.processing}</td>
                  <td className="px-4 py-2 tabular-nums">{queue.retrying}</td>
                  <td className="px-4 py-2 tabular-nums">{queue.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="rounded-lg border bg-card p-4 text-sm">
        <h2 className="text-base font-semibold">示範公司提醒</h2>
        <ul className="mt-3 space-y-1">
          {snapshot.companies.map((company) => (
            <li key={company.companyName}>{company.companyName} · 提醒已暫停</li>
          ))}
        </ul>
      </section>
    </main>
  );
}

export function DemoPilotScreen({ allowed }: { allowed: boolean }) {
  const snapshot = demoPilotSnapshot();
  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="管理"
        title="試行控制中心"
        subtitle="以虛構資料及受控證據準備設計夥伴試行；不發送訊息或啟動公司提醒。"
      />
      {!allowed ? (
        <p className="rounded-md border bg-card p-4 text-sm">只有有效管理員可管理試行控制。</p>
      ) : (
        <>
          <DemoNote>{snapshot.note}</DemoNote>
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="text-base font-semibold">{snapshot.firmName}</h2>
            <p className="mt-2">已發送訊息：{snapshot.messagesSent}</p>
            <p>提醒：全部暫停</p>
          </section>
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="text-base font-semibold">F1 發佈閘門</h2>
            <p className="mt-1 text-muted-foreground">
              示範模式不宣告試行已可發布。以下閘門全部未通過。
            </p>
            <ul className="mt-3 space-y-1">
              {snapshot.gates.map((gate) => (
                <li key={gate.id}>{gate.label} · 未通過</li>
              ))}
            </ul>
          </section>
          <section className="rounded-lg border bg-card p-4 text-sm">
            <h2 className="text-base font-semibold">示範記分</h2>
            <ul className="mt-3 space-y-1">
              {snapshot.scorecard.map((item) => (
                <li key={item.label}>
                  {item.label}：{item.value}
                </li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}

export function DemoWorkQueueScreen({
  initialView = "mine",
}: { initialView?: DemoWorkQueueView } = {}) {
  const [view, setView] = useState<DemoWorkQueueView>(initialView);
  const [owner, setOwner] = useState("all");
  const [workType, setWorkType] = useState("all");
  const [sla, setSla] = useState<DemoWorkQueueSla>("all");
  const [priority, setPriority] = useState<DemoWorkQueuePriority>("all");
  const [status, setStatus] = useState<DemoWorkQueueStatus>("all");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<DemoWorkQueueSort>("deadline");
  const page = useMemo(
    () => demoWorkQueuePage({ view, owner, workType, sla, priority, status, q, sort }),
    [view, owner, workType, sla, priority, status, q, sort],
  );

  return (
    <main className="min-w-0 flex-1 space-y-4 p-4 md:p-6">
      <PageHeader eyebrow="今日工作" title="工作隊列" subtitle="分配、工作量及 SLA 管控" />
      <DemoNote>
        以下是示範工作隊列，只供本機檢視。開啟案件不會修改正式資料，所有提醒保持暫停。
      </DemoNote>
      <div className="grid grid-cols-2 border-y border-border md:grid-cols-4">
        {[
          ["本頁今日到期", page.metrics.dueToday],
          ["本頁有風險", page.metrics.atRisk],
          ["本頁已逾時", page.metrics.breached],
          ["本頁未分配", page.metrics.unassigned],
        ].map(([label, value]) => (
          <div key={String(label)} className="px-4 py-3">
            <p className="text-xs font-medium uppercase text-muted-foreground">{label}</p>
            <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-4">
        <label className="text-sm">
          排序
          <Select
            aria-label="工作排序"
            value={sort}
            onChange={(event) =>
              setSort(event.target.value === "priority" ? "priority" : "deadline")
            }
          >
            <option value="deadline">SLA 到期</option>
            <option value="priority">優先次序</option>
          </Select>
        </label>
        <nav aria-label="工作隊列檢視" className="flex flex-wrap gap-2">
          {(
            [
              ["mine", "我的工作"],
              ["team", "團隊隊列"],
              ["breached", "已逾時"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              type="button"
              size="sm"
              aria-pressed={view === value}
              variant={view === value ? "primary" : "outline"}
              onClick={() => setView(value)}
            >
              {label}
            </Button>
          ))}
        </nav>
        <label className="block w-full lg:w-80">
          <span className="sr-only">搜尋工作隊列</span>
          <Input
            value={q}
            onChange={(event) => setQ(event.target.value)}
            placeholder="搜尋案件或工作類型"
            className="w-full"
          />
        </label>
      </div>
      <div className="grid gap-2 border-b border-border py-3 sm:grid-cols-2 xl:grid-cols-5">
        <Select
          aria-label="按負責同事篩選"
          size="sm"
          value={owner}
          onChange={(event) => setOwner(event.target.value)}
        >
          <option value="all">全部負責同事</option>
          <option value="unassigned">未分配</option>
          {page.owners.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="按工作類型篩選"
          size="sm"
          value={workType}
          onChange={(event) => setWorkType(event.target.value)}
        >
          <option value="all">全部工作類型</option>
          {page.workTypes.map((value) => (
            <option key={value} value={value}>
              {workTypeLabel(value)}
            </option>
          ))}
        </Select>
        <Select
          aria-label="按 SLA 狀態篩選"
          size="sm"
          value={view === "breached" ? "breach" : sla}
          disabled={view === "breached"}
          onChange={(event) => setSla(event.target.value as DemoWorkQueueSla)}
        >
          <option value="all">全部 SLA 狀態</option>
          <option value="none">{ESCALATION_STATE_LABELS.none}</option>
          <option value="warning">{ESCALATION_STATE_LABELS.warning}</option>
          <option value="breach">{ESCALATION_STATE_LABELS.breach}</option>
          <option value="acknowledged">{ESCALATION_STATE_LABELS.acknowledged}</option>
        </Select>
        <Select
          aria-label="按優先次序篩選"
          size="sm"
          value={priority}
          onChange={(event) => setPriority(event.target.value as DemoWorkQueuePriority)}
        >
          <option value="all">全部優先次序</option>
          <option value="high">高（70 或以上）</option>
          <option value="normal">一般</option>
        </Select>
        <Select
          aria-label="按狀態篩選"
          size="sm"
          value={status}
          onChange={(event) => setStatus(event.target.value as DemoWorkQueueStatus)}
        >
          <option value="all">全部狀態</option>
          <option value="open">{WORK_ITEM_STATUS_LABELS.open}</option>
          <option value="in_progress">{WORK_ITEM_STATUS_LABELS.in_progress}</option>
          <option value="blocked">{WORK_ITEM_STATUS_LABELS.blocked}</option>
        </Select>
      </div>
      <section aria-label="工作項目" className="divide-y divide-border">
        {page.items.length === 0 ? (
          <p className="px-3 py-10 text-center text-sm text-muted-foreground">
            此示範檢視沒有符合的工作項目。
          </p>
        ) : (
          page.items.map((item) => (
            <article
              key={item.id}
              className="grid gap-3 px-3 py-4 text-sm md:grid-cols-[1.4fr_1fr_1fr_auto] md:items-center"
            >
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{item.companyName}</p>
                {item.caseType === "corporate_change_request" ? (
                  <Link
                    to="/corporate-changes/$id"
                    params={{ id: item.caseId }}
                    search={{ returnTo: "/work-queue" }}
                    className="font-medium hover:underline"
                  >
                    {item.title}
                  </Link>
                ) : (
                  <Link
                    to="/annual-returns/$id"
                    params={{ id: item.caseId }}
                    search={{ returnTo: "/work-queue" }}
                    className="font-medium hover:underline"
                  >
                    {item.title}
                  </Link>
                )}
                <p className="text-xs text-muted-foreground">
                  {workTypeLabel(item.workType)} · 優先次序 {item.priority}
                </p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">負責同事</p>
                <p>{item.ownerName ?? "未分配"}</p>
              </div>
              <div>
                <p className="text-xs text-muted-foreground">SLA</p>
                <p>{ESCALATION_STATE_LABELS[item.escalationState]}</p>
                <p className="text-xs text-muted-foreground">{item.slaDueAt.slice(0, 10)}</p>
              </div>
              <div className="md:text-right">
                <p>{WORK_ITEM_STATUS_LABELS[item.status]}</p>
                <p className="text-xs text-muted-foreground">{item.blocker}</p>
              </div>
            </article>
          ))
        )}
      </section>
      <p className="text-sm text-muted-foreground">
        示範工作項目只用於本機示範。正式環境的分配及知悉按鈕在此不會呼叫。
      </p>
    </main>
  );
}

const DEMO_DISPOSITION_LABELS: Record<NarRowDisposition, string> = {
  new: "新增",
  updated: "有更新",
  unchanged: "沒有變動",
  conflict: "衝突（已有同事處理過）",
  invalid: "無法匯入",
  needsCompanyMapping: "未對應公司",
};

const DEMO_DISPOSITION_TONES: Record<NarRowDisposition, string> = {
  new: "bg-status-green-soft text-status-green-text",
  updated: "bg-status-yellow-soft text-status-yellow-text",
  unchanged: "bg-muted text-muted-foreground",
  conflict: "bg-status-orange-soft text-status-orange-text",
  invalid: "bg-status-red-soft text-status-red-text",
  needsCompanyMapping: "bg-status-orange-soft text-status-orange-text",
};

export function DemoImportsScreen() {
  const snapshot = useMemo(() => demoImportsSnapshot(), []);
  const [disposition, setDisposition] = useState<"all" | NarRowDisposition>("all");
  const [q, setQ] = useState("");
  const query = q.trim().toLowerCase();
  const rows = snapshot.rows.filter(
    (row) =>
      (disposition === "all" || row.disposition === disposition) &&
      (!query ||
        row.companyName.toLowerCase().includes(query) ||
        row.externalClientId.toLowerCase().includes(query)),
  );
  const keys: Array<"all" | NarRowDisposition> = [
    "all",
    "new",
    "updated",
    "unchanged",
    "conflict",
    "needsCompanyMapping",
    "invalid",
  ];

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="案件與客戶"
        title="月表匯入"
        subtitle="示範模式只供覆核預覽。所有提醒保持暫停。"
      />
      <DemoNote>{snapshot.note}</DemoNote>
      <section className="rounded-lg border bg-card p-4 text-sm">
        <h2 className="text-base font-semibold">示範月表</h2>
        <p className="mt-1 text-muted-foreground">
          上載及套用只會在正式環境提供。此示範預覽不會建立公司、案件、付款或提醒。
        </p>
      </section>
      <section className="rounded-lg border bg-card">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b p-4">
          <div>
            <h2 className="text-base font-semibold">
              {`${snapshot.fileName} · ${snapshot.sheetName}`}
            </h2>
            <p className="mt-1 text-xs text-muted-foreground">
              {`${snapshot.rows.length} 筆候選記錄 · 申報年度 ${snapshot.returnYear} · 解析器 ${snapshot.parserVersion}`}
            </p>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="示範匯入處置統計">
            {(Object.keys(DEMO_DISPOSITION_LABELS) as NarRowDisposition[]).map((key) => (
              <span
                key={key}
                className={`rounded-md px-2 py-1 text-xs font-medium ${DEMO_DISPOSITION_TONES[key]}`}
              >
                {DEMO_DISPOSITION_LABELS[key]} {snapshot.counts[key]}
              </span>
            ))}
          </div>
        </div>
        <div className="grid gap-3 border-b p-4 md:grid-cols-[minmax(0,1fr)_auto]">
          <Input
            aria-label="搜尋示範匯入列"
            placeholder="搜尋公司名稱或客戶編號"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            {keys.map((key) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant={disposition === key ? "primary" : "outline"}
                aria-pressed={disposition === key}
                onClick={() => setDisposition(key)}
              >
                {key === "all"
                  ? `全部 (${snapshot.rows.length})`
                  : `${DEMO_DISPOSITION_LABELS[key]} (${snapshot.counts[key]})`}
              </Button>
            ))}
          </div>
        </div>
        {rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">沒有符合的示範匯入列。</p>
        ) : (
          <div className="divide-y">
            {rows.map((row) => (
              <div key={row.id} className="space-y-2 p-4 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-medium">{row.companyName}</p>
                    <p className="text-xs text-muted-foreground">
                      {`第 ${row.rowNumber} 行 · 客戶編號 ${row.externalClientId}`}
                    </p>
                  </div>
                  <span
                    className={`rounded-md px-2 py-1 text-xs font-medium ${DEMO_DISPOSITION_TONES[row.disposition]}`}
                  >
                    {DEMO_DISPOSITION_LABELS[row.disposition]}
                  </span>
                </div>
                {row.issues.length > 0 ? (
                  <ul className="list-inside list-disc space-y-1 text-xs text-muted-foreground">
                    {row.issues.map((issue, index) => (
                      <li
                        key={`${row.id}-${index}`}
                        className={
                          issue.severity === "blocking"
                            ? "text-status-red-text"
                            : "text-status-yellow-text"
                        }
                      >
                        {issue.message}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {row.clientId ? (
                  <Link
                    to="/clients/$id"
                    params={{ id: row.clientId }}
                    className="inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline"
                  >
                    查看示範客戶
                  </Link>
                ) : (
                  <p className="text-xs text-muted-foreground">此列未連到示範公司。</p>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
      <section className="rounded-lg border bg-card p-4">
        <h2 className="text-base font-semibold">之前的匯入</h2>
        <div className="mt-3 divide-y">
          {snapshot.previousBatches.map((batch) => (
            <div
              key={batch.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
            >
              <span className="truncate">{`${batch.sourceFileName} · ${batch.sheetName}`}</span>
              <span className="text-xs text-muted-foreground">{`${batch.rowCount} 筆 · 示範紀錄`}</span>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}

export function DemoIncorporationListScreen() {
  const cases = useMemo(() => demoIncorporationCases(), []);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | IncorporationStatus>("all");
  const [owner, setOwner] = useState("all");
  const query = q.trim().toLowerCase();
  const owners = [...new Set(cases.map((caseItem) => caseItem.ownerName))].sort();
  const filtered = cases.filter(
    (caseItem) =>
      (status === "all" || caseItem.status === status) &&
      (owner === "all" || caseItem.ownerName === owner) &&
      (!query ||
        `${caseItem.proposedCompanyNameEn} ${caseItem.proposedCompanyNameZh ?? ""} ${caseItem.ownerName}`
          .toLowerCase()
          .includes(query)),
  );

  return (
    <main className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        eyebrow="案件與客戶"
        title="公司註冊"
        subtitle="新香港公司註冊受理，由開立案件至公司註冊處批核。"
      />
      <DemoNote>
        以下是示範公司註冊案件，只供本機檢視。示範模式不會開立案件、提交文件或發出提醒。
      </DemoNote>
      <section className="grid gap-3 rounded-lg border bg-card p-4 md:grid-cols-3">
        <label className="grid gap-1 text-sm">
          搜尋
          <Input
            aria-label="搜尋公司註冊案件"
            placeholder="搜尋公司名稱、中文名稱或負責同事"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          狀態
          <Select
            aria-label="按公司註冊狀態篩選"
            value={status}
            onChange={(event) => setStatus(event.target.value as "all" | IncorporationStatus)}
          >
            <option value="all">全部狀態</option>
            {(Object.keys(INCORPORATION_STATUS_LABELS) as IncorporationStatus[]).map((key) => (
              <option key={key} value={key}>
                {INCORPORATION_STATUS_LABELS[key]}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid gap-1 text-sm">
          負責同事
          <Select
            aria-label="按公司註冊負責同事篩選"
            value={owner}
            onChange={(event) => setOwner(event.target.value)}
          >
            <option value="all">全部負責同事</option>
            {owners.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </Select>
        </label>
      </section>
      <section aria-label="公司註冊案件" className="rounded-lg border bg-card p-4">
        {filtered.length === 0 ? (
          <p className="text-sm text-muted-foreground">沒有符合篩選的示範公司註冊案件。</p>
        ) : (
          <div className="divide-y">
            {filtered.map((caseItem) => (
              <article
                key={caseItem.id}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div className="min-w-0">
                  <h2 className="break-words font-medium">{caseItem.proposedCompanyNameEn}</h2>
                  {caseItem.proposedCompanyNameZh ? (
                    <p className="text-muted-foreground">{caseItem.proposedCompanyNameZh}</p>
                  ) : null}
                </div>
                <span
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${
                    caseItem.status === "Completed"
                      ? "bg-status-green-soft text-status-green-text"
                      : "bg-status-yellow-soft text-status-yellow-text"
                  }`}
                >
                  {INCORPORATION_STATUS_LABELS[caseItem.status]}
                </span>
                <span className="text-muted-foreground">{caseItem.targetCompletionDate}</span>
                <span className="text-muted-foreground">{caseItem.ownerName}</span>
                <Button asChild size="sm">
                  <Link
                    to="/incorporation/$id"
                    params={{ id: caseItem.id }}
                    search={{ returnTo: "/incorporation" }}
                  >
                    開啟
                  </Link>
                </Button>
              </article>
            ))}
          </div>
        )}
      </section>
    </main>
  );
}

export function DemoIncorporationDetailScreen({ caseId }: { caseId: string }) {
  const caseItem = demoIncorporationCase(caseId);
  if (!caseItem) {
    return (
      <main className="flex-1 space-y-6 p-6">
        <PageHeader eyebrow="案件與客戶" title="公司註冊案件" />
        <p role="alert">找不到這間示範公司註冊案件。</p>
        <Button asChild variant="outline">
          <Link to="/incorporation">返回公司註冊</Link>
        </Button>
      </main>
    );
  }

  return (
    <main className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        eyebrow="案件與客戶"
        title={caseItem.proposedCompanyNameEn}
        subtitle={`目標完成日期 ${caseItem.targetCompletionDate}`}
      />
      <DemoNote>
        這是虛構公司註冊案件，只供本機檢視。示範模式不能推進狀態或完成受理，也不會建立公司紀錄。
      </DemoNote>
      <section className="grid gap-4 rounded-lg border bg-card p-4 text-sm md:grid-cols-3">
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            狀態
          </h2>
          <p className="mt-1 font-medium">{INCORPORATION_STATUS_LABELS[caseItem.status]}</p>
        </div>
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            負責同事／團隊
          </h2>
          <p className="mt-1">
            {caseItem.ownerName} · {caseItem.teamName}
          </p>
        </div>
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            註冊辦事處
          </h2>
          <p className="mt-1">{caseItem.proposedRegisteredOffice}</p>
        </div>
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            公司秘書
          </h2>
          <p className="mt-1">{caseItem.proposedCompanySecretary}</p>
        </div>
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            註冊資本
          </h2>
          <p className="mt-1">{`HKD ${caseItem.registeredCapital.toLocaleString("en-US")}`}</p>
        </div>
        <div>
          <h2 className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
            業務性質
          </h2>
          <p className="mt-1">{caseItem.businessNature}</p>
        </div>
      </section>
      <section className="rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">清單</h2>
        <div className="divide-y">
          {caseItem.checklist.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="min-w-0 text-sm">{checklistItemText(item.itemLabel)}</span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                {INCORPORATION_CHECKLIST_LABELS[item.status]}
              </span>
            </div>
          ))}
        </div>
      </section>
      <div>
        <Button asChild variant="outline">
          <Link to="/incorporation">返回公司註冊</Link>
        </Button>
      </div>
    </main>
  );
}

export function DemoCorporateChangeListScreen() {
  const requests = useMemo(() => demoCorporateChanges(), []);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | CorporateChangeStatus>("all");
  const [changeType, setChangeType] = useState<"all" | CorporateChangeType>("all");
  const query = q.trim().toLowerCase();
  const filtered = requests.filter(
    (request) =>
      (status === "all" || request.status === status) &&
      (changeType === "all" || request.changeType === changeType) &&
      (!query ||
        `${request.companyName} ${CORPORATE_CHANGE_TYPE_LABELS[request.changeType]} ${request.ownerName}`
          .toLowerCase()
          .includes(query)),
  );

  return (
    <main className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        eyebrow="案件與客戶"
        title="公司變更"
        subtitle="公司名稱變更、股份轉讓、高級人員變更及註冊辦事處變更。"
      />
      <DemoNote>
        以下是示範公司變更申請，只供本機檢視。示範模式不會新增申請、提交文件或發出提醒。
      </DemoNote>
      <section className="grid gap-3 rounded-lg border bg-card p-4 md:grid-cols-3">
        <label className="grid gap-1 text-sm">
          搜尋
          <Input
            aria-label="搜尋公司變更申請"
            placeholder="搜尋公司名稱、變更類別或負責同事"
            value={q}
            onChange={(event) => setQ(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          狀態
          <Select
            aria-label="按公司變更狀態篩選"
            value={status}
            onChange={(event) => setStatus(event.target.value as "all" | CorporateChangeStatus)}
          >
            <option value="all">全部狀態</option>
            {(Object.keys(CORPORATE_CHANGE_STATUS_LABELS) as CorporateChangeStatus[]).map((key) => (
              <option key={key} value={key}>
                {CORPORATE_CHANGE_STATUS_LABELS[key]}
              </option>
            ))}
          </Select>
        </label>
        <label className="grid gap-1 text-sm">
          變更類別
          <Select
            aria-label="按公司變更類別篩選"
            value={changeType}
            onChange={(event) => setChangeType(event.target.value as "all" | CorporateChangeType)}
          >
            <option value="all">全部變更類別</option>
            {(Object.keys(CORPORATE_CHANGE_TYPE_LABELS) as CorporateChangeType[]).map((key) => (
              <option key={key} value={key}>
                {CORPORATE_CHANGE_TYPE_LABELS[key]}
              </option>
            ))}
          </Select>
        </label>
      </section>
      <section className="overflow-x-auto rounded-lg border bg-card" aria-label="公司變更申請">
        {filtered.length === 0 ? (
          <p className="p-6 text-sm text-muted-foreground">沒有符合篩選的示範公司變更申請。</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="p-3 font-medium">公司</th>
                <th className="p-3 font-medium">類別</th>
                <th className="p-3 font-medium">狀態</th>
                <th className="p-3 font-medium">報價</th>
                <th className="p-3 font-medium">負責同事</th>
                <th className="p-3 font-medium">期限</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((request) => (
                <tr key={request.id} className="border-b last:border-0">
                  <td className="p-3 font-medium">
                    <Link
                      to="/corporate-changes/$id"
                      params={{ id: request.id }}
                      search={{ returnTo: "/corporate-changes" }}
                      className="break-words underline-offset-4 hover:underline"
                    >
                      {request.companyName}
                    </Link>
                  </td>
                  <td className="p-3">{CORPORATE_CHANGE_TYPE_LABELS[request.changeType]}</td>
                  <td className="p-3">{CORPORATE_CHANGE_STATUS_LABELS[request.status]}</td>
                  <td className="p-3">{`HKD ${request.quotedFee.toLocaleString("en-US")}`}</td>
                  <td className="p-3">{request.ownerName}</td>
                  <td className="p-3">{request.dueDate}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}

function corporateChangeSpecificDetails(request: DemoCorporateChange): Array<{
  label: string;
  value: string;
}> {
  const details: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value) details.push({ label, value });
  };
  if (request.changeType === "name_change") {
    add("現有名稱", request.currentNameEn ?? request.currentNameZh);
    add("新名稱", request.newNameEn ?? request.newNameZh);
  }
  if (request.changeType === "share_transfer") {
    if (request.sharesTransferred !== null) {
      add("轉讓股份", `${request.sharesTransferred.toLocaleString("en-US")} 股`);
    }
    if (request.consideration !== null) {
      add("代價", `HKD ${request.consideration.toLocaleString("en-US")}`);
    }
    if (request.stampDutyAmount !== null) {
      add("印花稅", `HKD ${request.stampDutyAmount.toLocaleString("en-US")}`);
    }
    add("承讓人", request.transfereeNewShareholderName ?? request.transfereeShareholdingId);
  }
  if (request.changeType === "officer_change") {
    const actionLabels = {
      appoint: "委任",
      resign: "辭任",
      detail_change: "資料變更",
    } as const;
    add("人員行動", request.officerAction ? actionLabels[request.officerAction] : null);
    add(
      "新任高級人員類別",
      request.newOfficerType === "director"
        ? "董事"
        : request.newOfficerType === "secretary"
          ? "公司秘書"
          : null,
    );
    add("新任高級人員姓名", request.newOfficerName);
    add("生效日期", request.effectiveDate);
  }
  if (request.changeType === "address_change") {
    add("現有註冊辦事處", request.currentRegisteredOffice);
    add("新註冊辦事處", request.newRegisteredOffice);
  }
  return details;
}

export function DemoCorporateChangeDetailScreen({ requestId }: { requestId: string }) {
  const request = demoCorporateChange(requestId);
  if (!request) {
    return (
      <main className="flex-1 space-y-6 p-6">
        <PageHeader eyebrow="案件與客戶" title="公司變更申請" />
        <p role="alert">找不到這份示範公司變更申請。</p>
        <Button asChild variant="outline">
          <Link to="/corporate-changes">返回公司變更</Link>
        </Button>
      </main>
    );
  }
  const extraDetails = corporateChangeSpecificDetails(request);

  return (
    <main className="flex-1 space-y-6 p-4 md:p-6">
      <PageHeader
        eyebrow="案件與客戶"
        title="公司變更申請"
        subtitle={`${request.companyName} · ${CORPORATE_CHANGE_TYPE_LABELS[request.changeType]}`}
      />
      <DemoNote>
        這是虛構公司變更申請，只供本機檢視。示範模式不能完成或取消申請，也不會改動公司紀錄。
      </DemoNote>
      <section className="rounded-lg border bg-card p-4">
        <dl className="grid gap-4 text-sm md:grid-cols-3">
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              公司
            </dt>
            <dd className="mt-1">{request.companyName}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              變更類別
            </dt>
            <dd className="mt-1">{CORPORATE_CHANGE_TYPE_LABELS[request.changeType]}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              狀態
            </dt>
            <dd className="mt-1">{CORPORATE_CHANGE_STATUS_LABELS[request.status]}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              報價
            </dt>
            <dd className="mt-1">{`HKD ${request.quotedFee.toLocaleString("en-US")}`}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              負責同事
            </dt>
            <dd className="mt-1">{request.ownerName}</dd>
          </div>
          <div>
            <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
              期限
            </dt>
            <dd className="mt-1">{request.dueDate}</dd>
          </div>
          {extraDetails.map((detail) => (
            <div key={detail.label}>
              <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                {detail.label}
              </dt>
              <dd className="mt-1">{detail.value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section className="rounded-lg border bg-card p-4">
        <h2 className="mb-3 text-sm font-semibold">清單</h2>
        <div className="divide-y">
          {request.checklistItems.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="min-w-0 text-sm">
                {checklistItemText(item.itemLabel)}
                {item.required ? "" : "（選填）"}
              </span>
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                {CORPORATE_CHECKLIST_LABELS[item.status]}
              </span>
            </div>
          ))}
        </div>
      </section>
      <div>
        <Button asChild variant="outline">
          <Link to="/corporate-changes">返回公司變更</Link>
        </Button>
      </div>
    </main>
  );
}
