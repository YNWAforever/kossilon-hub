import type { CaseGuidanceKind, CaseWorkspaceStep } from "@/features/workspace/case-workspace";
import { INCORPORATION_STATUS_LABELS } from "./labels";
import {
  INCORPORATION_STATUSES,
  type IncorporationCase,
  type IncorporationChecklistItem,
  type IncorporationStatus,
} from "./types";

export function nextIncorporationStatus(current: IncorporationStatus): IncorporationStatus | null {
  const index = INCORPORATION_STATUSES.indexOf(current);
  return index >= 0 && index < INCORPORATION_STATUSES.length - 1
    ? INCORPORATION_STATUSES[index + 1]
    : null;
}

export type IncorporationGuidance = {
  kind: CaseGuidanceKind;
  title: string;
  description: string;
  steps: CaseWorkspaceStep[];
  upcoming: IncorporationStatus | null;
  pendingRequired: IncorporationChecklistItem[];
};

export function buildIncorporationGuidance(caseItem: IncorporationCase): IncorporationGuidance {
  const upcoming = nextIncorporationStatus(caseItem.status);
  const requiredItems = caseItem.checklist.filter((item) => item.required);
  const pendingRequired = requiredItems.filter((item) => item.status !== "Verified");
  const docsReady = requiredItems.length > 0 && pendingRequired.length === 0;
  const filed = caseItem.status === "Filed with Registrar";
  const completed = caseItem.status === "Completed";

  const steps: CaseWorkspaceStep[] = [
    { label: "收集及核對文件", state: docsReady || completed ? "done" : "current" },
    {
      label: "遞交公司註冊處",
      state: filed || completed ? "done" : docsReady ? "current" : "upcoming",
    },
    {
      label: "完成並建立公司紀錄",
      state: completed ? "done" : filed && docsReady ? "current" : "upcoming",
    },
  ];

  if (completed) {
    return {
      kind: "none",
      title: "公司註冊已完成",
      description: "公司紀錄已建立，此案件現時只供查閱。",
      steps,
      upcoming,
      pendingRequired,
    };
  }

  if (requiredItems.length === 0) {
    return {
      kind: "none",
      title: "確認文件需求",
      description: "此案件暫未有清單項目，請先核對公司註冊所需文件。",
      steps,
      upcoming,
      pendingRequired,
    };
  }

  if (pendingRequired.length > 0) {
    return {
      kind: "checklist",
      title: "完成所需文件",
      description: `尚有 ${pendingRequired.length} 項所需文件尚未核對。`,
      steps,
      upcoming,
      pendingRequired,
    };
  }

  if (filed) {
    return {
      kind: "complete",
      title: "完成公司註冊受理",
      description: "所需文件已核對，輸入 CR、BR 及成立日期以建立公司紀錄。",
      steps,
      upcoming,
      pendingRequired,
    };
  }

  if (upcoming) {
    return {
      kind: "advance",
      title: `推進至「${INCORPORATION_STATUS_LABELS[upcoming]}」`,
      description: "文件清單已核對，可更新案件狀態至下一階段。",
      steps,
      upcoming,
      pendingRequired,
    };
  }

  return {
    kind: "none",
    title: "核對案件狀態",
    description: "案件暫未有可用的下一步操作。",
    steps,
    upcoming,
    pendingRequired,
  };
}
