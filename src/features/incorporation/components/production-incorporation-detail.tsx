import { formatHKD } from "@/lib/format-money";
import { checklistItemText } from "@/lib/checklist-item-label";
import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { ChecklistItemLabel } from "@/components/checklist-item-label";
import { parseEntityId } from "@/lib/entity-id";
import { LoadingRows } from "@/components/ui/skeleton";
import { RecordUnavailable } from "@/components/record-unavailable";
import {
  BR_NUMBER_MESSAGE,
  CR_NUMBER_MESSAGE,
  isValidBrNumber,
  isValidCrNumber,
} from "@/features/clients/identifiers";
import { formatDate } from "@/lib/format-date";
import { useEffect, useId, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { StatusPill } from "@/components/status-pill";
import type { StatusTone } from "@/lib/status";
import {
  CaseInlineActionPanel,
  CaseMetaItem,
  CaseNextActionToggle,
  CaseWorkspaceShell,
} from "@/features/workspace/case-workspace";
import {
  completeIncorporationCase,
  getIncorporationCase,
  updateIncorporationCaseStatus,
  updateIncorporationChecklistItem,
} from "../server-fns";
import type {
  ChecklistItemStatus,
  IncorporationChecklistItem,
  IncorporationStatus,
  IncorporationCase,
} from "../types";
import { CHECKLIST_ITEM_STATUS_LABELS, INCORPORATION_STATUS_LABELS } from "../labels";
import { buildIncorporationGuidance } from "../presentation";
import { userErrorMessage } from "@/lib/user-error-message";
import { InternalLink } from "@/components/internal-link";
import { returnLabel } from "@/features/workspace/return-label";

const statusTone: Record<ChecklistItemStatus, StatusTone> = {
  Missing: "neutral",
  Received: "yellow",
  Verified: "green",
  Rejected: "red",
};

const REGISTRY_NUMBERS_ERROR = "必須填寫 CR 號碼及 BR 號碼。";

function incorporationStatusTone(status: IncorporationStatus): StatusTone {
  if (status === "Completed") return "green";
  if (status === "Filed with Registrar") return "blue";
  return status === "Ready to file" ? "blue" : "yellow";
}

function UnavailableBack({ href }: { href: string }) {
  return <InternalLink href={href}>{returnLabel(href, "返回公司註冊")}</InternalLink>;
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

function ChecklistStatusControl({
  item,
  name,
  onSaved,
}: {
  item: IncorporationChecklistItem;
  name: string;
  onSaved: (item: IncorporationChecklistItem) => void;
}) {
  const feedbackId = useId();
  const selectRef = useRef<HTMLSelectElement>(null);
  const active = useRef(true);
  const pending = useRef(false);
  const choice = useRef(item.status);
  const [draft, setDraft] = useState(item.status);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const update = useMutation({
    mutationFn: async (status: ChecklistItemStatus) => {
      const result = await updateIncorporationChecklistItem({
        data: { caseId: item.caseId, itemId: item.id, status, note: item.note },
      });
      const confirmed = result?.checklist.find(
        (row) => row.id === item.id && row.caseId === item.caseId,
      );
      if (result?.id !== item.caseId || confirmed?.status !== status)
        throw new Error("Checklist save was not confirmed.");
      return confirmed;
    },
    retry: false,
    onSuccess: (confirmed) => {
      if (active.current) onSaved(confirmed);
    },
    onSettled: () => {
      pending.current = false;
    },
  });
  useEffect(() => {
    if (!pending.current && !update.isError) {
      choice.current = item.status;
      setDraft(item.status);
    }
  }, [item.status, update.isError]);
  function save(status: ChecklistItemStatus) {
    if (pending.current) return;
    pending.current = true;
    choice.current = status;
    setDraft(status);
    update.mutate(status);
  }
  const feedback = update.isPending || update.isError || update.isSuccess;
  return (
    <div className="flex flex-col items-end gap-1">
      <Select
        size="sm"
        ref={selectRef}
        aria-label={`${name} 狀態`}
        value={draft}
        aria-disabled={update.isPending}
        aria-busy={update.isPending}
        aria-invalid={update.isError || undefined}
        aria-describedby={feedback ? feedbackId : undefined}
        onKeyDown={(event) => {
          if (
            pending.current &&
            ["ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown", " ", "Enter"].includes(
              event.key,
            )
          )
            event.preventDefault();
        }}
        onChange={(event) => {
          if (pending.current) {
            event.currentTarget.value = choice.current;
            return;
          }
          save(event.target.value as ChecklistItemStatus);
        }}
      >
        <option value="Missing">{CHECKLIST_ITEM_STATUS_LABELS.Missing}</option>
        <option value="Received">{CHECKLIST_ITEM_STATUS_LABELS.Received}</option>
        <option value="Verified">{CHECKLIST_ITEM_STATUS_LABELS.Verified}</option>
        <option value="Rejected">{CHECKLIST_ITEM_STATUS_LABELS.Rejected}</option>
      </Select>
      {feedback ? (
        <p
          id={feedbackId}
          role={update.isError ? "alert" : "status"}
          className={update.isError ? "text-xs text-destructive" : "text-xs text-muted-foreground"}
        >
          {update.isError
            ? `未能保存「${name}」的狀態，請重試。`
            : update.isPending
              ? `正在保存「${name}」…`
              : `已保存「${name}」的狀態。`}
        </p>
      ) : null}
      {update.isError ? (
        <Button
          size="sm"
          onClick={(event) => {
            if (document.activeElement === event.currentTarget) selectRef.current?.focus();
            save(choice.current);
          }}
        >
          重試「{name}」
        </Button>
      ) : null}
    </div>
  );
}

export function ProductionIncorporationDetail({
  caseId,
  returnTo,
}: {
  caseId: string;
  returnTo?: string;
}) {
  const backHref = caseReturnPath(returnTo ?? "/incorporation");
  if (parseEntityId(caseId) === null) {
    return <IncorporationNotFound backHref={backHref} />;
  }
  return <IncorporationDetail caseId={caseId} backHref={backHref} />;
}

function IncorporationNotFound({ backHref }: { backHref: string }) {
  return (
    <RecordUnavailable title="找不到公司註冊案件" back={<UnavailableBack href={backHref} />} />
  );
}

function IncorporationDetail({ caseId, backHref }: { caseId: string; backHref: string }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [activeSection, setActiveSection] = useState("work");
  const [nextActionOpen, setNextActionOpen] = useState(false);
  const [completionForm, setCompletionForm] = useState({
    crNumber: "",
    brNumber: "",
    incorporationDate: "",
  });
  const [completionError, setCompletionError] = useState<string | null>(null);
  const registryNumbersInvalid = completionError === REGISTRY_NUMBERS_ERROR;
  const crInvalid = registryNumbersInvalid || completionError === CR_NUMBER_MESSAGE;
  const brInvalid = registryNumbersInvalid || completionError === BR_NUMBER_MESSAGE;

  const caseQuery = useQuery({
    queryKey: ["incorporation-cases", caseId],
    queryFn: () => getIncorporationCase({ data: { id: caseId } }),
    retry: false,
  });

  function invalidate() {
    void queryClient.invalidateQueries({ queryKey: ["incorporation-cases", caseId] });
    void queryClient.invalidateQueries({ queryKey: ["incorporation-cases"] });
  }

  const advanceStatus = useMutation({
    mutationFn: (status: IncorporationStatus) =>
      updateIncorporationCaseStatus({ data: { caseId, status } }),
    onSuccess: () => {
      setNextActionOpen(false);
      toast.success("已更新案件狀態。");
      invalidate();
    },
    onError: () => toast.error("未能更新案件狀態，請再試一次。"),
  });

  const complete = useMutation({
    mutationFn: () =>
      completeIncorporationCase({
        data: {
          caseId,
          ...completionForm,
        },
      }),
    onSuccess: (result) => {
      setNextActionOpen(false);
      toast.success("公司註冊已完成，已建立公司紀錄。");
      invalidate();
      if (result.companyId) {
        void navigate({ to: "/clients/$id", params: { id: result.companyId } });
      }
    },
    onError: (error) => {
      const message = userErrorMessage(error, "未能完成案件。");
      setCompletionError(message);
      toast.error(message);
    },
  });

  if (caseQuery.isPending) {
    return (
      <>
        <BackLink href={backHref} />
        <main className="flex-1 p-6">
          <LoadingRows label="載入案件中" rows={6} />
        </main>
      </>
    );
  }

  if (caseQuery.isError) {
    return (
      <RecordUnavailable
        title="案件無法載入"
        message="案件資料暫時無法載入，請稍後再試。"
        back={<UnavailableBack href={backHref} />}
        onRetry={() => void caseQuery.refetch()}
      />
    );
  }

  const incorporationCase = caseQuery.data;

  if (!incorporationCase) {
    return <IncorporationNotFound backHref={backHref} />;
  }

  const guidance = buildIncorporationGuidance(incorporationCase);
  const requiredItems = incorporationCase.checklist.filter((item) => item.required);
  const verifiedRequired = requiredItems.filter((item) => item.status === "Verified").length;
  const checklistNames = incorporationCase.checklist.map((item) =>
    checklistItemText(item.itemLabel),
  );
  const displayNames = checklistNames.map((name, index) =>
    checklistNames.filter((candidate) => candidate === name).length > 1
      ? `${name}（清單第 ${index + 1} 項）`
      : name,
  );
  const displayName = (item: IncorporationChecklistItem) =>
    displayNames[incorporationCase.checklist.findIndex((candidate) => candidate.id === item.id)] ??
    checklistItemText(item.itemLabel);

  function checklistSaved(saved: IncorporationChecklistItem) {
    queryClient.setQueryData<IncorporationCase>(
      ["incorporation-cases", caseId],
      (current) =>
        current && {
          ...current,
          checklist: current.checklist.map((item) => (item.id === saved.id ? saved : item)),
        },
    );
    invalidate();
  }

  const nextActionActionable = guidance.kind !== "none";
  const nextActionVisible = nextActionOpen && nextActionActionable;
  const inlineChecklistActive = nextActionVisible && guidance.kind === "checklist";

  const checklistSection = (
    <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司註冊文件">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-lg font-semibold">所需文件</h2>
        <span className="text-sm text-muted-foreground">
          已核對 {verifiedRequired}/{requiredItems.length}
        </span>
      </div>
      <div className="divide-y">
        {incorporationCase.checklist.length === 0 ? (
          <p className="text-sm text-muted-foreground">此案件暫未有清單項目。</p>
        ) : null}
        {incorporationCase.checklist.map((item, index) => (
          <div
            key={`${caseId}:${item.id}`}
            className="flex items-center justify-between gap-3 py-3"
          >
            <ChecklistItemLabel label={item.itemLabel} className="truncate text-sm" />
            <div className="flex shrink-0 items-center gap-2">
              <StatusPill tone={statusTone[item.status]}>
                {CHECKLIST_ITEM_STATUS_LABELS[item.status]}
              </StatusPill>
              {inlineChecklistActive || incorporationCase.status === "Completed" ? null : (
                <ChecklistStatusControl
                  item={item}
                  onSaved={checklistSaved}
                  name={displayNames[index] ?? checklistNames[index] ?? item.itemLabel}
                />
              )}
            </div>
          </div>
        ))}
      </div>
    </section>
  );

  const detailsSection = (
    <section className="rounded-xl border bg-card p-4 md:p-5" aria-label="公司註冊資料">
      <h2 className="font-display text-lg font-semibold">公司註冊資料</h2>
      <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2">
        {[
          ["建議中文名稱", incorporationCase.proposedCompanyNameZh ?? "未提供"],
          ["註冊辦事處", incorporationCase.proposedRegisteredOffice],
          ["公司秘書", incorporationCase.proposedCompanySecretary],
          ["註冊資本", formatHKD(incorporationCase.registeredCapital)],
          ["業務性質", incorporationCase.businessNature],
          ["開立日期", formatDate(incorporationCase.createdAt)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-muted/35 px-3 py-2.5">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 break-words font-medium text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );

  const completionPanel = (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!completionForm.crNumber.trim() || !completionForm.brNumber.trim()) {
          setCompletionError(REGISTRY_NUMBERS_ERROR);
          return;
        }
        if (!isValidCrNumber(completionForm.crNumber)) {
          setCompletionError(CR_NUMBER_MESSAGE);
          return;
        }
        if (!isValidBrNumber(completionForm.brNumber)) {
          setCompletionError(BR_NUMBER_MESSAGE);
          return;
        }
        setCompletionError(null);
        complete.mutate();
      }}
      className="grid grid-cols-1 gap-4 md:grid-cols-3"
    >
      <div>
        <label
          className="text-[10px] uppercase tracking-wider text-muted-foreground"
          htmlFor="complete-cr"
        >
          CR 號碼
        </label>
        <Input
          id="complete-cr"
          aria-invalid={crInvalid}
          aria-describedby={crInvalid ? "complete-error" : undefined}
          size="sm"
          className="w-full"
          value={completionForm.crNumber}
          onChange={(event) =>
            setCompletionForm((current) => ({ ...current, crNumber: event.target.value }))
          }
          required
        />
      </div>
      <div>
        <label
          className="text-[10px] uppercase tracking-wider text-muted-foreground"
          htmlFor="complete-br"
        >
          BR 號碼
        </label>
        <Input
          id="complete-br"
          aria-invalid={brInvalid}
          aria-describedby={brInvalid ? "complete-error" : undefined}
          size="sm"
          className="w-full"
          value={completionForm.brNumber}
          onChange={(event) =>
            setCompletionForm((current) => ({ ...current, brNumber: event.target.value }))
          }
          required
        />
      </div>
      <div>
        <label
          className="text-[10px] uppercase tracking-wider text-muted-foreground"
          htmlFor="complete-incorporation-date"
        >
          成立日期
        </label>
        <Input
          id="complete-incorporation-date"
          type="date"
          size="sm"
          className="w-full"
          value={completionForm.incorporationDate}
          onChange={(event) =>
            setCompletionForm((current) => ({
              ...current,
              incorporationDate: event.target.value,
            }))
          }
          required
        />
      </div>
      {completionError ? (
        <p id="complete-error" role="alert" className="text-xs text-destructive md:col-span-3">
          {completionError}
        </p>
      ) : null}
      <div className="md:col-span-3">
        <Button variant="primary" size="sm" type="submit" disabled={complete.isPending}>
          {complete.isPending ? "處理中…" : "完成受理"}
        </Button>
      </div>
    </form>
  );

  const actionPanel = nextActionVisible ? (
    <CaseInlineActionPanel
      title={guidance.title}
      description={guidance.description}
      onClose={() => setNextActionOpen(false)}
    >
      {guidance.kind === "checklist" ? (
        <div className="divide-y rounded-lg border">
          {guidance.pendingRequired.map((item) => (
            <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 p-3">
              <ChecklistItemLabel label={item.itemLabel} className="min-w-0 text-sm" />
              <ChecklistStatusControl
                item={item}
                name={`下一步：${displayName(item)}`}
                onSaved={(saved) => {
                  checklistSaved(saved);
                  const stillPending =
                    (saved.required && saved.status !== "Verified") ||
                    incorporationCase.checklist.some(
                      (candidate) =>
                        candidate.required &&
                        candidate.id !== saved.id &&
                        candidate.status !== "Verified",
                    );
                  if (!stillPending) setNextActionOpen(false);
                }}
              />
            </div>
          ))}
        </div>
      ) : guidance.kind === "advance" && guidance.upcoming ? (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            確認後會將案件狀態更新至「{INCORPORATION_STATUS_LABELS[guidance.upcoming]}」。
          </p>
          <Button
            type="button"
            variant="primary"
            className="min-h-11"
            disabled={advanceStatus.isPending}
            onClick={() => advanceStatus.mutate(guidance.upcoming!)}
          >
            {advanceStatus.isPending
              ? "處理中…"
              : `推進至「${INCORPORATION_STATUS_LABELS[guidance.upcoming]}」`}
          </Button>
          {advanceStatus.isError ? (
            <p role="alert" className="text-sm text-destructive">
              未能更新案件狀態，請再試一次。
            </p>
          ) : null}
        </div>
      ) : guidance.kind === "complete" ? (
        completionPanel
      ) : (
        <p className="text-sm text-muted-foreground">{guidance.description}</p>
      )}
    </CaseInlineActionPanel>
  ) : undefined;

  return (
    <CaseWorkspaceShell
      key={caseId}
      eyebrow="工作"
      title={incorporationCase.proposedCompanyNameEn}
      subtitle={incorporationCase.proposedCompanyNameZh ?? undefined}
      backHref={backHref}
      meta={
        <>
          <CaseMetaItem label="狀態">
            <StatusPill tone={incorporationStatusTone(incorporationCase.status)}>
              {INCORPORATION_STATUS_LABELS[incorporationCase.status]}
            </StatusPill>
          </CaseMetaItem>
          <CaseMetaItem label="負責同事">
            {incorporationCase.ownerName} · {incorporationCase.teamName}
          </CaseMetaItem>
          <CaseMetaItem label="目標完成日">
            {formatDate(incorporationCase.targetCompletionDate)}
          </CaseMetaItem>
          <CaseMetaItem label="註冊辦事處">
            {incorporationCase.proposedRegisteredOffice}
          </CaseMetaItem>
        </>
      }
      steps={guidance.steps}
      nextStep={{
        title: guidance.title,
        description: guidance.description,
        action:
          guidance.kind === "none" ? undefined : (
            <CaseNextActionToggle
              open={nextActionVisible}
              onToggle={() => setNextActionOpen(nextActionVisible ? false : true)}
            />
          ),
        actionPanel,
      }}
      activeSection={activeSection}
      onActiveSectionChange={setActiveSection}
      sections={[
        { key: "work", label: "現在要做", content: checklistSection },
        { key: "details", label: "案件資料", content: detailsSection },
      ]}
    />
  );
}
