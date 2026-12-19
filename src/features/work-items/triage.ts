import type { CaseBusinessContext } from "./assignment-labels";

export type TriageGroupKey =
  | "receipt_exception"
  | "overdue"
  | "unassigned"
  | "client_waiting"
  | "firm_work";

export type QueueTriageFilter = "all" | TriageGroupKey;

export type TriageGroupDefinition = {
  key: TriageGroupKey;
  label: string;
  description: string;
};

/**
 * Ordered by triage urgency. An item belongs to one primary group so the same
 * case is not presented twice on one page.
 */
export const TRIAGE_GROUP_DEFINITIONS: readonly TriageGroupDefinition[] = [
  {
    key: "receipt_exception",
    label: "收據或回件異常",
    description: "回件待核對、被拒或派送結果不明",
  },
  {
    key: "overdue",
    label: "已逾時",
    description: "SLA 已超過期限",
  },
  {
    key: "unassigned",
    label: "未分配",
    description: "尚未有負責同事",
  },
  {
    key: "client_waiting",
    label: "等客戶回覆",
    description: "已記錄欠客戶文件或款項",
  },
  {
    key: "firm_work",
    label: "公司內部跟進",
    description: "其餘由團隊處理的工作",
  },
] as const;

/**
 * Only authoritative client-owed blockers make a case "waiting on client".
 * Internal review, scanning, verification and free-text titles do not.
 */
export const CLIENT_WAITING_BLOCKER_CODES = [
  "required_document_missing",
  "payment_not_received",
] as const;

const CLIENT_WAITING_CODES = new Set<string>(CLIENT_WAITING_BLOCKER_CODES);
const CLOSED_STATUSES = new Set(["completed", "cancelled"]);

export type QueueTriageItem = {
  id: string;
  ownerId: string | null;
  ownerName: string | null;
  ownerTeamName?: string | null;
  status: "open" | "in_progress" | "blocked" | "completed" | "cancelled";
  escalationState: "none" | "warning" | "breach" | "acknowledged";
  businessContext?: CaseBusinessContext | null;
};

export type TriageSignals = {
  closed: boolean;
  receiptException: boolean;
  overdue: boolean;
  unassigned: boolean;
  clientWaiting: boolean;
};

export function hasReceiptException(context: CaseBusinessContext | null | undefined): boolean {
  const exceptions = context?.receiptExceptions;
  return Boolean(
    exceptions &&
    (exceptions.unreconciled > 0 || exceptions.rejected > 0 || exceptions.unknown > 0),
  );
}

export function receiptExceptionSummary(
  context: CaseBusinessContext | null | undefined,
): string | null {
  const exceptions = context?.receiptExceptions;
  if (!exceptions) return null;
  const parts = [
    exceptions.unreconciled > 0 ? `待核對回件 ${exceptions.unreconciled}` : null,
    exceptions.rejected > 0 ? `被拒或部分回件 ${exceptions.rejected}` : null,
    exceptions.unknown > 0 ? `派送結果不明 ${exceptions.unknown}` : null,
  ].filter((part): part is string => Boolean(part));
  return parts.length ? parts.join(" · ") : null;
}

export function triageSignals(item: QueueTriageItem): TriageSignals {
  const closed = CLOSED_STATUSES.has(item.status);
  const context = item.businessContext;
  return {
    closed,
    receiptException: !closed && hasReceiptException(context),
    overdue: item.escalationState === "breach",
    unassigned: item.ownerId === null,
    clientWaiting:
      !closed &&
      Boolean(context?.blockers.some((blocker) => CLIENT_WAITING_CODES.has(blocker.code))),
  };
}

export function primaryTriageGroup(item: QueueTriageItem): TriageGroupKey {
  const signals = triageSignals(item);
  if (signals.closed) return "firm_work";
  if (signals.receiptException) return "receipt_exception";
  if (signals.overdue) return "overdue";
  if (signals.unassigned) return "unassigned";
  if (signals.clientWaiting) return "client_waiting";
  return "firm_work";
}

export type QueueTriageGroup<T extends QueueTriageItem> = TriageGroupDefinition & {
  items: T[];
  count: number;
};

export function groupQueueTriage<T extends QueueTriageItem>(
  items: readonly T[],
): QueueTriageGroup<T>[] {
  const grouped = new Map<TriageGroupKey, T[]>(
    TRIAGE_GROUP_DEFINITIONS.map((definition) => [definition.key, []]),
  );
  for (const item of items) grouped.get(primaryTriageGroup(item))!.push(item);
  return TRIAGE_GROUP_DEFINITIONS.map((definition) => {
    const groupedItems = grouped.get(definition.key)!;
    return { ...definition, items: groupedItems, count: groupedItems.length };
  });
}

export type QueueWorkloadOwner = {
  key: string;
  label: string;
  name: string;
  teamName: string | null;
  total: number;
  overdue: number;
  atRisk: number;
  unassigned: boolean;
};

export type QueueWorkloadTeam = {
  key: string;
  label: string;
  total: number;
  overdue: number;
  atRisk: number;
};

export type QueueWorkloadSummary = {
  total: number;
  unassigned: number;
  owners: QueueWorkloadOwner[];
  teams: QueueWorkloadTeam[];
};

function compareWorkload(
  left: { total: number; overdue: number; label: string },
  right: { total: number; overdue: number; label: string },
): number {
  return (
    right.total - left.total ||
    right.overdue - left.overdue ||
    left.label.localeCompare(right.label, "zh-HK")
  );
}

/**
 * Compact, page-scoped workload facts. Unassigned work is shown as its own
 * owner bucket and is never attributed to a guessed team.
 */
export function summarizeQueueWorkload<T extends QueueTriageItem>(
  items: readonly T[],
): QueueWorkloadSummary {
  const ownerMap = new Map<string, Omit<QueueWorkloadOwner, "label"> & { collisionBase: string }>();
  const teamMap = new Map<string, QueueWorkloadTeam>();

  for (const item of items) {
    const overdue = item.escalationState === "breach" ? 1 : 0;
    const atRisk = item.escalationState === "warning" ? 1 : 0;
    const teamName = item.ownerId ? item.ownerTeamName?.trim() || null : null;
    const key = item.ownerId ?? "unassigned";
    const name = item.ownerId ? item.ownerName?.trim() || "姓名待補" : "未分配";
    const current = ownerMap.get(key);
    const collisionBase = item.ownerId ? `${name} · ${teamName ?? "團隊待補"}` : "未分配";
    if (current) {
      current.total += 1;
      current.overdue += overdue;
      current.atRisk += atRisk;
    } else {
      ownerMap.set(key, {
        key,
        name,
        teamName,
        total: 1,
        overdue,
        atRisk,
        unassigned: !item.ownerId,
        collisionBase,
      });
    }

    if (!item.ownerId) continue;
    const teamKey = teamName ?? "__missing__";
    const team = teamMap.get(teamKey);
    if (team) {
      team.total += 1;
      team.overdue += overdue;
      team.atRisk += atRisk;
    } else {
      teamMap.set(teamKey, {
        key: teamKey,
        label: teamName ?? "團隊待補",
        total: 1,
        overdue,
        atRisk,
      });
    }
  }

  const collisionBases = new Map<string, number>();
  for (const owner of ownerMap.values()) {
    collisionBases.set(owner.collisionBase, (collisionBases.get(owner.collisionBase) ?? 0) + 1);
  }
  const owners = [...ownerMap.values()]
    .map((owner): QueueWorkloadOwner => {
      const { collisionBase, ...rest } = owner;
      return {
        ...rest,
        label:
          (collisionBases.get(collisionBase) ?? 0) > 1 && !rest.unassigned
            ? `${collisionBase} · ${rest.key.slice(-4)}`
            : collisionBase,
      };
    })
    .sort(compareWorkload);
  const teams = [...teamMap.values()].sort(compareWorkload);

  return {
    total: items.length,
    unassigned: items.filter((item) => item.ownerId === null).length,
    owners,
    teams,
  };
}
