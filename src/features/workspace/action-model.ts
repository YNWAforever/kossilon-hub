export type ActionGroupKey = "needs-you" | "waiting-client" | "ready-submit" | "manager";

export type ActionLinkTarget =
  | { kind: "annual-return"; id: string; returnTo?: string }
  | { kind: "incorporation"; id: string; returnTo?: string }
  | { kind: "corporate-change"; id: string; returnTo?: string }
  | { kind: "company"; id: string; returnTo?: string }
  | { kind: "documents"; companyId?: string; caseId?: string }
  | {
      kind: "page";
      to:
        | "/clients"
        | "/work-queue"
        | "/annual-returns"
        | "/incorporation"
        | "/corporate-changes"
        | "/dashboard";
    };

export type ActionUrgency = "overdue" | "today" | "soon" | "normal";

export type ActionItem = {
  id: string;
  companyId?: string | null;
  companyName: string;
  workLabel: string;
  nextStep: string;
  reason: string;
  dueLabel?: string;
  urgency?: ActionUrgency;
  primaryLabel: string;
  primaryTarget: ActionLinkTarget;
  secondaryLabel?: string;
  secondaryTarget?: ActionLinkTarget;
  details?: readonly { label: string; value: string }[];
};

export type ActionGroupDefinition = {
  key: ActionGroupKey;
  label: string;
  description: string;
  emptyMessage: string;
};

export type ActionGroupModel = ActionGroupDefinition & {
  items: ActionItem[];
  loading?: boolean;
  error?: boolean;
  onRetry?: () => void;
};

export const ACTION_GROUP_DEFINITIONS: readonly ActionGroupDefinition[] = [
  {
    key: "needs-you",
    label: "今天需要你",
    description: "已收到的文件、指派給你的覆核及需要你立即處理的案件。",
    emptyMessage: "目前沒有需要你立即處理的工作。",
  },
  {
    key: "waiting-client",
    label: "等待客戶",
    description: "客戶仍需補交文件的工作，先看清是哪一份文件。",
    emptyMessage: "目前沒有等待客戶補交的工作。",
  },
  {
    key: "ready-submit",
    label: "可準備交件",
    description: "證據已齊備，等待你核對套件及人手批准。",
    emptyMessage: "目前沒有可準備交件的案件。",
  },
  {
    key: "manager",
    label: "需要管理層",
    description: "回件、拒收、結果未明及其他需要管理層核對或批准的事項。",
    emptyMessage: "目前沒有需要管理層處理的事項。",
  },
];
