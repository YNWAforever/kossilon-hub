/**
 * Staff-facing delivery evidence for a filing's automated reminders.
 *
 * The rule this module exists to enforce: an outbound record is evidence that
 * something was QUEUED or ACCEPTED BY A PROVIDER, never that the client read or
 * confirmed it. Recipient confirmation is separate evidence in the pilot receipt
 * and is deliberately not a field here, so no screen can infer it from a send.
 *
 * Records are keyed by outbox id because that is the only identity that ties a
 * queue event, its acceptance, and its failure/supersession together. A row that
 * changed hands (retry, reclaim) keeps one id, so the timeline reads as one
 * chase rather than several.
 *
 * Legacy caution: before the queue-event cutover `reminders_sent` and the
 * "Automated reminder sent." event were written at ENQUEUE. Those claims have no
 * queue record and must be shown as unverified bookkeeping, not as provider
 * acceptance — a case whose counter is non-zero but whose ledger has no accepted
 * record gets the caution.
 */

import { reminderMilestoneLabel } from "@/lib/reminder-cadence";

export type ReminderEvidenceEvent = {
  eventType: string;
  metadata: Record<string, unknown> | null;
};

export type ReminderDeliveryState =
  | "queued"
  | "accepted"
  | "failed"
  | "outcome_unknown"
  | "superseded";

export type ReminderDeliveryRecord = {
  outboxId: string;
  milestone: string | null;
  channel: string | null;
  state: ReminderDeliveryState;
  /** Present on accepted records: the provider's reference, not a confirmation. */
  providerMessageId: string | null;
};

export type ReminderDeliveryEvidence = {
  records: ReminderDeliveryRecord[];
  queuedCount: number;
  acceptedCount: number;
  unresolvedCount: number;
  /**
   * True when the filing claims reminders that have no queue/accepted evidence.
   * Render as a caution ("counted before provider acceptance was recorded"),
   * never as delivered.
   */
  legacyCaution: boolean;
  /**
   * Always false. Outbound delivery records cannot establish that the recipient
   * received, read, or confirmed anything; keeping the field explicit stops a
   * later reader from adding an inferred "confirmed" badge.
   */
  recipientConfirmed: false;
};

const STATE_BY_EVENT_TYPE: Record<string, ReminderDeliveryState> = {
  annual_return_reminder_queued: "queued",
  annual_return_reminder_sent: "accepted",
  annual_return_reminder_failed: "failed",
  annual_return_reminder_outcome_unknown: "outcome_unknown",
  annual_return_reminder_superseded: "superseded",
};

function text(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Precedence when contradicting records exist for one outbox.
 *
 * A provider acknowledgement recorded next to its queue record is a genuine
 * receipt and must not be downgraded by anything that follows it. Uncertainty
 * outranks a definitive failure because a row the dispatcher could not resolve
 * may still have been delivered; showing "failed" would invite a duplicate
 * chase. Supersession and failure are both terminal non-deliveries; supersession
 * wins when both are present because it is the reason the chase stopped.
 */
const STATE_PRECEDENCE: Record<ReminderDeliveryState, number> = {
  queued: 0,
  failed: 1,
  superseded: 2,
  outcome_unknown: 3,
  accepted: 4,
};

/**
 * Fold a case's reminder timeline events into one record per outbox id.
 *
 * Order-independent on purpose: callers may hand in a limited or reverse-sorted
 * window (the newest N rows, or a merged server page), and a terminal event must
 * win over the queue event that preceded it even when it sorts first. Identity
 * fields are folded with `??` rather than last-write-wins for the same reason: a
 * terminal event whose metadata omits milestone/channel (the failure reconciler
 * writes a minimal record) still renders the milestone and channel the queue
 * event recorded.
 *
 * Only events carrying a metadata `outboxId` participate. A `sent` event with no
 * sibling `queued` event is the legacy shape and is not reported as accepted.
 */
export function summariseReminderDeliveryEvidence(
  events: readonly ReminderEvidenceEvent[],
  remindersSent: number,
): ReminderDeliveryEvidence {
  const queuedIds = new Set(
    events
      .filter((event) => STATE_BY_EVENT_TYPE[event.eventType] === "queued")
      .map((event) => text(event.metadata?.outboxId)),
  );
  let legacySendRecorded = false;
  const stateByOutbox = new Map<string, ReminderDeliveryState>();
  const identityByOutbox = new Map<
    string,
    { milestone: string | null; channel: string | null; providerMessageId: string | null }
  >();

  for (const event of events) {
    const state = STATE_BY_EVENT_TYPE[event.eventType];
    if (!state) continue;
    const outboxId = text(event.metadata?.outboxId);
    if (!outboxId) continue;

    const priorIdentity = identityByOutbox.get(outboxId);
    identityByOutbox.set(outboxId, {
      milestone: text(event.metadata?.milestone) ?? priorIdentity?.milestone ?? null,
      channel: text(event.metadata?.channel) ?? priorIdentity?.channel ?? null,
      providerMessageId:
        text(event.metadata?.providerMessageId) ?? priorIdentity?.providerMessageId ?? null,
    });

    if (state === "accepted" && !queuedIds.has(outboxId)) {
      legacySendRecorded = true;
      continue;
    }
    const priorState = stateByOutbox.get(outboxId);
    if (!priorState || STATE_PRECEDENCE[state] > STATE_PRECEDENCE[priorState]) {
      stateByOutbox.set(outboxId, state);
    }
  }

  const records: ReminderDeliveryRecord[] = [...stateByOutbox.entries()].map(
    ([outboxId, state]) => {
      const identity = identityByOutbox.get(outboxId);
      return {
        outboxId,
        milestone: identity?.milestone ?? null,
        channel: identity?.channel ?? null,
        state,
        providerMessageId: identity?.providerMessageId ?? null,
      };
    },
  );
  const acceptedCount = records.filter((record) => record.state === "accepted").length;
  const unresolvedCount = records.filter(
    (record) => record.state === "failed" || record.state === "outcome_unknown",
  ).length;
  // A counter with no accepted evidence is the legacy shape: either the events
  // predate the queue record or the number was written at enqueue.
  const legacyCaution = remindersSent > acceptedCount || legacySendRecorded;

  return {
    records,
    queuedCount: records.filter((record) => record.state === "queued").length,
    acceptedCount,
    unresolvedCount,
    legacyCaution,
    recipientConfirmed: false,
  };
}

const STATE_LABEL: Record<ReminderDeliveryState, string> = {
  queued: "已排隊",
  accepted: "供應商已接受",
  failed: "未能送出",
  outcome_unknown: "結果未確定",
  superseded: "已被取代",
};

/**
 * Small presentational block for the staff case view. It renders the per-outbox
 * ledger and the legacy caution; it never renders a "client confirmed" state.
 */
export function ReminderDeliveryEvidenceList({ evidence }: { evidence: ReminderDeliveryEvidence }) {
  if (evidence.records.length === 0 && !evidence.legacyCaution) {
    return <p className="text-sm text-muted-foreground">暫無自動提醒記錄。</p>;
  }

  return (
    <section aria-label="自動提醒送達證據" className="space-y-2">
      {evidence.records.length > 0 ? (
        <ul className="space-y-1 text-sm">
          {evidence.records.map((record) => (
            <li key={record.outboxId} className="text-muted-foreground">
              <span>
                {reminderMilestoneLabel(record.milestone)}：{STATE_LABEL[record.state]}
                {record.channel === "email"
                  ? " · 電郵"
                  : record.channel === "whatsapp"
                    ? " · WhatsApp"
                    : ""}
              </span>
              <div className="break-all text-xs">
                通知編號 <code>{record.outboxId}</code>
              </div>
              {record.providerMessageId ? (
                <div className="break-all text-xs">
                  供應商參考編號 <code>{record.providerMessageId}</code>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {evidence.unresolvedCount > 0 ? (
        <p role="status" className="text-sm text-destructive">
          有 {evidence.unresolvedCount} 次送出結果未確定，請先人手核對再提醒。
        </p>
      ) : null}
      {evidence.legacyCaution ? (
        <p className="text-xs text-muted-foreground">
          此案件的提醒次數可能早於送達證據記錄，只代表曾排隊，未經供應商確認。
        </p>
      ) : null}
    </section>
  );
}
