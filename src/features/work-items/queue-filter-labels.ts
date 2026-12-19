import {
  ESCALATION_STATE_LABELS,
  WORK_ITEM_STATUS_LABELS,
  workTypeLabel,
} from "@/features/work-items/labels";
import { TRIAGE_GROUP_DEFINITIONS, type TriageGroupKey } from "@/features/work-items/triage";

export function queueActiveFilterLabels({
  owner,
  ownerLabel,
  workType,
  effectiveSla,
  breachedView,
  priority,
  status,
  q,
  group,
}: {
  owner: string;
  ownerLabel?: string | null;
  workType: string;
  effectiveSla: "all" | "none" | "warning" | "breach" | "acknowledged";
  breachedView: boolean;
  priority: "all" | "high" | "normal";
  status: "all" | "open" | "in_progress" | "blocked";
  q: string;
  group: "all" | TriageGroupKey;
}): string[] {
  const labels: string[] = [];
  if (group !== "all") {
    const definition = TRIAGE_GROUP_DEFINITIONS.find((candidate) => candidate.key === group);
    if (definition) labels.push(`分流：${definition.label}`);
  }
  if (owner === "unassigned") labels.push("負責同事：未分配");
  else if (owner !== "all") labels.push(`負責同事：${ownerLabel ?? "已選同事"}`);
  if (workType !== "all") labels.push(`工作類型：${workTypeLabel(workType)}`);
  if (!breachedView && effectiveSla !== "all")
    labels.push(`SLA：${ESCALATION_STATE_LABELS[effectiveSla]}`);
  if (priority !== "all") labels.push(`優先次序：${priority === "high" ? "高" : "一般"}`);
  if (status !== "all") labels.push(`狀態：${WORK_ITEM_STATUS_LABELS[status]}`);
  if (q.trim()) labels.push(`搜尋：${q.trim()}`);
  return labels;
}
