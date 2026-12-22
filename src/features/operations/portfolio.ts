import { searchTextFromUrl } from "@/lib/search-text-from-url";
import { defaultStringifySearch } from "@tanstack/react-router";
import { z } from "zod";
import { caseFiltersForActor } from "@/features/annual-return/permissions";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { ServiceType } from "@/features/service-subscriptions/types";
import { followUpFilters, type FollowUpSummary } from "./follow-up";

export const PAGE_SIZE = 50;
export const STALLED_DAYS = 7;
export const issueKeys = [
  "overdue",
  "stalled",
  "missing",
  "rejected",
  "review",
  "unassigned",
  "contact",
  "cancelled",
  "quarantine",
  "scanBlocked",
] as const;
export type PortfolioIssue = (typeof issueKeys)[number];
export const filters = [
  "overview",
  "all",
  "exceptions",
  "upcoming",
  ...issueKeys,
  "paused",
  "completed",
  ...followUpFilters,
] as const;
export type PortfolioFilter = (typeof filters)[number];
export const portfolioInput = z
  .object({
    q: z.string().trim().max(200).default(""),
    filter: z.enum(filters).default("overview"),
    page: z.number().int().positive().max(100000).default(1),
    companyId: z.string().guid().optional(),
    ownerId: z.string().guid().optional(),
  })
  .strict();
export type PortfolioQuery = z.infer<typeof portfolioInput>;
export function portfolioScope(actor: AuthenticatedActor) {
  if (!actor.userId) throw new Error("Forbidden: a staff database identity is required.");
  return caseFiltersForActor({
    id: actor.userId,
    role: actor.role,
    teamId: actor.teamId,
    active: actor.active,
  });
}
export function portfolioSearch(
  raw: Record<string, unknown>,
): ({ view: "portfolio" } & PortfolioQuery) | { view?: never } {
  if (raw.view !== "portfolio") return {};
  const { q, filter, page, companyId, ownerId } = raw;
  const query = portfolioInput.parse({ q: searchTextFromUrl(q), filter, page, companyId, ownerId });
  return { view: "portfolio" as const, ...query };
}
export function portfolioReturnPath(query: PortfolioQuery) {
  return (
    "/operations" + defaultStringifySearch({ view: "portfolio", ...portfolioInput.parse(query) })
  );
}
export type PortfolioRow = {
  id: string;
  kind: "filing" | "renewal" | "company";
  companyId: string;
  companyName: string;
  year: number | null;
  serviceType: ServiceType | null;
  ownerName: string | null;
  dueDate: string | null;
  daysRemaining: number | null;
  lastActivity: string | null;
  completedOn?: string | null;
  followUp?: FollowUpSummary | null;
  firstDocument: string | null;
  documentCount: number;
  reviewCount: number;
  quarantined: number;
  paused: boolean;
  ready: boolean;
  issues: PortfolioIssue[];
  companyItems: number;
  companyExceptions: number;
};
export type PortfolioPage = {
  followUpsEnabled?: boolean;
  workload?: { ownerId: string; name: string; total: number; overdue: number }[];
  businessDate: string;
  counts: Record<PortfolioFilter, number>;
  total: number;
  rows: PortfolioRow[];
};
