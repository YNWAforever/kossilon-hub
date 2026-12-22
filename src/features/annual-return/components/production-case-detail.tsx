import { isCaseCommandRefusal } from "../command-refusal";
import { FILING_CONFIRMATION_CATEGORIES, PAYMENT_PROOF_CATEGORIES } from "../evidence-file-types";
import { stepBackTarget, isAllowedStatusTransition } from "../workflow";
import { ChecklistItemLabel } from "@/components/checklist-item-label";
import { LoadingRows } from "@/components/ui/skeleton";
import { userErrorMessage } from "@/lib/user-error-message";
import { formatDate, formatDateTime } from "@/lib/format-date";
import { CaseFindings } from "./case-findings";
import { CaseHandoff } from "./case-handoff";
import { caseReturnPath } from "../daily-view-state";
import { readinessForCase } from "../readiness";
import { parseEntityId } from "@/lib/entity-id";
import { CaseParties } from "./case-parties";
import { useEffect, useRef, useState } from "react";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import { StatusPill } from "@/components/status-pill";
import {
  CheckSquare,
  FileCheck2,
  Loader2,
  MessageSquarePlus,
  ReceiptText,
  Send,
  UserRoundCheck,
} from "lucide-react";
import { annualReturnQueryKeys } from "../query-keys";
import { DocumentPicker, StaffPicker } from "./scoped-pickers";
import { createProductionCaseActions } from "./production-case-actions";
import { useAnnualReturnReminderCommand } from "./use-reminder-command";
import {
  getAnnualReturnCase,
  listAnnualReturnCaseHistory,
  listAnnualReturnCaseNotes,
  listAnnualReturnReminderEvidence,
} from "../server-fns";
import { describeCaseHistoryEntry } from "../case-history";
import { buildAnnualCaseGuidance } from "../case-guidance";
import {
  ReminderDeliveryEvidenceList,
  summariseReminderDeliveryEvidence,
} from "./reminder-delivery-evidence";
import {
  CaseInlineActionPanel,
  CaseMetaItem,
  CaseNextActionToggle,
  CaseWorkspaceShell,
} from "@/features/workspace/case-workspace";
import {
  annualReturnStatusLabel,
  checklistStatusLabel,
  paymentStatusLabel,
  riskLevelLabel,
} from "../labels";
import {
  ANNUAL_RETURN_STATUSES,
  type AnnualReturnCase,
  type AnnualReturnStatus,
  type ChecklistStatus,
  type PaymentStatus,
} from "../types";
import { InternalLink } from "@/components/internal-link";
import { returnLabel } from "@/features/workspace/return-label";

type MutationError = Error | null;
type ChecklistMutationInput = {
  itemId: string;
  status: ChecklistStatus;
  documentId: string | null;
};

const paymentStatuses: PaymentStatus[] = [
  "Not invoiced",
  "Payment pending",
  "Payment received",
  "Overdue",
];

function errorMessage(error: MutationError): string | null {
  return error ? userErrorMessage(error) : null;
}

function isUuid(value: string): boolean {
  return parseEntityId(value) !== null;
}

function MutationMessage({ error }: { error: MutationError }) {
  const message = errorMessage(error);
  if (!message) return null;
  return (
    <p role="alert" className="mt-2 text-sm text-destructive">
      {message}
    </p>
  );
}

function PendingIcon({ pending }: { pending: boolean }) {
  return pending ? <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> : null;
}

type CaseDetailProps = {
  caseId: string;
  returnTo?: string;
  actorScope?: string;
  /**
   * Whether an outbound WhatsApp channel exists. Queuing a reminder increments
   * the case's sent counter and flips its status, so offering the control when
   * nothing can carry the message records a reminder that never left the
   * building. Defaults to configured so the demo and existing callers are
   * unchanged; the production route supplies the real answer.
   */
  reminderChannelConfigured?: boolean;
};

export function ProductionAnnualReturnCaseDetail(props: CaseDetailProps) {
  // A truncated or hand-edited link can never name a case. Asking the server
  // anyway only fails schema validation, which the query retried behind an
  // endless loading state before showing the raw validation error.
  if (parseEntityId(props.caseId) === null) return <CaseNotFound returnTo={props.returnTo} />;
  return (
    <CaseDetail key={JSON.stringify([props.caseId, props.actorScope ?? "session"])} {...props} />
  );
}

function CaseNotFound({ returnTo }: Pick<CaseDetailProps, "returnTo">) {
  return (
    <main className="flex-1 space-y-3 p-6">
      <PageHeader eyebrow="工作" title="找不到案件" />
      <Button asChild>
        <InternalLink href={caseReturnPath(returnTo)}>
          {returnLabel(caseReturnPath(returnTo), "返回工作")}
        </InternalLink>
      </Button>
    </main>
  );
}

function CaseDetail({
  caseId,
  returnTo = "/annual-returns",
  actorScope = "session",
  reminderChannelConfigured = true,
}: CaseDetailProps) {
  const queryClient = useQueryClient();
  const actions = createProductionCaseActions(
    caseId,
    undefined,
    () =>
      queryClient.getQueryData<AnnualReturnCase>(annualReturnQueryKeys.detail(caseId))?.readiness
        ?.sourceVersion,
  );
  const caseAlive = useRef(true);
  const uncertainCase = useRef(false);
  const recoveringCase = useRef(false);
  const statusSubmitting = useRef(false);
  const ownerSubmitting = useRef(false);
  const ownerNeedsRead = useRef(false);
  const receiptSubmitting = useRef(false);
  const receiptNeedsRead = useRef(false);
  const [receiptChecked, setReceiptChecked] = useState(false);
  const checklistSubmitting = useRef(new Set<string>());
  const [caseRecovery, setCaseRecovery] = useState<"none" | "required" | "reading" | "failed">(
    "none",
  );
  useEffect(() => {
    caseAlive.current = true;
    return () => {
      caseAlive.current = false;
    };
  }, []);
  const commandKey = [...annualReturnQueryKeys.detail(caseId), "case-command"];
  const pendingCaseCommands = useMutationState({
    filters: { mutationKey: annualReturnQueryKeys.detail(caseId), status: "pending" },
    select: () => true,
  });
  const requireCaseReadback = (error: Error) => {
    if (isCaseCommandRefusal(error)) {
      // Refused, so nothing to verify: stay here, show why, and refresh in case
      // the page was out of date.
      void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.detail(caseId) });
      return;
    }
    uncertainCase.current = true;
    if (caseAlive.current) setCaseRecovery("required");
  };
  const checklistMutationKey = [...annualReturnQueryKeys.detail(caseId), "checklist-mutation"];
  const pendingChecklistItemIds = useMutationState({
    filters: { mutationKey: checklistMutationKey, status: "pending" },
    select: (mutation) => (mutation.state.variables as ChecklistMutationInput | undefined)?.itemId,
  });
  const caseQuery = useQuery({
    queryKey: annualReturnQueryKeys.detail(caseId),
    queryFn: () => getAnnualReturnCase({ data: { id: caseId } }),
  });
  const notesQuery = useQuery({
    queryKey: annualReturnQueryKeys.notes(caseId),
    queryFn: () => listAnnualReturnCaseNotes({ data: { caseId } }),
  });
  const historyQuery = useQuery({
    queryKey: annualReturnQueryKeys.history(caseId),
    queryFn: () => listAnnualReturnCaseHistory({ data: { caseId } }),
  });
  const reminderEvidenceQuery = useQuery({
    queryKey: [...annualReturnQueryKeys.detail(caseId), "reminder-evidence"],
    queryFn: () => listAnnualReturnReminderEvidence({ data: { caseId } }),
  });

  const [ownerId, setOwnerId] = useState("");
  const [nextStatus, setNextStatus] = useState<AnnualReturnStatus>("Upcoming");
  const [paymentStatus, setPaymentStatus] = useState<PaymentStatus>("Payment pending");
  const [paymentProofDocumentId, setPaymentProofDocumentId] = useState("");
  const [note, setNote] = useState("");
  const [stepBackReason, setStepBackReason] = useState("");
  const noteSubmission = useRef<string | null>(null);
  const noteRecovering = useRef(false);
  const [noteRecovery, setNoteRecovery] = useState<"none" | "required" | "reading" | "checked">(
    "none",
  );
  const noteBlocked = noteRecovery === "required" || noteRecovery === "reading";
  const reminderLocked = Boolean(
    caseQuery.data?.lockedAt ||
    caseQuery.data?.completedAt ||
    caseQuery.data?.currentStatus === "Completed",
  );
  const reminder = useAnnualReturnReminderCommand({
    caseId,
    actorScope,
    locked: reminderLocked,
    sendReminder: (input) => actions.sendReminder(input),
    onQueued: () => {
      toast.success("已排入 WhatsApp 提醒。");
      void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.detail(caseId) });
      void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.notifications(caseId) });
    },
  });
  const [filingReference, setFilingReference] = useState("");
  const [confirmationDocumentId, setConfirmationDocumentId] = useState("");
  const [activeSection, setActiveSection] = useState("work");
  const [nextActionOpen, setNextActionOpen] = useState(false);

  const updateCaseCache = (caseItem: AnnualReturnCase) => {
    if (!caseAlive.current) return;
    queryClient.setQueryData(annualReturnQueryKeys.detail(caseId), caseItem);
    void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.all });
  };
  // Commands used to succeed silently: the form simply re-rendered, which
  // left it to the user to spot whether anything happened. Checklist rows are
  // the exception — their status pill changes in place, right where you clicked.
  const updateCaseCacheAndConfirm = (message: string) => (caseItem: AnnualReturnCase) => {
    updateCaseCache(caseItem);
    toast.success(message);
  };

  const ownerMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.assignOwner,
    retry: false,
    onError: (error: Error) => {
      ownerNeedsRead.current = !isCaseCommandRefusal(error);
      requireCaseReadback(error);
    },
    onSettled: () => {
      ownerSubmitting.current = false;
    },
    onSuccess: updateCaseCacheAndConfirm("已分配負責同事。"),
  });
  const statusMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.updateStatus,
    retry: false,
    onError: requireCaseReadback,
    onSettled: () => {
      statusSubmitting.current = false;
    },
    onSuccess: (updated) => {
      updateCaseCacheAndConfirm("已更新案件狀態。")(updated);
      setNextActionOpen(false);
    },
  });
  const stepBackMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.stepBack,
    retry: false,
    onSuccess: (updated) => {
      setStepBackReason("");
      updateCaseCacheAndConfirm("已退回上一步。")(updated);
    },
  });
  const checklistMutation = useMutation({
    mutationKey: checklistMutationKey,
    mutationFn: actions.updateChecklist,
    retry: false,
    onError: requireCaseReadback,
    onSettled: (_data, _error, input) => {
      checklistSubmitting.current.delete(input.itemId);
    },
    onSuccess: updateCaseCache,
  });
  const paymentMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.updatePayment,
    onSuccess: updateCaseCacheAndConfirm("已更新付款。"),
  });
  const noteMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.addNote,
    retry: false,
    onError: () => setNoteRecovery("required"),
    onSuccess: async () => {
      const submittedDraft = noteSubmission.current;
      setNote((current) => (current === submittedDraft ? "" : current));
      setNoteRecovery("none");
      toast.success("已加入備註。");
      await queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.notes(caseId) });
      noteSubmission.current = null;
    },
  });
  const packetMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.submitPacket,
    retry: false,
    onError: requireCaseReadback,
    onSettled: () => {
      statusSubmitting.current = false;
    },
    onSuccess: updateCaseCacheAndConfirm("已準備文件套件。"),
  });
  const receiptMutation = useMutation({
    mutationKey: commandKey,
    mutationFn: actions.acceptReceipt,
    retry: false,
    onError: (error: Error) => {
      receiptNeedsRead.current = !isCaseCommandRefusal(error);
      requireCaseReadback(error);
    },
    onSettled: () => {
      receiptSubmitting.current = false;
    },
    onSuccess: updateCaseCacheAndConfirm("已接納回條。"),
  });

  const caseItem = caseQuery.data;

  useEffect(() => {
    if (!caseItem) return;
    setOwnerId((current) => current || caseItem.ownerId);
    setNextStatus(caseItem.currentStatus);
    setPaymentStatus(caseItem.payment?.status ?? "Not invoiced");
    setPaymentProofDocumentId(
      (current) => current || caseItem.payment?.paymentProofDocumentId || "",
    );
    setFilingReference((current) => caseItem.filingReference ?? current);
    setConfirmationDocumentId((current) => caseItem.confirmationDocumentId ?? current);
  }, [caseItem]);

  async function reconcileCase() {
    if (
      recoveringCase.current ||
      queryClient.isMutating({ mutationKey: annualReturnQueryKeys.detail(caseId) })
    )
      return;
    recoveringCase.current = true;
    setCaseRecovery("reading");
    const queryKey = annualReturnQueryKeys.detail(caseId);
    try {
      await queryClient.cancelQueries({ queryKey, exact: true });
      const fresh = await getAnnualReturnCase({ data: { id: caseId } });
      if (
        !fresh ||
        fresh.id !== caseId ||
        !Array.isArray(fresh.checklist) ||
        !fresh.readiness ||
        typeof fresh.readiness.sourceVersion !== "string" ||
        !fresh.readiness.sourceVersion.trim() ||
        typeof fresh.readiness.readyToPrepare !== "boolean" ||
        typeof fresh.readiness.readyForApproval !== "boolean" ||
        typeof fresh.readiness.readyToTransmit !== "boolean" ||
        !Array.isArray(fresh.readiness.blockers)
      )
        throw new Error("Case readiness unavailable");
      if (ownerNeedsRead.current && !isUuid(fresh.ownerId)) throw new Error("Owner unavailable");
      if (receiptNeedsRead.current) {
        const emptyPair = fresh.filingReference === null && fresh.confirmationDocumentId === null;
        const storedPair =
          typeof fresh.filingReference === "string" &&
          fresh.filingReference.trim() &&
          isUuid(fresh.confirmationDocumentId ?? "");
        if (!emptyPair && !storedPair) throw new Error("Receipt unavailable");
      }
      await queryClient.cancelQueries({ queryKey, exact: true });
      if (!caseAlive.current) return;
      await queryClient.invalidateQueries({
        queryKey: annualReturnQueryKeys.all,
        refetchType: "none",
      });
      if (!caseAlive.current) return;
      queryClient.setQueryData(queryKey, fresh);
      void queryClient.invalidateQueries({ queryKey: annualReturnQueryKeys.history(caseId) });
      if (ownerNeedsRead.current) setOwnerId(fresh.ownerId);
      ownerNeedsRead.current = false;
      ownerMutation.reset();
      if (receiptNeedsRead.current) {
        if (fresh.filingReference !== null && fresh.confirmationDocumentId !== null) {
          setFilingReference(fresh.filingReference);
          setConfirmationDocumentId(fresh.confirmationDocumentId);
        }
        setReceiptChecked(true);
      }
      receiptNeedsRead.current = false;
      receiptMutation.reset();
      checklistMutation.reset();
      statusMutation.reset();
      packetMutation.reset();
      uncertainCase.current = false;
      setCaseRecovery("none");
    } catch {
      if (caseAlive.current) setCaseRecovery("failed");
    } finally {
      recoveringCase.current = false;
    }
  }

  if (caseRecovery !== "none")
    return (
      <main className="flex-1 space-y-3 p-6">
        <PageHeader eyebrow="工作" title="案件操作結果待核實" />
        <p role="alert">案件或清單操作結果未確認。請先重新核對案件及就緒資料，避免重複操作。</p>
        {caseRecovery === "failed" ? (
          <p role="status">尚未核實案件結果。請稍後重新核對；沒有重試寫入。</p>
        ) : null}
        <Button
          type="button"
          disabled={caseRecovery === "reading" || pendingCaseCommands.length > 0}
          onClick={() => void reconcileCase()}
        >
          重新核對案件結果
        </Button>
        <Button asChild>
          <InternalLink href={caseReturnPath(returnTo)}>
            {returnLabel(caseReturnPath(returnTo), "返回工作")}
          </InternalLink>
        </Button>
      </main>
    );

  if (caseQuery.isPending) {
    return <LoadingRows label="正在載入周年申報案件" rows={6} className="p-6" />;
  }

  if (caseQuery.isError) {
    return (
      <main className="flex-1 space-y-3 p-6">
        <PageHeader eyebrow="工作" title="無法載入周年申報案件" />
        <p role="alert" className="text-sm text-destructive">
          {userErrorMessage(caseQuery.error, "未能載入此案件，請稍後再試。")}
        </p>
        <Button
          type="button"
          className="min-h-11"
          disabled={caseQuery.isFetching}
          onClick={() => void caseQuery.refetch({ cancelRefetch: false })}
        >
          重新載入案件資料
        </Button>
        <Button asChild>
          <InternalLink href={caseReturnPath(returnTo)}>
            {returnLabel(caseReturnPath(returnTo), "返回工作")}
          </InternalLink>
        </Button>
      </main>
    );
  }

  if (!caseItem) return <CaseNotFound returnTo={returnTo} />;

  // The server stores this pair once and rejects a different replacement.
  const receiptRecorded =
    caseItem.filingReference !== null || caseItem.confirmationDocumentId !== null;
  const readiness = readinessForCase(caseItem);
  const packetReady = readiness.readyToPrepare && Boolean(readiness.sourceVersion);
  const locked = Boolean(
    caseItem.lockedAt || caseItem.completedAt || caseItem.currentStatus === "Completed",
  );

  // The server prepares a package from one status only.
  const packetStatusReached = isAllowedStatusTransition(caseItem.currentStatus, "NAR1 prepared");
  const packetPrepared =
    ANNUAL_RETURN_STATUSES.indexOf(caseItem.currentStatus) >=
    ANNUAL_RETURN_STATUSES.indexOf("NAR1 prepared");

  const guidance = buildAnnualCaseGuidance(caseItem);

  function nextChecklistStatus(item: AnnualReturnCase["checklist"][number]): ChecklistStatus {
    return item.status === "Missing"
      ? "Received"
      : item.status === "Received" && item.documentId
        ? "Verified"
        : "Missing";
  }

  function checklistActionLabel(status: ChecklistStatus): string {
    return status === "Verified"
      ? "核對證明"
      : status === "Missing"
        ? "標記為缺少"
        : "標記為已收到";
  }

  function submitChecklistItem(item: AnnualReturnCase["checklist"][number], closePanel: boolean) {
    if (uncertainCase.current || checklistSubmitting.current.has(item.id)) return;
    checklistSubmitting.current.add(item.id);
    const nextStatus = nextChecklistStatus(item);
    checklistMutation.mutate(
      {
        itemId: item.id,
        status: nextStatus,
        documentId: nextStatus === "Missing" ? null : item.documentId,
      },
      closePanel
        ? {
            onSuccess: (updated) => {
              const stillPending = Array.isArray(updated?.checklist)
                ? updated.checklist.filter(
                    (candidate) => candidate.required && candidate.status !== "Verified",
                  ).length
                : 0;
              if (stillPending === 0) setNextActionOpen(false);
            },
          }
        : undefined,
    );
  }

  function savePayment(closePanel: boolean) {
    if (
      locked ||
      paymentMutation.isPending ||
      (paymentStatus === "Payment received" && !isUuid(paymentProofDocumentId))
    )
      return;
    paymentMutation.mutate(
      {
        status: paymentStatus,
        paymentProofDocumentId:
          paymentStatus === "Payment received" ? paymentProofDocumentId : null,
      },
      closePanel ? { onSuccess: () => setNextActionOpen(false) } : undefined,
    );
  }

  function preparePacket(closePanel: boolean) {
    if (
      locked ||
      packetMutation.isPending ||
      statusMutation.isPending ||
      !packetReady ||
      uncertainCase.current ||
      statusSubmitting.current
    )
      return;
    statusSubmitting.current = true;
    packetMutation.mutate(
      undefined,
      closePanel ? { onSuccess: () => setNextActionOpen(false) } : undefined,
    );
  }

  function saveReceipt(closePanel: boolean) {
    if (
      locked ||
      receiptRecorded ||
      uncertainCase.current ||
      receiptSubmitting.current ||
      !filingReference.trim() ||
      !isUuid(confirmationDocumentId)
    )
      return;
    receiptSubmitting.current = true;
    setReceiptChecked(false);
    receiptMutation.mutate(
      {
        filingReference: filingReference.trim(),
        confirmationDocumentId,
      },
      closePanel ? { onSuccess: () => setNextActionOpen(false) } : undefined,
    );
  }

  const nextActionActionable = guidance.kind !== "none" && guidance.kind !== "status";
  const nextActionVisible = nextActionOpen && nextActionActionable;
  const inlineDocumentsActive = nextActionVisible && guidance.kind === "documents";
  const inlinePaymentActive = nextActionVisible && guidance.kind === "payment";
  const inlinePacketActive = nextActionVisible && guidance.kind === "packet";
  const inlineReceiptActive = nextActionVisible && guidance.kind === "receipt";

  const nextActionPanel = nextActionVisible ? (
    <CaseInlineActionPanel
      title={guidance.title}
      description={guidance.description}
      onClose={() => setNextActionOpen(false)}
    >
      {guidance.kind === "documents" ? (
        <div className="space-y-3">
          {guidance.pendingRequired.length > 0 ? (
            <div className="divide-y rounded-lg border">
              {guidance.pendingRequired.map((item) => {
                const nextStatus = nextChecklistStatus(item);
                return (
                  <div
                    key={item.id}
                    className="flex flex-wrap items-center justify-between gap-3 p-3"
                  >
                    <div className="min-w-0">
                      <p className="text-sm font-medium">
                        <ChecklistItemLabel label={item.itemLabel} />
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {checklistStatusLabel(item.status)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      disabled={locked || pendingChecklistItemIds.includes(item.id)}
                      onClick={() => submitChecklistItem(item, true)}
                    >
                      <CheckSquare aria-hidden className="h-4 w-4" />
                      {checklistActionLabel(nextStatus)}（下一步）
                    </Button>
                  </div>
                );
              })}
            </div>
          ) : null}
          {guidance.docBlockers.length > 0 ? (
            <ul className="space-y-2 text-sm">
              {guidance.docBlockers.map((blocker, index) => (
                <li key={`${blocker.code}:${index}`}>
                  <span className="text-muted-foreground">
                    {blocker.stage === "prepare" ? "準備" : "批准"}：
                  </span>
                  {blocker.message}
                  {blocker.action !== `/annual-returns/${caseItem.id}` ? (
                    <Button asChild variant="link" className="ml-2 underline">
                      <InternalLink href={blocker.action}>開啟文件</InternalLink>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => {
              setNextActionOpen(false);
              setActiveSection("documents");
            }}
          >
            查看文件與核對
          </Button>
        </div>
      ) : guidance.kind === "payment" ? (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-[12rem_minmax(0,1fr)_auto] md:items-end">
            <label className="grid gap-1 text-sm font-medium">
              下一步付款狀態
              <Select
                aria-label="下一步付款狀態"
                className="w-full"
                value={paymentStatus}
                onChange={(event) => setPaymentStatus(event.target.value as PaymentStatus)}
              >
                {paymentStatuses.map((status) => (
                  <option key={status} value={status}>
                    {paymentStatusLabel(status)}
                  </option>
                ))}
              </Select>
            </label>
            <DocumentPicker
              actorScope={actorScope}
              id="next-payment-proof-document"
              label="下一步付款證明文件"
              caseId={caseItem.id}
              categories={PAYMENT_PROOF_CATEGORIES}
              value={paymentProofDocumentId}
              onChange={setPaymentProofDocumentId}
              disabled={locked || paymentMutation.isPending}
            />
            <Button
              disabled={
                locked ||
                paymentMutation.isPending ||
                (paymentStatus === "Payment received" && !isUuid(paymentProofDocumentId))
              }
              onClick={() => savePayment(true)}
              type="button"
            >
              <PendingIcon pending={paymentMutation.isPending} />
              確認付款更新
            </Button>
          </div>
          <MutationMessage error={paymentMutation.error} />
        </div>
      ) : guidance.kind === "packet" ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            核對後系統會更新案件準備狀態，不會向公司註冊處提交。
          </p>
          <Button
            variant="primary"
            disabled={
              locked || packetMutation.isPending || statusMutation.isPending || !packetReady
            }
            onClick={() => preparePacket(true)}
            type="button"
          >
            <PendingIcon pending={packetMutation.isPending} />
            <FileCheck2 aria-hidden className="h-4 w-4" />
            立即準備套件
          </Button>
          <MutationMessage error={packetMutation.error} />
        </div>
      ) : guidance.kind === "receipt" ? (
        <div className="space-y-3">
          <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] md:items-end">
            <label className="grid gap-1 text-sm font-medium">
              下一步遞交編號
              <Input
                aria-label="下一步遞交編號"
                disabled={locked || receiptRecorded || receiptMutation.isPending}
                className="w-full min-w-0"
                placeholder="遞交編號"
                value={filingReference}
                onChange={(event) => setFilingReference(event.target.value)}
              />
            </label>
            <DocumentPicker
              actorScope={actorScope}
              id="next-confirmation-document"
              label="下一步已核對回條文件"
              caseId={caseItem.id}
              categories={FILING_CONFIRMATION_CATEGORIES}
              value={confirmationDocumentId}
              onChange={setConfirmationDocumentId}
              disabled={locked || receiptRecorded || receiptMutation.isPending}
            />
            <Button
              disabled={
                locked ||
                receiptRecorded ||
                receiptMutation.isPending ||
                !filingReference.trim() ||
                !isUuid(confirmationDocumentId)
              }
              onClick={() => saveReceipt(true)}
              type="button"
            >
              <PendingIcon pending={receiptMutation.isPending} />
              <ReceiptText aria-hidden className="h-4 w-4" />
              接納回條（下一步）
            </Button>
          </div>
          <MutationMessage error={receiptMutation.error} />
        </div>
      ) : (
        <div className="space-y-3">
          {guidance.blockers.length > 0 ? (
            <ul className="space-y-2 text-sm">
              {guidance.blockers.map((blocker, index) => (
                <li key={`${blocker.code}:${index}`}>
                  <span className="text-muted-foreground">
                    {blocker.stage === "prepare"
                      ? "準備"
                      : blocker.stage === "approval"
                        ? "批准"
                        : "送出"}
                    ：
                  </span>
                  {blocker.message}
                  {blocker.action !== `/annual-returns/${caseItem.id}` ? (
                    <Button asChild variant="link" className="ml-2 underline">
                      <InternalLink href={blocker.action}>處理</InternalLink>
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={caseQuery.isFetching}
            onClick={() => void caseQuery.refetch({ cancelRefetch: false })}
          >
            重新核對案件資料
          </Button>
        </div>
      )}
    </CaseInlineActionPanel>
  ) : undefined;

  const stepBackStatus = stepBackTarget(caseItem.currentStatus);
  const caseOperations = locked ? null : (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">案件操作</h2>
      <div className="mt-3 grid gap-3 md:grid-cols-2">
        <div>
          <StaffPicker
            actorScope={actorScope}
            id="owner-id"
            label="負責同事"
            value={ownerId}
            onChange={setOwnerId}
            disabled={locked || ownerMutation.isPending}
          />
          <Button
            className="mt-2"
            disabled={locked || ownerMutation.isPending || !isUuid(ownerId)}
            onClick={() => {
              if (locked || uncertainCase.current || ownerSubmitting.current || !isUuid(ownerId))
                return;
              ownerSubmitting.current = true;
              ownerMutation.mutate(ownerId);
            }}
            type="button"
          >
            <PendingIcon pending={ownerMutation.isPending} />
            <UserRoundCheck aria-hidden className="h-4 w-4" />
            分配
          </Button>
          <MutationMessage error={ownerMutation.error} />
        </div>

        <div>
          <label className="text-sm font-medium" htmlFor="case-status">
            案件狀態
          </label>
          <div className="mt-1 flex gap-2">
            <Select
              id="case-status"
              className="min-w-0 flex-1"
              value={nextStatus}
              onChange={(event) => setNextStatus(event.target.value as AnnualReturnStatus)}
            >
              {ANNUAL_RETURN_STATUSES.filter(
                (status) =>
                  status === caseItem.currentStatus ||
                  isAllowedStatusTransition(caseItem.currentStatus, status),
              ).map((status) => (
                <option key={status} value={status}>
                  {annualReturnStatusLabel(status)}
                </option>
              ))}
            </Select>
            <Button
              disabled={
                locked ||
                statusMutation.isPending ||
                stepBackMutation.isPending ||
                packetMutation.isPending ||
                nextStatus === caseItem.currentStatus
              }
              onClick={() => {
                if (uncertainCase.current || statusSubmitting.current) return;
                statusSubmitting.current = true;
                statusMutation.mutate(nextStatus);
              }}
              type="button"
            >
              <PendingIcon pending={statusMutation.isPending} />
              更新
            </Button>
          </div>
          <MutationMessage error={statusMutation.error} />
        </div>
      </div>
      {stepBackStatus ? (
        <div className="mt-4 rounded-md border p-3">
          <label className="block text-sm font-medium" htmlFor="step-back-reason">
            退回原因
          </label>
          <p className="mt-1 text-xs text-muted-foreground">
            申報表須重做時使用，由管理員、所屬團隊經理或覆核人操作。原因會寫入審計記錄。
          </p>
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <Input
              id="step-back-reason"
              className="min-w-0 flex-1"
              maxLength={500}
              value={stepBackReason}
              onChange={(event) => setStepBackReason(event.target.value)}
            />
            <Button
              type="button"
              disabled={
                !stepBackReason.trim() || stepBackMutation.isPending || statusMutation.isPending
              }
              onClick={() =>
                stepBackMutation.mutate({
                  expectedStatus: caseItem.currentStatus,
                  reason: stepBackReason.trim(),
                })
              }
            >
              <PendingIcon pending={stepBackMutation.isPending} />
              退回至「{annualReturnStatusLabel(stepBackStatus)}」
            </Button>
          </div>
          <MutationMessage error={stepBackMutation.error} />
        </div>
      ) : null}
    </section>
  );

  const checklistSection = (
    <section className="border-b pb-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">必要清單</h2>
        <span className="text-sm text-muted-foreground">
          已核對 {caseItem.checklist.filter((item) => item.status === "Verified").length}/
          {caseItem.checklist.length}
        </span>
      </div>
      <div className="mt-3 divide-y border-y">
        {caseItem.checklist.map((item) => (
          <div key={item.id} className="flex items-center justify-between gap-3 py-3">
            <div>
              <p className="text-sm font-medium">
                <ChecklistItemLabel label={item.itemLabel} />
              </p>
              <p className="text-xs text-muted-foreground">{checklistStatusLabel(item.status)}</p>
            </div>
            {inlineDocumentsActive || locked ? null : (
              <Button
                disabled={locked || pendingChecklistItemIds.includes(item.id)}
                onClick={() => submitChecklistItem(item, false)}
                type="button"
              >
                <CheckSquare aria-hidden className="h-4 w-4" />
                {checklistActionLabel(nextChecklistStatus(item))}
              </Button>
            )}
          </div>
        ))}
      </div>
      <MutationMessage error={checklistMutation.error} />
    </section>
  );

  const paymentSection = (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">付款</h2>
      {locked ? (
        <p className="mt-3 text-sm">
          {paymentStatusLabel(caseItem.payment?.status ?? "Not invoiced")}
        </p>
      ) : inlinePaymentActive ? (
        <p className="mt-3 text-sm text-muted-foreground">
          請使用上方「下一步」確認付款資料，避免重複更新。
        </p>
      ) : (
        <>
          <div className="mt-3 grid gap-3 md:grid-cols-[12rem_minmax(0,1fr)_auto]">
            <Select
              aria-label="付款狀態"
              className="w-full self-end"
              value={paymentStatus}
              onChange={(event) => setPaymentStatus(event.target.value as PaymentStatus)}
            >
              {paymentStatuses.map((status) => (
                <option key={status} value={status}>
                  {paymentStatusLabel(status)}
                </option>
              ))}
            </Select>
            <DocumentPicker
              actorScope={actorScope}
              id="payment-proof-document"
              label="付款證明文件"
              caseId={caseItem.id}
              categories={PAYMENT_PROOF_CATEGORIES}
              value={paymentProofDocumentId}
              onChange={setPaymentProofDocumentId}
              disabled={locked || paymentMutation.isPending}
            />
            <Button
              disabled={
                locked ||
                paymentMutation.isPending ||
                (paymentStatus === "Payment received" && !isUuid(paymentProofDocumentId))
              }
              className="self-end"
              onClick={() => savePayment(false)}
              type="button"
            >
              <PendingIcon pending={paymentMutation.isPending} />
              更新付款
            </Button>
          </div>
          <MutationMessage error={paymentMutation.error} />
        </>
      )}
    </section>
  );

  const packetSection = locked ? null : (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">交件套件</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        先核對當前文件版本及付款證據，再準備套件；準備或下載不等於外部提交。
      </p>
      <ul id="case-blockers" className="mt-2 space-y-1 text-sm" aria-label="交件阻礙事項">
        {readiness.blockers.map((blocker, index) => (
          <li key={`${blocker.code}:${index}`}>
            <span className="text-muted-foreground">
              {blocker.stage === "prepare"
                ? "準備"
                : blocker.stage === "approval"
                  ? "批准"
                  : "送出"}
              ：
            </span>
            {blocker.message}
            {blocker.action !== `/annual-returns/${caseItem.id}` ? (
              <Button asChild variant="link" className="ml-2 underline">
                <InternalLink href={blocker.action}>處理</InternalLink>
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      {inlinePacketActive ? (
        <p className="mt-3 text-sm text-muted-foreground">
          請使用上方「下一步」準備套件，避免重複更新案件狀態。
        </p>
      ) : packetPrepared ? (
        <p className="mt-3 text-sm text-muted-foreground">套件已準備，請於下方覆核及批准。</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              disabled={
                locked ||
                packetMutation.isPending ||
                statusMutation.isPending ||
                !packetReady ||
                !packetStatusReached
              }
              onClick={() => preparePacket(false)}
              type="button"
            >
              <PendingIcon pending={packetMutation.isPending} />
              <FileCheck2 aria-hidden className="h-4 w-4" />
              準備交件套件
            </Button>
          </div>
          {!locked && !packetStatusReached ? (
            <p className="mt-2 text-sm text-muted-foreground">
              案件狀態更新至「{annualReturnStatusLabel("Payment received")}」後，便可準備套件。
            </p>
          ) : null}
          <MutationMessage error={packetMutation.error} />
        </>
      )}
    </section>
  );

  const receiptSection = inlineReceiptActive ? null : locked ? (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">遞交回條</h2>
      <p className="mt-2 break-words text-sm">遞交編號：{caseItem.filingReference ?? "未有登記"}</p>
    </section>
  ) : (
    <section className="pb-2">
      <h2 className="text-base font-semibold">接納遞交回條</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        先在客戶入口以「遞交回條」類別上載公司註冊處回條，掃描後到文件頁核對，便可在此選取。
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
        <label className="block min-w-0 self-end text-sm font-medium">
          遞交編號
          <Input
            disabled={locked || receiptRecorded || receiptMutation.isPending}
            className="mt-1 w-full min-w-0 font-normal"
            value={filingReference}
            onChange={(event) => setFilingReference(event.target.value)}
          />
        </label>
        <DocumentPicker
          actorScope={actorScope}
          id="confirmation-document"
          label="已核對回條文件"
          caseId={caseItem.id}
          categories={FILING_CONFIRMATION_CATEGORIES}
          value={confirmationDocumentId}
          onChange={setConfirmationDocumentId}
          disabled={locked || receiptRecorded || receiptMutation.isPending}
        />
        <Button
          className="self-end"
          disabled={
            locked ||
            receiptRecorded ||
            receiptMutation.isPending ||
            !filingReference.trim() ||
            !isUuid(confirmationDocumentId)
          }
          onClick={() => saveReceipt(false)}
          type="button"
        >
          <PendingIcon pending={receiptMutation.isPending} />
          <ReceiptText aria-hidden className="h-4 w-4" />
          接納回條
        </Button>
      </div>
      {receiptChecked ? (
        <p role="status" className="mt-2 text-sm">
          {receiptRecorded
            ? "案件已有回條登記；請核對以上已儲存記錄。"
            : "案件目前未有回條登記。草稿已保留；如需提交，請再次明確確認。"}
        </p>
      ) : null}
      <MutationMessage error={receiptMutation.error} />
    </section>
  );

  const notesSection = (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">備註</h2>
      {locked ? null : (
        <>
          <Textarea
            aria-label="案件備註"
            className="mt-3 min-h-24 w-full resize-y"
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              if (noteRecovery === "checked") setNoteRecovery("none");
            }}
          />
          <Button
            className="mt-2"
            disabled={locked || noteBlocked || noteMutation.isPending || !note.trim()}
            onClick={() => {
              if (locked || noteBlocked || noteSubmission.current !== null || !note.trim()) return;
              noteSubmission.current = note;
              setNoteRecovery("none");
              noteMutation.mutate(note.trim());
            }}
            type="button"
          >
            <PendingIcon pending={noteMutation.isPending} />
            <MessageSquarePlus aria-hidden className="h-4 w-4" />
            加入備註
          </Button>
        </>
      )}
      {noteBlocked ? (
        <div role="alert" className="mt-2 space-y-2 text-sm text-destructive">
          <p>{userErrorMessage(noteMutation.error, "未能儲存備註。")}</p>
          <p>備註儲存結果未能核實。草稿已保留，請先核對已儲存備註；沒有自動重試寫入。</p>
          <Button
            type="button"
            className="min-h-11"
            disabled={noteRecovery === "reading"}
            onClick={async () => {
              if (noteRecovering.current) return;
              noteRecovering.current = true;
              setNoteRecovery("reading");
              const queryKey = annualReturnQueryKeys.notes(caseId);
              try {
                await queryClient.cancelQueries({ queryKey, exact: true });
                const notes = await listAnnualReturnCaseNotes({ data: { caseId } });
                if (!Array.isArray(notes)) throw new Error("Notes unavailable");
                await queryClient.cancelQueries({ queryKey, exact: true });
                queryClient.setQueryData(queryKey, notes);
                await queryClient.invalidateQueries({
                  queryKey: annualReturnQueryKeys.history(caseId),
                });
                noteMutation.reset();
                noteSubmission.current = null;
                setNoteRecovery("checked");
              } catch {
                setNoteRecovery("required");
              } finally {
                noteRecovering.current = false;
              }
            }}
          >
            重新核對備註結果
          </Button>
        </div>
      ) : null}
      {noteRecovery === "checked" && notesQuery.isSuccess && !notesQuery.isFetching ? (
        <p role="status" className="mt-2 text-sm">
          已重新載入備註。草稿仍保留，請先核對清單，避免重複新增。
        </p>
      ) : null}
      <div className="mt-4 space-y-3">
        {noteBlocked ? null : notesQuery.isPending ? (
          <LoadingRows label="正在載入備註…" rows={2} className="p-0" />
        ) : notesQuery.isError ? (
          <div role="alert" className="space-y-2 text-sm text-destructive">
            <p>{userErrorMessage(notesQuery.error, "未能載入備註。")}</p>
            <Button
              type="button"
              className="min-h-11"
              disabled={notesQuery.isFetching}
              onClick={() => void notesQuery.refetch({ cancelRefetch: false })}
            >
              重新載入備註
            </Button>
          </div>
        ) : notesQuery.data.length === 0 ? (
          <p className="text-sm text-muted-foreground">暫時沒有備註。</p>
        ) : (
          notesQuery.data.map((entry) => (
            <div key={entry.id} className="border-l-2 pl-3">
              <p className="text-sm">{entry.body}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                {formatDateTime(entry.createdAt)}
              </p>
            </div>
          ))
        )}
      </div>
    </section>
  );

  const historySection = (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">審計記錄</h2>
      {historyQuery.isPending ? (
        <LoadingRows label="正在載入記錄…" rows={3} className="mt-3 p-0" />
      ) : historyQuery.isError ? (
        <div role="alert" className="mt-3 space-y-2 text-sm text-destructive">
          <p>{userErrorMessage(historyQuery.error, "未能載入記錄。")}</p>
          <Button
            type="button"
            className="min-h-11"
            disabled={historyQuery.isFetching}
            onClick={() => void historyQuery.refetch({ cancelRefetch: false })}
          >
            重新載入審計記錄
          </Button>
        </div>
      ) : historyQuery.data.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">暫時沒有記錄。</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {[...historyQuery.data]
            .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
            .map((entry) => {
              const { label, description } = describeCaseHistoryEntry(entry);
              const actorName =
                entry.kind === "audit" ? (entry.actorName ?? "系統") : entry.assignedByName;
              return (
                <li key={entry.id} className="border-l-2 pl-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-medium">{label}</p>
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(entry.createdAt)}
                    </p>
                  </div>
                  <p className="mt-1 text-sm text-muted-foreground">{description}</p>
                  <p className="mt-1 text-xs text-muted-foreground">操作人：{actorName}</p>
                </li>
              );
            })}
        </ul>
      )}
    </section>
  );

  const evidenceSection = (
    <section className="border-b pb-4">
      <h2 className="text-base font-semibold">提醒送達證據</h2>
      {reminderEvidenceQuery.isPending ? (
        <p className="mt-2 text-sm text-muted-foreground">正在載入送達證據…</p>
      ) : reminderEvidenceQuery.isError ? (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {userErrorMessage(reminderEvidenceQuery.error, "未能載入送達證據。")}
        </p>
      ) : (
        <div className="mt-2">
          <ReminderDeliveryEvidenceList
            evidence={summariseReminderDeliveryEvidence(
              reminderEvidenceQuery.data?.events ?? [],
              reminderEvidenceQuery.data?.remindersSent ?? 0,
            )}
          />
        </div>
      )}
    </section>
  );

  const reminderSection = (
    <section>
      <h2 className="text-base font-semibold">WhatsApp 提醒</h2>
      {!reminderChannelConfigured ? (
        <p className="mt-2 text-sm text-muted-foreground">
          未設定 WhatsApp 頻道，系統不會發出訊息。請使用貴公司的 WhatsApp
          聯絡客戶，並在案件備註記錄已提醒。
        </p>
      ) : (
        <div className="mt-3 space-y-2">
          <Input
            aria-label="提醒收件人姓名"
            className="w-full"
            placeholder="收件人姓名"
            value={reminder.recipientName}
            onChange={(event) => reminder.setRecipientName(event.target.value)}
          />
          <Input
            aria-label="提醒電話號碼"
            className="w-full"
            placeholder="+852..."
            value={reminder.recipientPhone}
            onChange={(event) => reminder.setRecipientPhone(event.target.value)}
          />
          <Button disabled={reminder.sendDisabled} onClick={() => reminder.send()} type="button">
            <PendingIcon pending={reminder.pending} />
            <Send aria-hidden className="h-4 w-4" />
            發送提醒
          </Button>
          {reminder.showReconcile ? (
            <Button
              type="button"
              disabled={reminder.reconciling}
              onClick={() => void reminder.reconcile()}
            >
              核對提醒結果
            </Button>
          ) : null}
        </div>
      )}
      {reminderChannelConfigured && reminder.statusMessage ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          {reminder.statusMessage}
        </p>
      ) : null}
      {reminder.showMutationError ? <MutationMessage error={reminder.error} /> : null}
    </section>
  );

  return (
    <CaseWorkspaceShell
      key={caseId}
      eyebrow="工作"
      title={caseItem.companyName}
      subtitle={`申報年度 ${caseItem.returnYear}`}
      backHref={caseReturnPath(returnTo)}
      headerActions={
        <Button asChild variant="outline" className="min-h-11">
          <Link to="/portal" search={{ caseId: caseItem.id }}>
            開啟客戶入口
          </Link>
        </Button>
      }
      meta={
        <>
          <CaseMetaItem label="狀態">
            <StatusPill tone={caseItem.riskLevel}>
              {annualReturnStatusLabel(caseItem.currentStatus)}
            </StatusPill>
          </CaseMetaItem>
          <CaseMetaItem label="風險">{riskLevelLabel(caseItem.riskLevel)}</CaseMetaItem>
          <CaseMetaItem label="負責同事">{caseItem.ownerName}</CaseMetaItem>
          {caseItem.reviewerName ? (
            <CaseMetaItem label="覆核人">{caseItem.reviewerName}</CaseMetaItem>
          ) : null}
          <CaseMetaItem label="到期日">{formatDate(caseItem.filingDueDate)}</CaseMetaItem>
        </>
      }
      steps={guidance.steps}
      nextStep={{
        title: guidance.title,
        description: guidance.description,
        dueLabel: guidance.dueLabel,
        urgency: guidance.urgency,
        action: nextActionActionable ? (
          <CaseNextActionToggle
            open={nextActionVisible}
            onToggle={() => setNextActionOpen(nextActionVisible ? false : true)}
          />
        ) : undefined,
        actionPanel: nextActionPanel,
      }}
      activeSection={activeSection}
      onActiveSectionChange={setActiveSection}
      sections={[
        {
          key: "work",
          label: "現在要做",
          content: (
            <div className="space-y-4">
              {caseOperations}
              {checklistSection}
              {packetSection}
              <CaseHandoff caseId={caseId} locked={locked} actorScope={actorScope} />
              {receiptSection}
              {notesSection}
            </div>
          ),
        },
        { key: "payment", label: "付款", content: paymentSection },
        {
          key: "documents",
          label: "文件與核對",
          content: (
            <div className="space-y-4">
              <CaseParties caseId={caseId} locked={locked} />
              <CaseFindings caseId={caseId} locked={locked} />
            </div>
          ),
        },
        {
          key: "records",
          label: "提醒與記錄",
          content: (
            <div className="space-y-4">
              {historySection}
              {evidenceSection}
              {reminderSection}
            </div>
          ),
        },
      ]}
    />
  );
}
