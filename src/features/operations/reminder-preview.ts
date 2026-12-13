import { shouldChaseClient, type ChecklistItemState } from "@/features/annual-return/outstanding";
import {
  reminderSkipDescription,
  resolveReminderRecipient,
  type ReminderChannels,
  type ReminderSkipReason,
} from "@/features/notifications/reminder-recipient";
import { dueMilestone, type ReminderMilestone } from "@/lib/reminder-cadence";
/**
 * Release 1 of the pilot: a read-only answer to "what would the reminder sweep
 * do, and which of those reminders will silently fail?".
 *
 * Nothing here writes, and nothing here sends. The sweep itself lives in the
 * annual-return and service-subscription repositories and is owned by that
 * review; this module only replays its eligibility rules over rows those
 * repositories would consider, so staff can fix a missing contact or review a
 * held renewal period before sending is enabled.
 *
 * Two rules are deliberate:
 *
 * - `eligible` means "the sweep would queue this on its next tick". It is never
 *   called queued: a queued notification already exists and cannot be claimed
 *   again, and conflating the two would overstate what is in the outbox.
 * - `legacy_hold` is never eligible. Migration backfills subscription periods
 *   whose milestone fired before renewal periods were scoped, so whether that
 *   client was already reminded cannot be decided by the code. A person decides.
 */

export type ReminderPreviewKind = "annual_return" | "service_subscription";

export type ReminderPreviewStatus = "eligible" | "skipped" | "requires_review";

/**
 * Preview-only extension of the sweep's recipient skip reasons.
 *
 * `no_portal_origin` is a deployment fact, not a contact fact: the annual sweep
 * records it when an email reminder would need a protected filing link and no
 * app origin is configured. It is kept here rather than widening the shared
 * recipient contract with a reason the resolver cannot produce.
 */
export type ReminderPreviewSkipReason =
  | ReminderSkipReason
  | "no_portal_origin"
  | "automation_paused";

export type ReminderPreviewReview = "legacy_hold" | "rejected_document";

export type ReminderPreviewReviewTarget =
  | "contacts"
  | "service-subscriptions"
  | "annual-return-case";

export type ReminderContact = { email: string | null; phone: string | null } | null;

export type AnnualReminderPreviewCandidate = {
  kind: "annual_return";
  paused?: boolean;
  /** Annual-return case id, used for navigation when a rejected document needs follow-up. */
  referenceId: string;
  companyId: string;
  companyName: string;
  /** YYYY-MM-DD filing due date. */
  dueDate: string;
  firedMilestones: readonly ReminderMilestone[];
  checklist: readonly ChecklistItemState[];
  contact: ReminderContact;
};

export type SubscriptionReminderPeriodPreview = {
  milestone: ReminderMilestone;
  outcome: "queued" | "legacy_hold";
};

export type SubscriptionReminderPreviewCandidate = {
  kind: "service_subscription";
  paused?: boolean;
  /** Service-subscription id. */
  referenceId: string;
  companyId: string;
  companyName: string;
  /** YYYY-MM-DD; reminder milestones are scoped to this renewal period. */
  renewalDate: string;
  /** Periods already recorded for this renewal only, never a prior renewal year. */
  periods: readonly SubscriptionReminderPeriodPreview[];
  contact: ReminderContact;
};

export type ReminderPreviewCandidate =
  | AnnualReminderPreviewCandidate
  | SubscriptionReminderPreviewCandidate;

/**
 * One line of the preview.
 *
 * The recipient address is never carried here. Staff need the company, the
 * deadline, the decision and a route to fix it; an operations screen that
 * renders every primary contact's phone number is a copy of the address book,
 * not a reminder preview.
 */
export type ReminderPreviewRow = {
  kind: ReminderPreviewKind;
  companyId: string;
  companyName: string;
  referenceId: string;
  /** Filing due date (annual return) or renewal date (subscription). */
  dueDate: string;
  milestone: ReminderMilestone;
  status: ReminderPreviewStatus;
  /** Present when `status === "eligible"`: the channel the sweep would use. */
  channel?: "email" | "whatsapp";
  /** Present when `status === "skipped"`. */
  reason?: ReminderPreviewSkipReason;
  /** Present when `status === "requires_review"`. */
  review?: ReminderPreviewReview;
  /** Where a person goes to resolve this row; `null` when no screen can fix it. */
  reviewTarget: ReminderPreviewReviewTarget | null;
};

export type ReminderPreviewCounts = {
  /** Due reminders the sweep would queue on its next tick. */
  eligible: number;
  /** Due reminders whose recipient cannot be reached; the sweep would record a skip. */
  skipped: number;
  /** Due reminders that must be decided by a person before any sending. */
  requiresReview: number;
  total: number;
};

export type ReminderPreview = {
  businessDate: string;
  counts: ReminderPreviewCounts;
  bySkipReason: Record<ReminderPreviewSkipReason, number>;
  rows: ReminderPreviewRow[];
  /**
   * True when a candidate read stopped at the preview's scan limit. The counts
   * are then a floor over what was read, not a firm total, and the screen must
   * say so rather than presenting a truncated preview as the whole picture.
   */
  truncated: { annual: boolean; subscriptions: boolean };
};

const SKIP_REASONS: readonly ReminderPreviewSkipReason[] = [
  ...(Object.keys(reminderSkipDescription) as ReminderSkipReason[]),
  "no_portal_origin",
  "automation_paused",
];

const STATUS_ORDER: Record<ReminderPreviewStatus, number> = {
  requires_review: 0,
  skipped: 1,
  eligible: 2,
};

/**
 * Replays the sweep's eligibility rules without touching the database.
 *
 * Inputs are the rows the preview repository read; the recipient resolver is
 * the same function the sweep uses, so the preview cannot disagree with the
 * sweep about whether a contact is reachable, only about when the data changed.
 */
export function buildReminderPreview(input: {
  businessDate: string;
  channels: ReminderChannels;
  candidates: readonly ReminderPreviewCandidate[];
  /**
   * Whether an app origin is configured. Email reminders for annual returns
   * carry a protected filing link; without an origin the sweep records a skip,
   * so the preview must not call that reminder eligible either.
   */
  portalOriginAvailable: boolean;
  /** Per-kind scan-truncation flags from the repository read. */
  truncated?: { annual?: boolean; subscriptions?: boolean };
}): ReminderPreview {
  const rows: ReminderPreviewRow[] = [];
  for (const candidate of input.candidates) {
    if (candidate.kind === "annual_return") {
      rows.push(
        ...annualReturnRows(
          candidate,
          input.businessDate,
          input.channels,
          input.portalOriginAvailable,
        ),
      );
    } else {
      rows.push(...subscriptionRows(candidate, input.businessDate, input.channels));
    }
  }
  rows.sort(compareRows);

  const bySkipReason = Object.fromEntries(SKIP_REASONS.map((reason) => [reason, 0])) as Record<
    ReminderPreviewSkipReason,
    number
  >;
  for (const row of rows) {
    if (row.status === "skipped" && row.reason) bySkipReason[row.reason] += 1;
  }

  const counts = {
    eligible: rows.filter((row) => row.status === "eligible").length,
    skipped: rows.filter((row) => row.status === "skipped").length,
    requiresReview: rows.filter((row) => row.status === "requires_review").length,
    total: rows.length,
  };

  return {
    businessDate: input.businessDate,
    counts,
    bySkipReason,
    rows,
    truncated: {
      annual: input.truncated?.annual === true,
      subscriptions: input.truncated?.subscriptions === true,
    },
  };
}

function annualReturnRows(
  candidate: AnnualReminderPreviewCandidate,
  businessDate: string,
  channels: ReminderChannels,
  portalOriginAvailable: boolean,
): ReminderPreviewRow[] {
  // `applicable` is the milestone this case has reached regardless of history.
  // When it has already fired, dueMilestone stops for good by design: the sweep
  // does not cascade through the less-urgent milestones one tick at a time.
  const applicable = dueMilestone(candidate.dueDate, businessDate, []);
  if (applicable === null) return [];

  const base = rowBase(candidate, candidate.dueDate, applicable);

  if (candidate.firedMilestones.includes(applicable)) {
    // The cadence is spent. If the client still owes a rejected document there
    // is no automatic chase left to send, so the preview hands it to a person
    // rather than showing it as eligible.
    if (!shouldChaseClient({ checklist: candidate.checklist })) return [];
    const hasRejected = candidate.checklist.some(
      (item) => item.required && item.status === "Rejected",
    );
    return hasRejected
      ? [
          {
            ...base,
            status: "requires_review",
            review: "rejected_document",
            reviewTarget: "annual-return-case",
          },
        ]
      : [];
  }

  // A client whose required documents have all arrived is never chased again,
  // even if a milestone is technically due. The sweep records a skip for this;
  // it is not a recipient problem, so it is not shown as staff work.
  if (!shouldChaseClient({ checklist: candidate.checklist })) return [];

  const target = resolveReminderRecipient(candidate.contact, channels);
  if ("reason" in target) {
    return [
      {
        ...base,
        status: "skipped",
        reason: target.reason,
        reviewTarget: target.reason === "no_configured_channel" ? null : "contacts",
      },
    ];
  }

  if (candidate.paused) {
    return [{ ...base, status: "skipped", reason: "automation_paused", reviewTarget: "contacts" }];
  }

  // The annual sweep builds an absolute, sign-in-gated filing link for email.
  // Without a configured app origin it records `no_portal_origin` and sends
  // nothing, so the preview cannot call this row eligible.
  if (target.channel === "email" && !portalOriginAvailable) {
    return [
      {
        ...base,
        status: "skipped",
        reason: "no_portal_origin",
        // The fix is deployment configuration, not something a client detail
        // screen can change.
        reviewTarget: null,
      },
    ];
  }

  return [{ ...base, status: "eligible", channel: target.channel, reviewTarget: null }];
}

function subscriptionRows(
  candidate: SubscriptionReminderPreviewCandidate,
  businessDate: string,
  channels: ReminderChannels,
): ReminderPreviewRow[] {
  const applicable = dueMilestone(candidate.renewalDate, businessDate, []);
  if (applicable === null) return [];

  const rows: ReminderPreviewRow[] = [];

  // Preserve legacy history: every held period for the CURRENT renewal is shown
  // for review. A held milestone never becomes eligible, here or in the sweep.
  const held = new Set<ReminderMilestone>();
  for (const period of candidate.periods) {
    if (period.outcome !== "legacy_hold" || held.has(period.milestone)) continue;
    held.add(period.milestone);
    rows.push({
      ...rowBase(candidate, candidate.renewalDate, period.milestone),
      status: "requires_review",
      review: "legacy_hold",
      reviewTarget: "service-subscriptions",
    });
  }

  // Any recorded period — queued or held — means the milestone is spent for this
  // renewal and cannot be claimed again. Only an unrecorded milestone can be
  // eligible, and only when its contact is reachable.
  const spent = candidate.periods.map((period) => period.milestone);
  const due = dueMilestone(candidate.renewalDate, businessDate, spent);
  if (due === null) return rows;

  const target = resolveReminderRecipient(candidate.contact, channels);
  if ("reason" in target) {
    rows.push({
      ...rowBase(candidate, candidate.renewalDate, due),
      status: "skipped",
      reason: target.reason,
      reviewTarget: target.reason === "no_configured_channel" ? null : "contacts",
    });
    return rows;
  }

  if (candidate.paused) {
    rows.push({
      ...rowBase(candidate, candidate.renewalDate, due),
      status: "skipped",
      reason: "automation_paused",
      reviewTarget: "contacts",
    });
    return rows;
  }

  rows.push({
    ...rowBase(candidate, candidate.renewalDate, due),
    status: "eligible",
    channel: target.channel,
    reviewTarget: null,
  });
  return rows;
}

function rowBase(
  candidate: ReminderPreviewCandidate,
  dueDate: string,
  milestone: ReminderMilestone,
): Omit<ReminderPreviewRow, "status" | "reviewTarget"> {
  return {
    kind: candidate.kind,
    companyId: candidate.companyId,
    companyName: candidate.companyName,
    referenceId: candidate.referenceId,
    dueDate,
    milestone,
  };
}

function compareRows(left: ReminderPreviewRow, right: ReminderPreviewRow): number {
  const byStatus = STATUS_ORDER[left.status] - STATUS_ORDER[right.status];
  if (byStatus !== 0) return byStatus;
  const byDate = left.dueDate.localeCompare(right.dueDate);
  if (byDate !== 0) return byDate;
  const byCompany = left.companyName.localeCompare(right.companyName, "zh-Hant");
  if (byCompany !== 0) return byCompany;
  return left.milestone.localeCompare(right.milestone);
}
