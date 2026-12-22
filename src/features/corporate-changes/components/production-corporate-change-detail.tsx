import { isIssuedAfterFiling } from "../workflow";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { userErrorMessage } from "@/lib/user-error-message";

import { checklistItemText } from "@/lib/checklist-item-label";
import { ChecklistItemLabel } from "@/components/checklist-item-label";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/confirm-action";
import { Select } from "@/components/ui/field";
import { LoadingRows } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/page-header";
import { RecordUnavailable } from "@/components/record-unavailable";
import { StatusPill } from "@/components/status-pill";
import type { StatusTone } from "@/lib/status";
import { parseEntityId } from "@/lib/entity-id";
import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import {
  CaseInlineActionPanel,
  CaseMetaItem,
  CaseNextActionToggle,
  CaseWorkspaceShell,
} from "@/features/workspace/case-workspace";
import {
  cancelCorporateChangeRequest,
  completeCorporateChangeRequest,
  getCorporateChangeRequest,
  transitionCorporateChangeRequestStatus,
  updateCorporateChangeChecklistItemStatus,
} from "../server-fns";
import {
  CHECKLIST_ITEM_STATUS_LABELS,
  CORPORATE_CHANGE_STATUS_LABELS,
  CORPORATE_CHANGE_TYPE_LABELS,
} from "../labels";
import type { ChecklistItemStatus, CorporateChangeStatus } from "../types";
import {
  buildCorporateChangeGuidance,
  corporateChangeSpecificDetails,
  primaryCorporateChangeValue,
} from "../presentation";
import { formatHKD } from "@/lib/format-money";
import { InternalLink } from "@/components/internal-link";
import { returnLabel } from "@/features/workspace/return-label";

function statusTone(status: CorporateChangeStatus): StatusTone {
  if (status === "Completed") return "green";
  if (status === "Cancelled") return "neutral";
  if (status === "Filed with Registrar") return "blue";
  if (status === "Requested") return "neutral";
  return "yellow";
}

function UnavailableBack({ href }: { href: string }) {
  return <InternalLink href={href}>{returnLabel(href, "返回公司變更")}</InternalLink>;
}

function BackLink({ href }: { href: string }) {
  return (
    <div className="px-4 pt-4 md:px-6 md:pt-6">
      <Button asChild variant="outline" className="min-h-11">
        <InternalLink href={href}>{returnLabel(href, "返回工作")}</InternalLink>
      </Button>
    </div>
  );
}

export function ProductionCorporateChangeDetail({
  requestId,
  returnTo,
}: {
  requestId: string;
  returnTo?: string;
}) {
  const backHref = caseReturnPath(returnTo ?? "/corporate-changes");
  if (parseEntityId(requestId) === null) {
    return <CorporateChangeNotFound backHref={backHref} />;
  }
  return <CorporateChangeDetail requestId={requestId} backHref={backHref} />;
}

function CorporateChangeNotFound({ backHref }: { backHref: string }) {
  return (
    <RecordUnavailable title="找不到公司變更申請" back={<UnavailableBack href={backHref} />} />
  );
}

function CorporateChangeDetail({ requestId, backHref }: { requestId: string; backHref: string }) {
  const queryClient = useQueryClient();
  const [activeSection, setActiveSection] = useState("work");
  const [nextActionOpen, setNextActionOpen] = useState(false);

  const requestQuery = useQuery({
    queryKey: ["corporate-change-request", requestId],
    queryFn: () => getCorporateChangeRequest({ data: { requestId } }),
    retry: false,
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["corporate-change-request", requestId] });
  }

  const updateItem = useMutation({
    mutationFn: (input: { itemId: string; status: ChecklistItemStatus; note: string | null }) =>
      updateCorporateChangeChecklistItemStatus({
        data: { requestId, itemId: input.itemId, status: input.status, note: input.note },
      }),
    onSuccess: invalidate,
    onError: () => toast.error("未能更新清單項目，請再試一次。"),
  });

  const transition = useMutation({
    mutationFn: (toStatus: CorporateChangeStatus) =>
      transitionCorporateChangeRequestStatus({ data: { requestId, toStatus } }),
    onSuccess: () => {
      setNextActionOpen(false);
      toast.success("已更新申請狀態。");
      invalidate();
    },
    onError: () => toast.error("未能更新申請狀態，請再試一次。"),
  });

  const complete = useMutation({
    mutationFn: () => completeCorporateChangeRequest({ data: { requestId } }),
    onSuccess: () => {
      setNextActionOpen(false);
      toast.success("公司變更申請已完成。");
      invalidate();
    },
    onError: (error) => toast.error(userErrorMessage(error, "未能完成此申請，請再試一次。")),
  });

  const cancel = useMutation({
    mutationFn: () => cancelCorporateChangeRequest({ data: { requestId } }),
    onSuccess: () => {
      setNextActionOpen(false);
      toast.success("公司變更申請已取消。");
      invalidate();
    },
    onError: () => toast.error("未能取消此申請，請再試一次。"),
  });

  if (requestQuery.isPending) {
    return (
      <>
        <BackLink href={backHref} />
        <main className="flex-1 space-y-6 p-4 md:p-6">
          <PageHeader eyebrow="工作" title="公司變更申請" />
          <LoadingRows label="正在載入公司變更申請…" rows={6} className="p-6" />
        </main>
      </>
    );
  }

  if (requestQuery.isError) {
    return (
      <RecordUnavailable
        title="公司變更申請無法載入"
        message="未能載入此申請。請稍後再試。"
        back={<UnavailableBack href={backHref} />}
        onRetry={() => void requestQuery.refetch()}
      />
    );
  }

  const request = requestQuery.data;

  if (!request) {
    return <CorporateChangeNotFound backHref={backHref} />;
  }

  const guidance = buildCorporateChangeGuidance(request);
  const requiredItems = request.checklistItems.filter((item) => item.required);
  const verifiedRequired = requiredItems.filter((item) => item.status === "Verified").length;
  const canCancel = request.status !== "Completed" && request.status !== "Cancelled";
  const primaryValue = primaryCorporateChangeValue(request);
  const details = corporateChangeSpecificDetails(request).filter(
    (detail) => detail.value !== primaryValue,
  );
  const nextStatus = guidance.nextStatus;
  const nextStatusLabel = nextStatus ? CORPORATE_CHANGE_STATUS_LABELS[nextStatus] : "";
  const nextActionActionable =
    guidance.kind === "checklist" || (guidance.kind === "advance" && Boolean(nextStatus));
  const nextActionVisible = nextActionOpen && nextActionActionable;
  const inlineChecklistActive = nextActionVisible && guidance.kind === "checklist";
  const actionToggle = nextActionActionable ? (
    <CaseNextActionToggle
      open={nextActionVisible}
      onToggle={() => setNextActionOpen(nextActionVisible ? false : true)}
    />
  ) : null;
  const completeButton =
    request.status !== "Completed" && request.status !== "Cancelled" ? (
      <Button
        type="button"
        variant={guidance.kind === "complete" ? "primary" : "outline"}
        className="min-h-11"
        onClick={() => complete.mutate()}
        disabled={!guidance.canComplete || complete.isPending}
      >
        {complete.isPending ? "處理中…" : "完成"}
      </Button>
    ) : null;
  const actionPanel = nextActionVisible ? (
    <CaseInlineActionPanel
      title={guidance.title}
      description={guidance.description}
      onClose={() => setNextActionOpen(false)}
    >
      {guidance.kind === "checklist" ? (
        guidance.pendingRequired.length === 0 ? (
          <p className="text-sm text-muted-foreground">所有所需文件已核對。</p>
        ) : (
          <div className="divide-y rounded-lg border">
            {guidance.pendingRequired.map((item) => (
              <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <span className="min-w-0 text-sm">
                  <ChecklistItemLabel label={item.itemLabel} />
                  {item.required ? "" : "（選填）"}
                </span>
                <Select
                  size="sm"
                  aria-label={`下一步：${checklistItemText(item.itemLabel)} 狀態`}
                  value={item.status}
                  onChange={(event) =>
                    updateItem.mutate(
                      {
                        itemId: item.id,
                        status: event.target.value as ChecklistItemStatus,
                        note: item.note,
                      },
                      {
                        onSuccess: (updated) => {
                          const stillPending = Array.isArray(updated?.checklistItems)
                            ? buildCorporateChangeGuidance(updated).pendingRequired.length
                            : 0;
                          if (stillPending === 0) setNextActionOpen(false);
                        },
                      },
                    )
                  }
                  disabled={updateItem.isPending}
                >
                  <option value="Missing">{CHECKLIST_ITEM_STATUS_LABELS.Missing}</option>
                  <option value="Received">{CHECKLIST_ITEM_STATUS_LABELS.Received}</option>
                  <option value="Verified">{CHECKLIST_ITEM_STATUS_LABELS.Verified}</option>
                  <option value="Rejected">{CHECKLIST_ITEM_STATUS_LABELS.Rejected}</option>
                </Select>
              </div>
            ))}
          </div>
        )
      ) : guidance.kind === "advance" && nextStatus ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            確認後會將申請狀態更新至「{nextStatusLabel}」。
          </p>
          <Button
            type="button"
            variant="primary"
            className="min-h-11"
            disabled={transition.isPending}
            onClick={() => transition.mutate(nextStatus)}
          >
            {transition.isPending ? "處理中…" : `推進至「${nextStatusLabel}」`}
          </Button>
          {transition.isError ? (
            <p role="alert" className="text-sm text-destructive">
              未能更新申請狀態，請再試一次。
            </p>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{guidance.description}</p>
      )}
    </CaseInlineActionPanel>
  ) : undefined;

  const checklistSection = (
    <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="所需文件">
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
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="min-w-0 text-sm">
                <ChecklistItemLabel label={item.itemLabel} />
                {item.required ? "" : "（選填）"}
                {isIssuedAfterFiling(item.itemLabel) ? (
                  <span className="block text-xs text-muted-foreground">
                    遞交後由政府部門發出，完成申請前核對
                  </span>
                ) : null}
              </span>
              {inlineChecklistActive || !canCancel ? (
                <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
                  {CHECKLIST_ITEM_STATUS_LABELS[item.status]}
                </span>
              ) : (
                <Select
                  size="sm"
                  aria-label={`${checklistItemText(item.itemLabel)} 狀態`}
                  className="shrink-0"
                  value={item.status}
                  onChange={(event) =>
                    updateItem.mutate({
                      itemId: item.id,
                      status: event.target.value as ChecklistItemStatus,
                      note: item.note,
                    })
                  }
                  disabled={updateItem.isPending}
                >
                  <option value="Missing">{CHECKLIST_ITEM_STATUS_LABELS.Missing}</option>
                  <option value="Received">{CHECKLIST_ITEM_STATUS_LABELS.Received}</option>
                  <option value="Verified">{CHECKLIST_ITEM_STATUS_LABELS.Verified}</option>
                  <option value="Rejected">{CHECKLIST_ITEM_STATUS_LABELS.Rejected}</option>
                </Select>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );

  const detailsSection = (
    <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="申請資料">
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
  );

  return (
    <CaseWorkspaceShell
      key={requestId}
      eyebrow="工作"
      title="公司變更申請"
      subtitle={`${request.companyName} · ${CORPORATE_CHANGE_TYPE_LABELS[request.changeType] ?? request.changeType}`}
      backHref={backHref}
      headerActions={
        canCancel ? (
          <ConfirmAction
            title={`取消這宗${CORPORATE_CHANGE_TYPE_LABELS[request.changeType] ?? "公司變更"}申請？`}
            description="申請會標記為已取消，清單及文件會保留作紀錄，但不能再遞交或完成。"
            undoNote="取消後不能復原；如仍需辦理，要重新開立申請。"
            confirmLabel="確認取消申請"
            onConfirm={() => cancel.mutate()}
            trigger={
              <Button
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={cancel.isPending}
              >
                {cancel.isPending ? "處理中…" : "取消申請"}
              </Button>
            }
          />
        ) : undefined
      }
      meta={
        <>
          <CaseMetaItem label="狀態">
            <StatusPill tone={statusTone(request.status)}>
              {CORPORATE_CHANGE_STATUS_LABELS[request.status] ?? request.status}
            </StatusPill>
          </CaseMetaItem>
          <CaseMetaItem label="報價">{formatHKD(request.quotedFee)}</CaseMetaItem>
          {primaryValue ? <CaseMetaItem label="變更內容">{primaryValue}</CaseMetaItem> : null}
        </>
      }
      steps={guidance.steps}
      nextStep={{
        title: guidance.title,
        description: guidance.description,
        action: (
          <>
            {actionToggle}
            {completeButton}
          </>
        ),
        actionPanel,
      }}
      activeSection={activeSection}
      onActiveSectionChange={setActiveSection}
      sections={[
        { key: "work", label: "現在要做", content: checklistSection },
        { key: "details", label: "申請資料", content: detailsSection },
      ]}
    />
  );
}
