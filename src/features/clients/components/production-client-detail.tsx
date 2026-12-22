import { Button } from "@/components/ui/button";
import { RecordUnavailable } from "@/components/record-unavailable";
import { LoadingRows } from "@/components/ui/skeleton";
import { parseEntityId } from "@/lib/entity-id";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { type ReactNode, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";

import { StatusPill } from "@/components/status-pill";
import type { StatusTone } from "@/lib/status";
import { ClientFormDialog } from "@/components/clients/client-form-dialog";
import { ContactFormDialog } from "@/components/clients/contact-form-dialog";
import { OfficerFormDialog } from "@/components/clients/officer-form-dialog";
import { ShareholdingFormDialog } from "@/components/clients/shareholding-form-dialog";
import { ControllerFormDialog } from "@/components/clients/controller-form-dialog";
import { InspectionRequestFormDialog } from "@/components/clients/inspection-request-form-dialog";
import { ResolveInspectionRequestDialog } from "@/components/clients/resolve-inspection-request-dialog";
import { DeadlinePill } from "@/components/deadline-pill";
import { ConfirmAction } from "@/components/confirm-action";
import { EndRecordDialog } from "@/components/clients/end-record-dialog";
import { annualReturnStatusLabel } from "@/features/annual-return/labels";
import { userErrorMessage } from "@/lib/user-error-message";
import { describeClientTimeline } from "../client-timeline";
import { ServiceSubscriptionsSection } from "./service-subscriptions-section";
import { CompanyReminderPanel } from "@/features/portfolio/company-reminder-panel";
import { refreshReminderViews } from "@/features/portfolio/invalidate";
import type { AuthenticatedActor } from "@/features/auth/types";
import { ClientDocuments, ClientWorkOverview } from "./client-work-overview";
import { useCompanyWorkQuery } from "./company-work-query";
import {
  CompanyWorkspaceShell,
  type CompanyNextStep,
  type CompanyWorkspaceSection,
} from "@/features/workspace/company-workspace";
import type { ActionLinkTarget } from "@/features/workspace/action-model";
import { clientDetailSearch } from "../register-view-state";
import { clientCaseReturnPath } from "../client-return-context";
import {
  ceaseClientController,
  ceaseClientOfficer,
  ceaseClientShareholding,
  getClient,
  listClientAssignmentOptions,
  removeClientContact,
} from "../server-fns";
import type {
  ClientPaymentStatus,
  CompanyContact,
  CompanyStatus,
  SignificantController,
} from "../types";
import type { CompanyWorkItem } from "../company-work";
import {
  COMPANY_STATUS_LABELS,
  CONTROL_BASIS_LABELS,
  OFFICER_TYPE_LABELS,
  PAYMENT_STATUS_LABELS,
  companyWorkStatusLabel,
  companyWorkTitle,
} from "../labels";
import { formatHKD } from "@/lib/format-money";
import { InternalLink } from "@/components/internal-link";
import { returnLabel } from "@/features/workspace/return-label";

type EndTarget = {
  kind: "officer" | "shareholding" | "controller";
  id: string;
  name: string;
  startDate: string;
};

const END_COPY: Record<EndTarget["kind"], { title: string; saved: string; failed: string }> = {
  officer: {
    title: "終止任職：",
    saved: "已終止任職。",
    failed: "未能終止該高級人員的任職，請再試一次。",
  },
  shareholding: {
    title: "終止股權：",
    saved: "已終止股權。",
    failed: "未能終止該股權，請再試一次。",
  },
  controller: {
    title: "終止重要控制人：",
    saved: "已終止重要控制人。",
    failed: "未能終止該重要控制人，請再試一次。",
  },
};

const companyStatusTone: Record<CompanyStatus, StatusTone> = {
  active: "green",
  inactive: "neutral",
};

const paymentStatusTone: Record<ClientPaymentStatus, StatusTone> = {
  "Not invoiced": "neutral",
  "Payment pending": "yellow",
  "Payment received": "green",
  Overdue: "red",
};

export function ProductionClientDetail({
  clientId,
  actorScope,
  returnTo,
}: {
  clientId: string;
  actorScope?: AuthenticatedActor | null;
  returnTo?: string;
}) {
  // A malformed link can never name a client; asking the server only fails
  // its schema validation, which used to read as a temporary outage.
  const safeReturnTo = clientDetailSearch({ returnTo }).returnTo;
  if (parseEntityId(clientId) === null) return <ClientNotFound returnTo={safeReturnTo} />;
  return <ClientDetail clientId={clientId} actorScope={actorScope} returnTo={safeReturnTo} />;
}

function ClientNotFound({ returnTo }: { returnTo: string }) {
  return (
    <RecordUnavailable
      eyebrow="客戶"
      title="找不到客戶"
      back={<InternalLink href={returnTo}>{returnLabel(returnTo, "返回客戶清單")}</InternalLink>}
    />
  );
}

function businessLabel(kind: CompanyWorkItem["kind"]) {
  return {
    annual_return: "周年申報",
    incorporation: "公司註冊",
    corporate_change: "公司變更",
  }[kind];
}

function ClientDetail({
  clientId,
  actorScope,
  returnTo,
}: {
  clientId: string;
  actorScope?: AuthenticatedActor | null;
  returnTo: string;
}) {
  const queryClient = useQueryClient();
  const [isEditOpen, setIsEditOpen] = useState(false);
  const [contactDialog, setContactDialog] = useState<{ open: boolean; contact?: CompanyContact }>({
    open: false,
  });
  const [ending, setEnding] = useState<EndTarget | null>(null);
  const [removingContactId, setRemovingContactId] = useState<string | null>(null);
  const [isOfficerDialogOpen, setIsOfficerDialogOpen] = useState(false);
  const [isShareholdingDialogOpen, setIsShareholdingDialogOpen] = useState(false);
  const [controllerDialog, setControllerDialog] = useState<{
    open: boolean;
    controller?: SignificantController;
  }>({ open: false });
  const [isInspectionDialogOpen, setIsInspectionDialogOpen] = useState(false);
  const [resolvingInspectionRequestId, setResolvingInspectionRequestId] = useState<string | null>(
    null,
  );

  const clientQuery = useQuery({
    queryKey: ["clients", clientId],
    queryFn: () => getClient({ data: { id: clientId } }),
    retry: false,
  });

  const optionsQuery = useQuery({
    queryKey: ["clients", "assignment-options"],
    queryFn: () => listClientAssignmentOptions(),
    retry: false,
  });
  const workQuery = useCompanyWorkQuery(
    clientId,
    actorScope,
    clientQuery.isSuccess && Boolean(clientQuery.data),
  );

  // Reminder and portfolio links arrive with #contacts or
  // #service-subscriptions. Those targets live inside the overview tab, which
  // renders after the client read resolves, so the browser needs an explicit
  // post-render scroll rather than only the initial hash attempt.
  useEffect(() => {
    if (!clientQuery.data || typeof window === "undefined") return;
    function revealTarget() {
      const id = window.location.hash.replace(/^#/, "");
      if (id !== "contacts" && id !== "service-subscriptions") return;
      document.getElementById(id)?.scrollIntoView?.({ block: "start" });
    }
    revealTarget();
    window.addEventListener("hashchange", revealTarget);
    return () => window.removeEventListener("hashchange", revealTarget);
  }, [clientQuery.data, clientId]);

  function invalidate() {
    void refreshReminderViews(queryClient);
  }

  async function handleRemoveContact(contactId: string) {
    setRemovingContactId(contactId);

    try {
      await removeClientContact({ data: { companyId: clientId, contactId } });
      toast.success("已移除聯絡人。");
      invalidate();
    } catch {
      toast.error("未能移除聯絡人，請再試一次。");
    } finally {
      setRemovingContactId(null);
    }
  }

  async function endRecord(target: EndTarget, cessationDate: string): Promise<boolean> {
    const base = { companyId: clientId, cessationDate };
    try {
      if (target.kind === "officer")
        await ceaseClientOfficer({ data: { ...base, officerId: target.id } });
      else if (target.kind === "shareholding")
        await ceaseClientShareholding({ data: { ...base, shareholdingId: target.id } });
      else await ceaseClientController({ data: { ...base, controllerId: target.id } });
      toast.success(END_COPY[target.kind].saved);
      invalidate();
      return true;
    } catch (error) {
      toast.error(userErrorMessage(error, END_COPY[target.kind].failed));
      return false;
    }
  }

  if (clientQuery.isPending) {
    return <LoadingRows label="載入客戶資料中" rows={6} className="p-6" />;
  }

  if (clientQuery.isError) {
    return (
      <RecordUnavailable
        eyebrow="客戶"
        title="客戶資料無法載入"
        message="客戶資料暫時無法載入，請稍後再試。"
        back={<InternalLink href={returnTo}>{returnLabel(returnTo, "返回客戶清單")}</InternalLink>}
        onRetry={() => void clientQuery.refetch()}
      />
    );
  }

  const client = clientQuery.data;

  if (!client) return <ClientNotFound returnTo={returnTo} />;

  const workItems = workQuery.data?.pages.flatMap((page) => page.items) ?? [];
  const nextWork = workItems.find((item) => item.active);
  const neverHadWork = workQuery.isSuccess && workItems.length === 0 && !workQuery.hasNextPage;
  const workOutstanding = workQuery.isPending || workQuery.isError || neverHadWork;
  const nextBusinessLabel = nextWork ? businessLabel(nextWork.kind) : "";
  const nextStep: CompanyNextStep = nextWork
    ? {
        title: `繼續處理${nextBusinessLabel}`,
        description:
          nextWork.paymentStatus &&
          ["Payment pending", "Overdue", "Not invoiced"].includes(nextWork.paymentStatus)
            ? `付款待跟進（${PAYMENT_STATUS_LABELS[nextWork.paymentStatus as ClientPaymentStatus] ?? nextWork.paymentStatus}）。`
            : nextWork.status === "Documents pending"
              ? "文件待收或待覆核，先查看案件需要補交或核對的文件。"
              : `案件狀態：${companyWorkStatusLabel(nextWork)}。`,
        ...(nextWork.dueDate ? { dueLabel: `到期日 ${formatDate(nextWork.dueDate)}` } : {}),
        steps: [
          { label: "確認公司資料", state: "done" },
          { label: `處理${nextBusinessLabel}`, state: "current" },
          { label: "完成及歸檔", state: "upcoming" },
        ],
        action: {
          label: "開啟下一個案件",
          target: {
            kind:
              nextWork.kind === "annual_return"
                ? ("annual-return" as const)
                : nextWork.kind === "incorporation"
                  ? ("incorporation" as const)
                  : ("corporate-change" as const),
            id: nextWork.id,
            returnTo: clientCaseReturnPath(clientId, returnTo),
          } satisfies ActionLinkTarget,
        },
      }
    : {
        title: workQuery.isPending
          ? "正在整理下一步"
          : workQuery.isError
            ? "暫時未能整理下一步"
            : neverHadWork
              ? "尚未開立案件"
              : "目前沒有待處理工作",
        description: workQuery.isPending
          ? "正在讀取此公司的案件及工作狀態。"
          : workQuery.isError
            ? "案件資料暫時未能讀取，請在公司工作分區重試。"
            : neverHadWork
              ? "核對公司資料及登記冊後，可在周年申報或公司變更開立第一宗案件。"
              : "此公司目前沒有正在進行中的案件，已完成的紀錄可在各分區查看。",
        steps: [
          { label: "確認公司資料", state: "done" },
          {
            label: "處理案件",
            state: workOutstanding ? "current" : "done",
          },
          {
            label: "完成及歸檔",
            state: workOutstanding ? "upcoming" : "done",
          },
        ],
      };
  const paymentWork = workItems.filter((item) => item.paymentStatus);
  const sections: CompanyWorkspaceSection[] = [
    {
      key: "overview",
      label: "概覽",
      content: (
        <div className="space-y-4">
          {optionsQuery.isError ? (
            <p role="status" className="text-sm text-status-yellow-text">
              負責同事及團隊選項暫時無法載入，載入前未能編輯客戶。
            </p>
          ) : null}

          <section className="grid gap-4 rounded-xl border bg-card p-4 md:grid-cols-3">
            <Detail
              label="狀態"
              value={
                <StatusPill tone={companyStatusTone[client.status]}>
                  {COMPANY_STATUS_LABELS[client.status]}
                </StatusPill>
              }
            />
            <Detail label="負責同事" value={client.ownerName} />
            <Detail label="團隊" value={client.teamName} />
            <Detail label="成立日期" value={formatDate(client.incorporationDate)} />
            <Detail label="周年申報基準日" value={formatDate(client.annualReturnBasisDate)} />
            <Detail label="註冊辦事處" value={client.registeredOffice} />
            <Detail label="公司秘書" value={client.companySecretary} />
            <Detail
              label="最近付款"
              value={
                client.paymentStatus ? (
                  <StatusPill tone={paymentStatusTone[client.paymentStatus]}>
                    {PAYMENT_STATUS_LABELS[client.paymentStatus]}
                  </StatusPill>
                ) : (
                  "尚未有案件"
                )
              }
            />
          </section>

          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">高級人員</h2>
              <Button size="sm" onClick={() => setIsOfficerDialogOpen(true)}>
                委任高級人員
              </Button>
            </div>
            <div className="divide-y">
              {client.officers.map((officer) => (
                <div key={officer.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {officer.name}
                      <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
                        {OFFICER_TYPE_LABELS[officer.officerType]}
                      </span>
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      委任日期 {formatDate(officer.appointmentDate)}
                      {officer.cessationDate
                        ? ` · 終止日期 ${formatDate(officer.cessationDate)}`
                        : ""}
                      {officer.identificationNumber ? ` · ${officer.identificationNumber}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusPill tone={officer.cessationDate ? "neutral" : "green"}>
                      {officer.cessationDate ? "已終止" : "在任"}
                    </StatusPill>
                    {!officer.cessationDate ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() =>
                          setEnding({
                            kind: "officer",
                            id: officer.id,
                            name: officer.name,
                            startDate: officer.appointmentDate,
                          })
                        }
                      >
                        終止
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
              {client.officers.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">未有高級人員紀錄。</p>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">股東</h2>
              <Button size="sm" onClick={() => setIsShareholdingDialogOpen(true)}>
                記錄股權
              </Button>
            </div>
            <div className="divide-y">
              {client.shareholdings.map((shareholding) => (
                <div key={shareholding.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{shareholding.shareholderName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {shareholding.numberOfShares} 股（{shareholding.shareClass}）· 配發日期{" "}
                      {formatDate(shareholding.allotmentDate)}
                      {shareholding.cessationDate
                        ? ` · 終止日期 ${formatDate(shareholding.cessationDate)}`
                        : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusPill tone={shareholding.cessationDate ? "neutral" : "green"}>
                      {shareholding.cessationDate ? "已終止" : "有效"}
                    </StatusPill>
                    {!shareholding.cessationDate ? (
                      <Button
                        variant="destructive"
                        size="sm"
                        onClick={() =>
                          setEnding({
                            kind: "shareholding",
                            id: shareholding.id,
                            name: shareholding.shareholderName,
                            startDate: shareholding.allotmentDate,
                          })
                        }
                      >
                        終止
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
              {client.shareholdings.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">未有股權紀錄。</p>
              ) : null}
            </div>
          </section>

          <div id="service-subscriptions" className="scroll-mt-24">
            <ServiceSubscriptionsSection companyId={client.id} />
          </div>

          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">重要控制人</h2>
              <Button size="sm" onClick={() => setControllerDialog({ open: true })}>
                記錄重要控制人
              </Button>
            </div>
            <div className="divide-y">
              {client.significantControllers.map((controller) => (
                <div key={controller.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{controller.controllerName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      登記日期 {formatDate(controller.registeredDate)}
                      {controller.cessationDate
                        ? ` · 終止日期 ${formatDate(controller.cessationDate)}`
                        : ""}
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {controller.controlBases.map((basis) => (
                        <span
                          key={basis}
                          className="rounded-full bg-muted px-2 py-0.5 text-[10px] uppercase text-muted-foreground"
                        >
                          {CONTROL_BASIS_LABELS[basis] ?? basis.replaceAll("_", " ")}
                        </span>
                      ))}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {controller.registerUpdateDueDate ? (
                      <DeadlinePill dueDate={controller.registerUpdateDueDate} />
                    ) : null}
                    <StatusPill tone={controller.cessationDate ? "neutral" : "green"}>
                      {controller.cessationDate ? "已終止" : "有效"}
                    </StatusPill>
                    {!controller.cessationDate ? (
                      <>
                        <Button
                          size="sm"
                          onClick={() => setControllerDialog({ open: true, controller })}
                        >
                          編輯資料
                        </Button>
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() =>
                            setEnding({
                              kind: "controller",
                              id: controller.id,
                              name: controller.controllerName,
                              startDate: controller.registeredDate,
                            })
                          }
                        >
                          終止
                        </Button>
                      </>
                    ) : null}
                  </div>
                </div>
              ))}
              {client.significantControllers.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">未有重要控制人紀錄。</p>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">查閱要求</h2>
              <Button size="sm" onClick={() => setIsInspectionDialogOpen(true)}>
                記錄查閱要求
              </Button>
            </div>
            <div className="divide-y">
              {client.inspectionRequests.map((request) => (
                <div key={request.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{request.requesterName}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {request.requesterAuthority} · 要求日期 {formatDate(request.requestDate)}
                      {request.resolutionNote ? ` · ${request.resolutionNote}` : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <StatusPill tone={request.resolvedAt ? "green" : "yellow"}>
                      {request.resolvedAt ? "已處理" : "待處理"}
                    </StatusPill>
                    {!request.resolvedAt ? (
                      <Button size="sm" onClick={() => setResolvingInspectionRequestId(request.id)}>
                        處理
                      </Button>
                    ) : null}
                  </div>
                </div>
              ))}
              {client.inspectionRequests.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">未有查閱要求紀錄。</p>
              ) : null}
            </div>
          </section>

          <section id="contacts" className="scroll-mt-24 rounded-xl border bg-card p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">聯絡人</h2>
              <Button size="sm" onClick={() => setContactDialog({ open: true })}>
                新增聯絡人
              </Button>
            </div>
            <CompanyReminderPanel
              key={JSON.stringify([actorScope, clientId, client.reminderRevision])}
              companyId={clientId}
              active={client.remindersEnabled}
              canManage={actorScope?.role === "Admin" && actorScope.active && !!actorScope.userId}
            />
            <div className="divide-y">
              {client.contacts.map((contact) => (
                <div key={contact.id} className="flex items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {contact.name}
                      {contact.isPrimary ? (
                        <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-[10px] uppercase text-muted-foreground">
                          主要
                        </span>
                      ) : null}
                    </p>
                    <p className="truncate text-xs text-muted-foreground">
                      {contact.role} · {contact.email ?? contact.phone ?? "未有聯絡資料"}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2">
                    <Button size="sm" onClick={() => setContactDialog({ open: true, contact })}>
                      編輯
                    </Button>
                    <ConfirmAction
                      title={`移除聯絡人「${contact.name}」？`}
                      description={
                        contact.isPrimary
                          ? "此人是主要聯絡人；移除後，自動提醒會暫停。"
                          : "此人之後不會再出現在聯絡人清單。"
                      }
                      undoNote="移除後不能復原；如有需要，要重新新增聯絡人。"
                      confirmLabel="確認移除"
                      onConfirm={() => void handleRemoveContact(contact.id)}
                      trigger={
                        <Button
                          variant="destructive"
                          size="sm"
                          disabled={removingContactId === contact.id}
                        >
                          移除
                        </Button>
                      }
                    />
                  </div>
                </div>
              ))}
              {client.contacts.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">未有聯絡人紀錄。</p>
              ) : null}
            </div>
          </section>
        </div>
      ),
    },
    {
      key: "filings",
      label: "周年申報",
      content: (
        <ClientWorkOverview
          query={workQuery}
          companyId={clientId}
          returnTo={returnTo}
          kinds={["annual_return"]}
          title="周年申報"
        />
      ),
    },
    {
      key: "documents",
      label: "文件",
      content: <ClientDocuments companyId={clientId} actorScope={actorScope} returnTo={returnTo} />,
    },
    {
      key: "payments",
      label: "付款",
      content: (
        <section className="space-y-3 rounded-xl border bg-card p-4 md:p-5">
          <h2 className="font-display text-lg font-semibold">付款</h2>
          {client.paymentStatus ? (
            <p className="text-sm">
              最近付款狀態：
              <StatusPill tone={paymentStatusTone[client.paymentStatus]}>
                {PAYMENT_STATUS_LABELS[client.paymentStatus]}
              </StatusPill>
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">尚未有付款紀錄。</p>
          )}
          {workQuery.isPending ? <p role="status">付款案件載入中…</p> : null}
          {workQuery.isError ? (
            <p role="alert">付款案件未能載入；以下只顯示最近付款摘要。</p>
          ) : null}
          <div className="divide-y">
            {paymentWork.map((item) => (
              <div
                key={`payment:${item.kind}:${item.id}`}
                className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
              >
                <div>
                  <p className="font-medium">
                    {item.kind === "annual_return" ? "周年申報" : businessLabel(item.kind)} ·{" "}
                    {companyWorkTitle(item)}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {item.paymentStatus
                      ? (PAYMENT_STATUS_LABELS[item.paymentStatus as ClientPaymentStatus] ??
                        item.paymentStatus)
                      : "付款狀態待核對"}
                    {item.amount !== null ? ` · ${formatHKD(item.amount)}` : ""}
                  </p>
                </div>
                <Button asChild size="sm" variant="outline" className="min-h-11">
                  <Link
                    to={
                      item.kind === "annual_return"
                        ? "/annual-returns/$id"
                        : item.kind === "incorporation"
                          ? "/incorporation/$id"
                          : "/corporate-changes/$id"
                    }
                    params={{ id: item.id }}
                    search={{ returnTo: clientCaseReturnPath(clientId, returnTo) }}
                  >
                    開啟案件
                  </Link>
                </Button>
              </div>
            ))}
          </div>
          {workQuery.hasNextPage ? (
            <Button
              disabled={workQuery.isFetchingNextPage}
              onClick={() => void workQuery.fetchNextPage({ cancelRefetch: false })}
            >
              載入更多付款案件
            </Button>
          ) : null}
        </section>
      ),
    },
    {
      key: "changes",
      label: "公司變更",
      content: (
        <ClientWorkOverview
          query={workQuery}
          companyId={clientId}
          returnTo={returnTo}
          kinds={["incorporation", "corporate_change"]}
          title="公司註冊及公司變更"
        />
      ),
    },
    {
      key: "history",
      label: "歷史",
      content: (
        <div className="space-y-4">
          <section className="rounded-xl border bg-card p-4 md:p-5">
            <h2 className="mb-3 font-display text-lg font-semibold">周年申報紀錄</h2>
            <div className="divide-y">
              {client.annualReturnHistory.map((entry) => (
                <div
                  key={entry.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
                >
                  <span>申報年度 {entry.returnYear}</span>
                  <span className="text-muted-foreground">
                    結算日 {formatDate(entry.madeUpDate)}
                  </span>
                  <span className="text-muted-foreground">
                    到期日 {formatDate(entry.filingDueDate)}
                  </span>
                  <span>{annualReturnStatusLabel(entry.currentStatus)}</span>
                  <Button asChild size="sm" className="min-h-11">
                    <Link
                      to="/annual-returns/$id"
                      params={{ id: entry.id }}
                      search={{ returnTo: clientCaseReturnPath(clientId, returnTo) }}
                    >
                      開啟案件
                    </Link>
                  </Button>
                </div>
              ))}
              {client.annualReturnHistory.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">尚未有周年申報案件。</p>
              ) : null}
            </div>
          </section>

          <section className="rounded-xl border bg-card p-4 md:p-5">
            <h2 className="mb-3 font-display text-lg font-semibold">時間線</h2>
            <div className="divide-y">
              {client.timeline.map((entry) => (
                <div key={entry.id} className="py-3 text-sm">
                  <p>{describeClientTimeline(entry.description)}</p>
                  <p className="text-xs text-muted-foreground">
                    {entry.actorName ?? "系統"} · {formatDateTime(entry.createdAt)}
                  </p>
                </div>
              ))}
              {client.timeline.length === 0 ? (
                <p className="py-3 text-sm text-muted-foreground">尚未有活動。</p>
              ) : null}
            </div>
          </section>
        </div>
      ),
    },
  ];

  return (
    <>
      <CompanyWorkspaceShell
        key={clientId}
        title={client.companyName}
        crNumber={client.crNumber}
        brNumber={client.brNumber}
        statusLabel={COMPANY_STATUS_LABELS[client.status]}
        ownerName={client.ownerName}
        teamName={client.teamName}
        nextStep={nextStep}
        sections={sections}
        headerActions={
          <>
            <Button asChild variant="outline" className="min-h-11">
              <InternalLink href={returnTo}>{returnLabel(returnTo, "返回客戶清單")}</InternalLink>
            </Button>
            {optionsQuery.data ? (
              <Button className="min-h-11" onClick={() => setIsEditOpen(true)}>
                編輯客戶
              </Button>
            ) : null}
          </>
        }
      />

      {optionsQuery.data ? (
        <ClientFormDialog
          open={isEditOpen}
          onOpenChange={setIsEditOpen}
          options={optionsQuery.data}
          client={client}
          onSaved={invalidate}
        />
      ) : null}

      <ContactFormDialog
        open={contactDialog.open}
        onOpenChange={(open) => setContactDialog((current) => ({ ...current, open }))}
        companyId={clientId}
        contact={contactDialog.contact}
        onSaved={() => {
          invalidate();
          setContactDialog({ open: false });
        }}
      />

      <OfficerFormDialog
        open={isOfficerDialogOpen}
        onOpenChange={setIsOfficerDialogOpen}
        companyId={clientId}
        onSaved={invalidate}
      />

      <ShareholdingFormDialog
        open={isShareholdingDialogOpen}
        onOpenChange={setIsShareholdingDialogOpen}
        companyId={clientId}
        onSaved={invalidate}
      />

      <ControllerFormDialog
        open={controllerDialog.open}
        onOpenChange={(open) => setControllerDialog((current) => ({ ...current, open }))}
        companyId={clientId}
        controller={controllerDialog.controller}
        onSaved={() => {
          invalidate();
          setControllerDialog({ open: false });
        }}
      />

      {ending ? (
        <EndRecordDialog
          title={`${END_COPY[ending.kind].title}「${ending.name}」？`}
          startDate={ending.startDate}
          onClose={() => setEnding(null)}
          onConfirm={(date) => endRecord(ending, date)}
        />
      ) : null}

      <InspectionRequestFormDialog
        open={isInspectionDialogOpen}
        onOpenChange={setIsInspectionDialogOpen}
        companyId={clientId}
        onSaved={invalidate}
      />

      {resolvingInspectionRequestId ? (
        <ResolveInspectionRequestDialog
          open
          onOpenChange={(open) => {
            if (!open) setResolvingInspectionRequestId(null);
          }}
          companyId={clientId}
          inspectionRequestId={resolvingInspectionRequestId}
          onSaved={() => {
            invalidate();
            setResolvingInspectionRequestId(null);
          }}
        />
      ) : null}
    </>
  );
}

function Detail({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <p className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
        {label}
      </p>
      <div className="mt-1 text-sm">{value}</div>
    </div>
  );
}
