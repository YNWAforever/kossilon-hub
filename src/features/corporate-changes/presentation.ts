import type { CaseGuidanceKind, CaseWorkspaceStep } from "@/features/workspace/case-workspace";
import { CORPORATE_CHANGE_STATUS_LABELS } from "./labels";
import { isIssuedAfterFiling } from "./workflow";
import type {
  CorporateChangeChecklistItem,
  CorporateChangeRequest,
  CorporateChangeRequestDetail,
  CorporateChangeStatus,
} from "./types";
import { formatHKD } from "@/lib/format-money";

const OFFICER_ACTION_LABELS = {
  appoint: "委任",
  resign: "辭任",
  detail_change: "資料變更",
} as const;

export function nextCorporateChangeStatus(
  status: CorporateChangeStatus,
): CorporateChangeStatus | null {
  if (status === "Requested") return "Documents pending";
  if (status === "Documents pending") return "Ready to file";
  if (status === "Ready to file") return "Filed with Registrar";
  return null;
}

export function primaryCorporateChangeValue(request: CorporateChangeRequest): string | null {
  if (request.changeType === "name_change") return request.newNameEn ?? request.newNameZh;
  if (request.changeType === "share_transfer") {
    return request.sharesTransferred !== null
      ? `${request.sharesTransferred.toLocaleString("en-US")} 股`
      : null;
  }
  if (request.changeType === "officer_change") {
    return (
      request.newOfficerName ??
      (request.officerAction ? OFFICER_ACTION_LABELS[request.officerAction] : null)
    );
  }
  return request.newRegisteredOffice;
}

export function corporateChangeSpecificDetails(
  request: CorporateChangeRequest,
): Array<{ label: string; value: string }> {
  const details: Array<{ label: string; value: string }> = [];
  const add = (label: string, value: string | null | undefined) => {
    if (value) details.push({ label, value });
  };
  if (request.changeType === "name_change") {
    add("現有名稱", request.currentNameEn ?? request.currentNameZh);
    add("新名稱", request.newNameEn ?? request.newNameZh);
    if (request.newNameEn) add("新中文名稱", request.newNameZh);
  }
  if (request.changeType === "share_transfer") {
    if (request.sharesTransferred !== null) {
      add("轉讓股份", `${request.sharesTransferred.toLocaleString("en-US")} 股`);
    }
    if (request.consideration !== null) {
      add("代價", formatHKD(request.consideration));
    }
    if (request.stampDutyAmount !== null) {
      add("印花稅", formatHKD(request.stampDutyAmount));
    }
    add("承讓人", request.transfereeNewShareholderName ?? request.transfereeShareholdingId);
  }
  if (request.changeType === "officer_change") {
    add("人員行動", request.officerAction ? OFFICER_ACTION_LABELS[request.officerAction] : null);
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

export type CorporateChangeGuidance = {
  kind: CaseGuidanceKind;
  title: string;
  description: string;
  steps: CaseWorkspaceStep[];
  nextStatus: CorporateChangeStatus | null;
  pendingRequired: CorporateChangeChecklistItem[];
  canComplete: boolean;
};

export function buildCorporateChangeGuidance(
  request: Pick<CorporateChangeRequestDetail, "status" | "checklistItems">,
): CorporateChangeGuidance {
  const requiredItems = request.checklistItems.filter((item) => item.required);
  const nextStatus = nextCorporateChangeStatus(request.status);
  const filed = request.status === "Filed with Registrar";
  const pendingRequired = requiredItems.filter(
    (item) => item.status !== "Verified" && (filed || !isIssuedAfterFiling(item.itemLabel)),
  );
  const docsReady = requiredItems.length > 0 && pendingRequired.length === 0;
  const completed = request.status === "Completed";
  const cancelled = request.status === "Cancelled";
  const canComplete = filed && docsReady;

  const steps: CaseWorkspaceStep[] = [
    { label: "開立申請", state: "done" },
    {
      label: "核對所需文件",
      state: docsReady || filed || completed ? "done" : cancelled ? "upcoming" : "current",
    },
    {
      label: "遞交公司註冊處",
      state:
        filed || completed ? "done" : cancelled ? "upcoming" : docsReady ? "current" : "upcoming",
    },
    {
      label: "完成申請",
      state: completed ? "done" : filed ? "current" : "upcoming",
    },
  ];

  if (completed) {
    return {
      kind: "none",
      title: "公司變更已完成",
      description: "公司資料已更新，此申請現時只供查閱。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (cancelled) {
    return {
      kind: "none",
      title: "申請已取消",
      description: "此公司變更申請已取消，不能繼續處理。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (requiredItems.length === 0) {
    return {
      kind: "none",
      title: "確認所需文件",
      description: "此申請暫未有清單項目，請先核對公司變更所需文件。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (request.status === "Requested" && nextStatus) {
    return {
      kind: "advance",
      title: `推進至「${CORPORATE_CHANGE_STATUS_LABELS[nextStatus]}」`,
      description: "確認申請已開立後，開始收集及核對所需文件。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (pendingRequired.length > 0) {
    return {
      kind: "checklist",
      title: "核對所需文件",
      description: filed
        ? `已遞交。尚有 ${pendingRequired.length} 項所需文件尚未核對，核對後便可完成申請。`
        : `尚有 ${pendingRequired.length} 項所需文件尚未核對。`,
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (filed) {
    return {
      kind: canComplete ? "complete" : "none",
      title: "完成公司變更申請",
      description: "所需文件已核對，可以完成申請並更新公司紀錄。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  if (nextStatus) {
    return {
      kind: "advance",
      title: `推進至「${CORPORATE_CHANGE_STATUS_LABELS[nextStatus]}」`,
      description: "遞交前所需文件已核對，可更新申請狀態至下一階段。",
      steps,
      nextStatus,
      pendingRequired,
      canComplete,
    };
  }

  return {
    kind: "none",
    title: "核對申請資料",
    description: "請核對申請資料及文件狀態。",
    steps,
    nextStatus,
    pendingRequired,
    canComplete,
  };
}
