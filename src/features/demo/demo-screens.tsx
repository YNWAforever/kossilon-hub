import { useMemo, useState } from "react";
import { Link } from "@tanstack/react-router";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { WORK_VIEWS, type WorkViewKey } from "@/features/annual-return/work-views";
import { COMPANY_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/features/clients/labels";
import {
  demoClient,
  demoClients,
  demoOperationsSnapshot,
  demoPilotSnapshot,
  demoTodayPage,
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
