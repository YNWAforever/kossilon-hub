import type { AuthenticatedActor } from "@/features/auth/types";
import { caseFiltersForActor } from "@/features/annual-return/permissions";
import type { CaseFilters } from "@/features/annual-return/repository";
import type { ReminderChannels } from "@/features/notifications/reminder-recipient";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import {
  buildReminderPreview,
  type AnnualReminderPreviewCandidate,
  type ReminderPreviewSkipReason,
} from "./reminder-preview";

export type TodayCandidate =
  | AnnualReminderPreviewCandidate
  | { kind: "historical"; referenceId: string };

export type TodayDecision = { caseId: string } & (
  | { status: "eligible"; channel: "email" | "whatsapp" }
  | { status: "skipped"; reason: ReminderPreviewSkipReason }
  | { status: "requires_review" | "none" | "historical" | "unknown" }
);

export type TodayCandidateRead = (input: {
  businessDate: string;
  filters: CaseFilters & { caseIds: string[] };
}) => Promise<TodayCandidate[]>;

export async function getTodayReminderDecisionsForActor(
  actor: AuthenticatedActor,
  input: { caseIds: string[]; q?: string },
  options: {
    read: TodayCandidateRead;
    now: Date;
    channels: ReminderChannels;
    portalOriginAvailable: boolean;
  },
): Promise<TodayDecision[]> {
  if (!actor.userId) throw new Error("Forbidden: a staff database identity is required.");
  const scope = caseFiltersForActor({
    id: actor.userId,
    role: actor.role,
    teamId: actor.teamId,
    active: actor.active,
  });
  const businessDate = hongKongBusinessDate(options.now);
  const candidates = await options.read({
    businessDate,
    filters: { ...scope, q: input.q, caseIds: input.caseIds },
  });
  // Operations omits cases with no further action. Only a positive, unique
  // match in scope lets us distinguish that from missing data.
  const byId = new Map<string, TodayCandidate | null>();
  for (const row of candidates) {
    byId.set(row.referenceId, byId.has(row.referenceId) ? null : row);
  }
  const preview = buildReminderPreview({
    businessDate,
    channels: options.channels,
    portalOriginAvailable: options.portalOriginAvailable,
    candidates: candidates.filter(
      (row): row is AnnualReminderPreviewCandidate =>
        row.kind === "annual_return" &&
        byId.get(row.referenceId) === row &&
        row.checklist.length > 0,
    ),
  });
  const decisions = new Map(preview.rows.map((row) => [row.referenceId, row]));
  return input.caseIds.map((caseId): TodayDecision => {
    const candidate = byId.get(caseId);
    if (!candidate) return { caseId, status: "unknown" };
    if (candidate.kind === "historical") return { caseId, status: "historical" };
    if (!candidate.checklist.length) return { caseId, status: "unknown" };
    const decision = decisions.get(caseId);
    if (!decision) return { caseId, status: "none" };
    if (decision.status === "eligible" && decision.channel)
      return { caseId, status: "eligible", channel: decision.channel };
    if (decision.status === "skipped" && decision.reason)
      return { caseId, status: "skipped", reason: decision.reason };
    if (decision.review === "rejected_document") return { caseId, status: "requires_review" };
    return { caseId, status: "unknown" };
  });
}
