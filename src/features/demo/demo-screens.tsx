import { useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { checklistItemText } from "@/lib/checklist-item-label";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { COMPANY_STATUS_LABELS, PAYMENT_STATUS_LABELS } from "@/features/clients/labels";
import { demoCaseReturnPath, demoClientCaseReturnPath } from "./demo-return-path";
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
import { buildIncorporationGuidance } from "@/features/incorporation/presentation";
import type { NarRowDisposition } from "@/features/nar-import/mapping";
import { WORK_ITEM_STATUS_LABELS, workTypeLabel } from "@/features/work-items/labels";
import {
  GuidedWorkQueueCard,
  QueueFilterPanel,
  QueueTriageOverview,
  QueueWorkloadSummary,
  type QueueFilterKey,
} from "@/features/work-items/guided-work-queue";
import { queueActiveFilterLabels } from "@/features/work-items/queue-filter-labels";
import {
  groupQueueTriage,
  receiptExceptionSummary,
  summarizeQueueWorkload,
} from "@/features/work-items/triage";
import {
  queueReturnPath,
  queueViewSearch,
  type QueueViewSearch,
} from "@/features/work-items/queue-view-state";
import { ActionHome } from "@/features/workspace/action-home";
import type { ActionGroupKey, ActionUrgency } from "@/features/workspace/action-model";
import { CaseMetaItem, CaseWorkspaceShell } from "@/features/workspace/case-workspace";
import {
  buildCorporateChangeGuidance,
  corporateChangeSpecificDetails,
  primaryCorporateChangeValue,
} from "@/features/corporate-changes/presentation";
import {
  CompanyWorkspaceShell,
  type CompanyNextStep,
  type CompanyWorkspaceSection,
} from "@/features/workspace/company-workspace";
import {
  demoAnnualReturnCaseView,
  DEMO_ANNUAL_STATUS_LABELS,
  demoActionGroups,
  demoClient,
  demoClients,
  demoCorporateChange,
  demoCorporateChanges,
  demoImportsSnapshot,
  demoIncorporationCase,
  demoIncorporationCases,
  demoOperationsSnapshot,
  demoPilotSnapshot,
  demoWorkQueuePage,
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
  const [activeGroup, setActiveGroup] = useState<ActionGroupKey>("needs-you");
  const groups = useMemo(() => demoActionGroups(), []);

  return (
    <ActionHome
      eyebrow="主頁"
      title="今日工作"
      subtitle="先處理需要你的事，其餘工作已按下一步整理。"
      notice={
        <DemoNote>虛構示範資料。所有提醒保持暫停，開啟案件不會發送訊息或修改正式資料。</DemoNote>
      }
      groups={groups}
      activeGroup={activeGroup}
      onGroupChange={setActiveGroup}
      advancedTools={
        <div className="flex flex-wrap gap-2">
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/annual-returns">查看周年申報總表</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/work-queue">查看工作隊列</Link>
          </Button>
          <Button asChild variant="outline" className="min-h-11">
            <Link to="/clients">查看所有客戶</Link>
          </Button>
        </div>
      }
    />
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

export function DemoClientDetail({ clientId, returnTo }: { clientId: string; returnTo?: string }) {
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

  const safeReturnTo = demoCaseReturnPath(returnTo, "/clients");
  const returnTarget =
    safeReturnTo.startsWith("/today") || safeReturnTo.startsWith("/clients")
      ? safeReturnTo
      : "/clients";
  const returnLabel = safeReturnTo.startsWith("/today") ? "返回今日工作" : "返回客戶";
  const companyCaseReturnTo = demoClientCaseReturnPath(client.id, safeReturnTo);
  const caseItem = demoAnnualReturnCaseView(client.caseId);
  const changes = demoCorporateChanges().filter((change) => change.companyId === client.id);
  const incorporations = demoIncorporationCases().filter(
    (incorporation) => incorporation.companyId === client.id,
  );
  const blockers = caseItem?.blockers ?? [];
  const daysRemaining = caseItem?.daysRemaining ?? null;
  const urgency: ActionUrgency =
    daysRemaining === null
      ? "normal"
      : daysRemaining < 0
        ? "overdue"
        : daysRemaining === 0
          ? "today"
          : daysRemaining <= 7
            ? "soon"
            : "normal";
  const nextAction = caseItem?.nextAction ?? "核對公司資料";
  const filed = caseItem?.filed ?? false;
  const ready = caseItem?.readyForInternalApproval ?? false;
  const documentOutstanding = blockers.some(
    (blocker) => blocker.type === "document" || blocker.type === "signature",
  );
  const paymentOutstanding = blockers.some((blocker) => blocker.type === "payment");
  const dueLabel =
    daysRemaining === null
      ? undefined
      : daysRemaining < 0
        ? `已逾期 ${-daysRemaining} 日`
        : daysRemaining === 0
          ? "今日到期"
          : `尚餘 ${daysRemaining} 日`;

  const nextStep: CompanyNextStep = filed
    ? {
        title: "周年申報已遞交",
        description: "此公司目前沒有需要你跟進的周年申報工作。",
        steps: [
          { label: "確認公司資料", state: "done" },
          { label: "收集文件", state: "done" },
          { label: "核對付款", state: "done" },
          { label: "核對交件", state: "done" },
        ],
      }
    : {
        title: nextAction,
        description: ready
          ? "請只在系統內核對交件套件及人手批准；示範模式不會向外部遞交。"
          : blockers.length > 0
            ? blockers
                .slice(0, 2)
                .map((blocker) => blocker.label)
                .join("、")
            : "文件及付款資料已齊備，可繼續核對下一步。",
        dueLabel,
        urgency,
        steps: [
          { label: "確認公司資料", state: "done" },
          { label: "收集文件", state: documentOutstanding ? "current" : "done" },
          {
            label: "核對付款",
            state: paymentOutstanding ? (documentOutstanding ? "upcoming" : "current") : "done",
          },
          { label: "核對交件", state: ready ? "current" : "upcoming" },
        ],
        ...(caseItem
          ? {
              action: {
                label: ready ? "核對交件套件" : "開啟周年申報",
                target: { kind: "annual-return" as const, id: caseItem.id },
              },
            }
          : {}),
      };

  const sections: CompanyWorkspaceSection[] = [
    {
      key: "overview",
      label: "概覽",
      content: (
        <WorkspacePanel title="公司資料">
          <dl className="grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-3">
            {[
              ["公司狀態", COMPANY_STATUS_LABELS[client.status]],
              ["負責同事", client.ownerName],
              ["團隊", client.teamName],
              ["成立日期", formatDate(client.incorporationDate)],
              ["周年申報基準日", formatDate(client.annualReturnBasisDate)],
              ["公司秘書", client.companySecretary],
              ["註冊辦事處", client.registeredOffice],
              ["聯絡人", `${client.contactName} · ${client.phone}`],
              ["付款狀態", PAYMENT_STATUS_LABELS[client.paymentStatus]],
            ].map(([label, value]) => (
              <div key={label} className="rounded-lg bg-muted/35 px-3 py-2.5">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="mt-1 break-words font-medium text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </WorkspacePanel>
      ),
    },
    {
      key: "filings",
      label: "周年申報",
      content: (
        <WorkspacePanel title="周年申報案件">
          {caseItem ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium">{caseItem.companyName}</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {DEMO_ANNUAL_STATUS_LABELS[caseItem.status]} · 到期日{" "}
                    {formatDate(caseItem.dueDate)}
                  </p>
                </div>
                <Button asChild variant="outline" className="min-h-11">
                  <Link
                    to="/annual-returns/$id"
                    params={{ id: caseItem.id }}
                    search={{ returnTo: companyCaseReturnTo }}
                  >
                    開啟周年申報案件
                  </Link>
                </Button>
              </div>
              <div className="rounded-lg bg-muted/35 p-3 text-sm">
                <p className="font-medium">{nextAction}</p>
                <p className="mt-1 text-muted-foreground">
                  {blockers.length > 0
                    ? blockers.map((blocker) => blocker.label).join("、")
                    : "目前沒有阻礙事項。"}
                </p>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">尚未有周年申報案件。</p>
          )}
        </WorkspacePanel>
      ),
    },
    {
      key: "documents",
      label: "文件",
      content: (
        <WorkspacePanel title="文件清單">
          {caseItem?.documents.length ? (
            <div className="divide-y">
              {caseItem.documents.map((document) => (
                <div
                  key={document.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm"
                >
                  <span>{checklistItemText(document.label)}</span>
                  <span
                    className={
                      document.received
                        ? "rounded-full bg-status-green-soft px-2.5 py-1 text-xs text-status-green-text"
                        : "rounded-full bg-status-yellow-soft px-2.5 py-1 text-xs text-status-yellow-text"
                    }
                  >
                    {document.received ? "已收到" : "尚欠"}
                  </span>
                </div>
              ))}
              <div className="pt-3">
                <Button asChild variant="outline" className="min-h-11">
                  <Link to="/documents" search={{ caseId: client.caseId }}>
                    查看案件文件
                  </Link>
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">尚未有文件紀錄。</p>
          )}
        </WorkspacePanel>
      ),
    },
    {
      key: "payments",
      label: "付款",
      content: (
        <WorkspacePanel title="付款">
          <div className="flex flex-wrap items-center justify-between gap-4 text-sm">
            <div>
              <p className="text-lg font-semibold">
                HK${client.invoiceAmount.toLocaleString("en-HK")}
              </p>
              <p className="mt-1 text-muted-foreground">
                {PAYMENT_STATUS_LABELS[client.paymentStatus]}
              </p>
            </div>
            <span
              className={
                client.paymentStatus === "Payment received"
                  ? "rounded-full bg-status-green-soft px-3 py-1 text-xs font-medium text-status-green-text"
                  : "rounded-full bg-status-yellow-soft px-3 py-1 text-xs font-medium text-status-yellow-text"
              }
            >
              {client.paymentStatus === "Payment received" ? "款項已確認" : "仍待核對"}
            </span>
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            付款證據及金額以周年申報案件內的覆核紀錄為準。
          </p>
        </WorkspacePanel>
      ),
    },
    {
      key: "changes",
      label: "公司變更",
      content: (
        <WorkspacePanel title="公司變更及註冊">
          {changes.length === 0 && incorporations.length === 0 ? (
            <p className="text-sm text-muted-foreground">目前沒有公司變更或註冊案件。</p>
          ) : (
            <div className="divide-y">
              {changes.map((change) => (
                <div
                  key={change.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium">{CORPORATE_CHANGE_TYPE_LABELS[change.changeType]}</p>
                    <p className="text-xs text-muted-foreground">
                      {CORPORATE_CHANGE_STATUS_LABELS[change.status]} · 到期日{" "}
                      {formatDate(change.dueDate)}
                    </p>
                  </div>
                  <Button asChild variant="outline" className="min-h-11">
                    <Link
                      to="/corporate-changes/$id"
                      params={{ id: change.id }}
                      search={{ returnTo: companyCaseReturnTo }}
                    >
                      開啟公司變更
                    </Link>
                  </Button>
                </div>
              ))}
              {incorporations.map((incorporation) => (
                <div
                  key={incorporation.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <div>
                    <p className="font-medium">公司註冊 · {incorporation.proposedCompanyNameEn}</p>
                    <p className="text-xs text-muted-foreground">
                      {INCORPORATION_STATUS_LABELS[incorporation.status]}
                    </p>
                  </div>
                  <Button asChild variant="outline" className="min-h-11">
                    <Link
                      to="/incorporation/$id"
                      params={{ id: incorporation.id }}
                      search={{ returnTo: companyCaseReturnTo }}
                    >
                      開啟公司註冊
                    </Link>
                  </Button>
                </div>
              ))}
            </div>
          )}
        </WorkspacePanel>
      ),
    },
    {
      key: "history",
      label: "歷史",
      content: (
        <WorkspacePanel title="最近紀錄">
          {caseItem?.timeline.length ? (
            <ol className="space-y-3">
              {caseItem.timeline.map((event) => (
                <li key={event.id} className="rounded-lg border bg-background px-3 py-2.5 text-sm">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{event.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {formatDateTime(event.createdAt)}
                    </span>
                  </div>
                  <p className="mt-1 text-muted-foreground">{event.detail}</p>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-sm text-muted-foreground">尚未有紀錄。</p>
          )}
        </WorkspacePanel>
      ),
    },
  ];

  return (
    <CompanyWorkspaceShell
      key={client.id}
      title={client.companyName}
      crNumber={client.crNumber}
      brNumber={client.brNumber}
      statusLabel={COMPANY_STATUS_LABELS[client.status]}
      ownerName={client.ownerName}
      teamName={client.teamName}
      notice={<DemoNote>這是虛構客戶資料，只供本機檢視。提醒保持暫停。</DemoNote>}
      headerActions={
        <Button asChild variant="outline" className="min-h-11">
          <a href={returnTarget}>{returnLabel}</a>
        </Button>
      }
      nextStep={nextStep}
      sections={sections}
    />
  );
}

function WorkspacePanel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border bg-card p-4 md:p-5">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <div className="mt-4">{children}</div>
    </section>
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
  search: controlledSearch,
  onSearchChange,
}: {
  initialView?: DemoWorkQueueView;
  search?: QueueViewSearch;
  onSearchChange?: (next: QueueViewSearch) => void;
} = {}) {
  const [localSearch, setLocalSearch] = useState<QueueViewSearch>(() =>
    queueViewSearch({ view: initialView }),
  );
  const activeSearch = controlledSearch ?? localSearch;
  const { view, owner, workType, sla, priority, status, q, sort, group } = activeSearch;
  const effectiveSla = view === "breached" ? ("breach" as const) : sla;
  const updateSearch = (patch: Partial<QueueViewSearch>) => {
    const next = queueViewSearch({ ...activeSearch, ...patch, cursor: undefined });
    if (onSearchChange) onSearchChange(next);
    else setLocalSearch(next);
  };
  const page = useMemo(
    () => demoWorkQueuePage({ view, owner, workType, sla, priority, status, q, sort }),
    [view, owner, workType, sla, priority, status, q, sort],
  );
  const triageGroups = useMemo(() => groupQueueTriage(page.items), [page.items]);
  const shownGroups =
    group === "all"
      ? triageGroups.filter((candidate) => candidate.count > 0)
      : triageGroups.filter((candidate) => candidate.key === group && candidate.count > 0);
  const workload = summarizeQueueWorkload(
    group === "all" ? page.items : shownGroups.flatMap((candidate) => candidate.items),
  );
  const ownerLabel = page.owners.find((candidate) => candidate.id === owner);
  const activeFilters = queueActiveFilterLabels({
    owner,
    ownerLabel: ownerLabel ? `${ownerLabel.name} · ${ownerLabel.teamName}` : null,
    workType,
    effectiveSla,
    breachedView: view === "breached",
    priority,
    status,
    q,
    group,
  });
  const returnTo = queueReturnPath(activeSearch);

  return (
    <main className="min-w-0 flex-1 space-y-5 p-4 md:p-6">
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
      <QueueTriageOverview
        groups={triageGroups}
        selected={group}
        scopeLabel="此示範頁"
        onSelect={(next) => updateSearch({ group: next })}
      />
      <div className="grid gap-3 border-b border-border pb-4 lg:grid-cols-[auto_1fr_minmax(16rem,20rem)] lg:items-end">
        <label className="text-sm">
          排序
          <Select
            aria-label="工作排序"
            value={sort}
            onChange={(event) =>
              updateSearch({
                sort: event.target.value === "priority" ? "priority" : "deadline",
              })
            }
            className="mt-1"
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
              onClick={() => updateSearch({ view: value })}
            >
              {label}
            </Button>
          ))}
        </nav>
        <label className="block w-full lg:w-80">
          <span className="sr-only">搜尋工作隊列</span>
          <Input
            value={q}
            onChange={(event) => updateSearch({ q: event.target.value })}
            placeholder="搜尋案件或工作類型"
            className="w-full"
          />
        </label>
      </div>
      <QueueFilterPanel
        owner={owner}
        workType={workType}
        effectiveSla={effectiveSla}
        priority={priority}
        status={status}
        breachedView={view === "breached"}
        owners={page.owners.map((candidate) => ({
          value: candidate.id,
          label: `${candidate.name} · ${candidate.teamName}`,
        }))}
        workTypes={page.workTypes}
        activeFilters={activeFilters}
        onFilterChange={(key: QueueFilterKey, value) =>
          updateSearch({ [key]: value } as Partial<QueueViewSearch>)
        }
        onReset={() =>
          updateSearch({
            owner: "all",
            workType: "all",
            sla: "all",
            priority: "all",
            status: "all",
            q: "",
            group: "all",
          })
        }
      />
      <QueueWorkloadSummary
        summary={workload}
        scopeLabel={group === "all" ? "此示範頁" : "目前分流"}
      />
      <section aria-label="工作項目" className="divide-y divide-border">
        {page.items.length === 0 || shownGroups.length === 0 ? (
          <p className="px-3 py-10 text-center text-sm text-muted-foreground">
            {group !== "all" ? "此示範分流沒有符合的工作項目。" : "此示範檢視沒有符合的工作項目。"}
          </p>
        ) : (
          <div className="space-y-4">
            {shownGroups.map((triageGroup) => (
              <section
                key={triageGroup.key}
                aria-labelledby={`demo-work-queue-${triageGroup.key}`}
                className="overflow-hidden rounded-xl border border-border bg-card shadow-sm"
              >
                <div className="border-b border-border bg-muted/25 px-4 py-3">
                  <h2 id={`demo-work-queue-${triageGroup.key}`} className="text-sm font-semibold">
                    {triageGroup.label}
                  </h2>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    {triageGroup.description} · {triageGroup.count} 項
                  </p>
                </div>
                <div className="divide-y divide-border">
                  {triageGroup.items.map((item) => {
                    const receiptSummary = receiptExceptionSummary(item.businessContext);
                    const blockerSummary = receiptSummary
                      ? `${receiptSummary}${item.blocker ? ` · ${item.blocker}` : ""}`
                      : item.blocker;
                    return (
                      <GuidedWorkQueueCard
                        key={item.id}
                        item={item}
                        companyName={item.companyName}
                        nextStep={item.title}
                        caseLink={
                          item.caseType === "corporate_change_request"
                            ? { to: "/corporate-changes/$id", id: item.caseId }
                            : { to: "/annual-returns/$id", id: item.caseId }
                        }
                        returnTo={returnTo}
                        workTypeText={workTypeLabel(item.workType)}
                        ownerLabel={item.ownerName ?? "未分配"}
                        ownerTeamName={item.ownerTeamName}
                        statusLabel={WORK_ITEM_STATUS_LABELS[item.status]}
                        priority={item.priority}
                        slaState={item.escalationState}
                        slaDueText={formatDateTime(item.slaDueAt)}
                        secondaryDueLabel={
                          item.caseType === "annual_return" ? "法定申報日" : "目標日期"
                        }
                        secondaryDueText={
                          item.filingDueDate ? formatDate(item.filingDueDate) : null
                        }
                        blockerSummary={blockerSummary}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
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

export function DemoIncorporationDetailScreen({
  caseId,
  returnTo,
}: {
  caseId: string;
  returnTo?: string;
}) {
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

  const guidance = buildIncorporationGuidance(caseItem);
  const requiredItems = caseItem.checklist.filter((item) => item.required);
  const verifiedRequired = requiredItems.filter((item) => item.status === "Verified").length;
  const statusClass =
    caseItem.status === "Completed"
      ? "bg-status-green-soft text-status-green-text"
      : caseItem.status === "Ready to file" || caseItem.status === "Filed with Registrar"
        ? "bg-status-blue-soft text-status-blue-text"
        : "bg-status-yellow-soft text-status-yellow-text";

  return (
    <CaseWorkspaceShell
      key={caseId}
      eyebrow="案件與客戶"
      title={caseItem.proposedCompanyNameEn}
      subtitle={caseItem.proposedCompanyNameZh ?? undefined}
      backHref={demoCaseReturnPath(returnTo ?? "/incorporation", "/incorporation")}
      backLabel="返回"
      notice={
        <p className="rounded-md bg-status-yellow-soft px-3 py-2 text-sm text-status-yellow-text">
          這是虛構公司註冊案件，只供本機檢視。示範模式不能推進狀態或完成受理，也不會建立公司紀錄。
        </p>
      }
      meta={
        <>
          <CaseMetaItem label="狀態">
            <span
              className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusClass}`}
            >
              {INCORPORATION_STATUS_LABELS[caseItem.status]}
            </span>
          </CaseMetaItem>
          <CaseMetaItem label="負責同事">
            {caseItem.ownerName} · {caseItem.teamName}
          </CaseMetaItem>
          <CaseMetaItem label="目標完成日">
            {formatDate(caseItem.targetCompletionDate)}
          </CaseMetaItem>
        </>
      }
      steps={guidance.steps}
      nextStep={{
        title: guidance.title,
        description: `${guidance.description} 示範模式只供檢視。`,
      }}
      sections={[
        {
          key: "work",
          label: "現在要做",
          content: (
            <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司註冊文件">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold">所需文件</h2>
                <span className="text-sm text-muted-foreground">
                  已核對 {verifiedRequired}/{requiredItems.length}
                </span>
              </div>
              <div className="divide-y">
                {caseItem.checklist.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">此案件暫未有清單項目。</p>
                ) : (
                  caseItem.checklist.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <span className="min-w-0 text-sm">{checklistItemText(item.itemLabel)}</span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                        {INCORPORATION_CHECKLIST_LABELS[item.status]}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          ),
        },
        {
          key: "details",
          label: "案件資料",
          content: (
            <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司註冊資料">
              <h2 className="font-display text-lg font-semibold">公司註冊資料</h2>
              <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                {[
                  ["註冊辦事處", caseItem.proposedRegisteredOffice],
                  ["公司秘書", caseItem.proposedCompanySecretary],
                  ["註冊資本", `HKD ${caseItem.registeredCapital.toLocaleString("en-US")}`],
                  ["業務性質", caseItem.businessNature],
                  ["開立日期", formatDate(caseItem.createdAt)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-lg bg-muted/35 px-3 py-2.5">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className="mt-1 break-words font-medium text-foreground">{value}</dd>
                  </div>
                ))}
              </dl>
            </section>
          ),
        },
      ]}
    />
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

export function DemoCorporateChangeDetailScreen({
  requestId,
  returnTo,
}: {
  requestId: string;
  returnTo?: string;
}) {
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

  const guidance = buildCorporateChangeGuidance(request);
  const requiredItems = request.checklistItems.filter((item) => item.required);
  const verifiedRequired = requiredItems.filter((item) => item.status === "Verified").length;
  const primaryValue = primaryCorporateChangeValue(request);
  const details = corporateChangeSpecificDetails(request).filter(
    (detail) => detail.value !== primaryValue,
  );
  const statusClass =
    request.status === "Completed"
      ? "bg-status-green-soft text-status-green-text"
      : request.status === "Cancelled" || request.status === "Requested"
        ? "bg-muted text-muted-foreground"
        : request.status === "Filed with Registrar"
          ? "bg-status-blue-soft text-status-blue-text"
          : "bg-status-yellow-soft text-status-yellow-text";

  return (
    <CaseWorkspaceShell
      key={requestId}
      eyebrow="案件與客戶"
      title="公司變更申請"
      subtitle={CORPORATE_CHANGE_TYPE_LABELS[request.changeType]}
      backHref={demoCaseReturnPath(returnTo ?? "/corporate-changes", "/corporate-changes")}
      backLabel="返回"
      notice={
        <p className="rounded-md bg-status-yellow-soft px-3 py-2 text-sm text-status-yellow-text">
          這是虛構公司變更申請，只供本機檢視。示範模式不能完成或取消申請，也不會改動公司紀錄。
        </p>
      }
      meta={
        <>
          <CaseMetaItem label="公司">{request.companyName}</CaseMetaItem>
          <CaseMetaItem label="狀態">
            <span
              className={`inline-flex rounded-full px-2.5 py-1 text-xs font-medium ${statusClass}`}
            >
              {CORPORATE_CHANGE_STATUS_LABELS[request.status]}
            </span>
          </CaseMetaItem>
          <CaseMetaItem label="報價">{`HKD ${request.quotedFee.toLocaleString("en-US")}`}</CaseMetaItem>
          <CaseMetaItem label="負責同事">{request.ownerName}</CaseMetaItem>
          <CaseMetaItem label="期限">{formatDate(request.dueDate)}</CaseMetaItem>
          {primaryValue ? <CaseMetaItem label="變更內容">{primaryValue}</CaseMetaItem> : null}
        </>
      }
      steps={guidance.steps}
      nextStep={{
        title: guidance.title,
        description: `${guidance.description} 示範模式只供檢視。`,
      }}
      sections={[
        {
          key: "work",
          label: "現在要做",
          content: (
            <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司變更文件">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-display text-lg font-semibold">所需文件</h2>
                <span className="text-sm text-muted-foreground">
                  已核對 {verifiedRequired}/{requiredItems.length}
                </span>
              </div>
              <div className="divide-y">
                {request.checklistItems.length === 0 ? (
                  <p className="py-3 text-sm text-muted-foreground">此申請暫未有清單項目。</p>
                ) : (
                  request.checklistItems.map((item) => (
                    <div
                      key={item.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3"
                    >
                      <span className="min-w-0 text-sm">
                        {checklistItemText(item.itemLabel)}
                        {item.required ? "" : "（選填）"}
                      </span>
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                        {CORPORATE_CHECKLIST_LABELS[item.status]}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </section>
          ),
        },
        {
          key: "details",
          label: "申請資料",
          content: (
            <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司變更資料">
              <h2 className="font-display text-lg font-semibold">申請資料</h2>
              {details.length > 0 ? (
                <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
                  {details.map((detail) => (
                    <div key={`${detail.label}:${detail.value}`}>
                      <dt className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
                        {detail.label}
                      </dt>
                      <dd className="mt-1 break-words">{detail.value}</dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="mt-4 text-sm text-muted-foreground">
                  未有其他申請詳情；變更內容已顯示於案件摘要。
                </p>
              )}
            </section>
          ),
        },
      ]}
    />
  );
}
