export const annualReturnQueryKeys = {
  all: ["annual-returns"] as const,
  list: (filters: object) => ["annual-returns", "list", filters] as const,
  detail: (caseId: string) => ["annual-returns", "detail", caseId] as const,
  notes: (caseId: string) => ["annual-returns", "notes", caseId] as const,
  history: (caseId: string) => ["annual-returns", "history", caseId] as const,
  documents: (caseId: string) => ["annual-returns", "documents", caseId] as const,
  /** Under `all` on purpose: approval names the case version, so it must follow the case. */
  handoff: (caseId: string) => ["annual-returns", "handoff", caseId] as const,
  payment: (caseId: string) => ["annual-returns", "payment", caseId] as const,
  notifications: (caseId: string) => ["annual-returns", "notifications", caseId] as const,
  automationNotifications: ["annual-returns", "notifications", "automation"] as const,
};
