import { describe, expect, it } from "vitest";

import {
  summariseReminderDeliveryEvidence,
  type ReminderEvidenceEvent,
} from "./reminder-delivery-evidence";

const OUTBOX = "aaaaaaaa-1111-4111-8111-111111111111";

function queued(overrides: Record<string, unknown> = {}): ReminderEvidenceEvent {
  return {
    eventType: "annual_return_reminder_queued",
    metadata: { outboxId: OUTBOX, milestone: "1_month", channel: "email", ...overrides },
  };
}

function accepted(overrides: Record<string, unknown> = {}): ReminderEvidenceEvent {
  return {
    eventType: "annual_return_reminder_sent",
    metadata: {
      outboxId: OUTBOX,
      milestone: "1_month",
      channel: "email",
      providerMessageId: "wamid.ok",
      ...overrides,
    },
  };
}

describe("reminder delivery evidence", () => {
  it("shows a queued reminder as queued until a provider accepts it", () => {
    const queuedOnly = summariseReminderDeliveryEvidence([queued()], 0);
    expect(queuedOnly.records).toHaveLength(1);
    expect(queuedOnly.records[0]).toMatchObject({ outboxId: OUTBOX, state: "queued" });
    expect(queuedOnly.acceptedCount).toBe(0);
    // Nothing was counted at enqueue, so a fresh queue-only case is not "legacy".
    expect(queuedOnly.legacyCaution).toBe(false);

    const acceptedOnly = summariseReminderDeliveryEvidence([queued(), accepted()], 1);
    expect(acceptedOnly.records[0]).toMatchObject({
      state: "accepted",
      providerMessageId: "wamid.ok",
    });
    expect(acceptedOnly.acceptedCount).toBe(1);
    expect(acceptedOnly.legacyCaution).toBe(false);
  });

  it("treats provider acceptance as a genuine receipt even beside a failure record", () => {
    // Newest-first window, and the failure record carries no milestone/channel:
    // the fold must keep the accepted receipt and the queued identity.
    const reverseWindow = summariseReminderDeliveryEvidence(
      [
        {
          eventType: "annual_return_reminder_failed",
          metadata: { outboxId: OUTBOX },
        },
        queued(),
        accepted(),
      ],
      1,
    );
    expect(reverseWindow.records[0]).toMatchObject({
      outboxId: OUTBOX,
      state: "accepted",
      milestone: "1_month",
      channel: "email",
    });
    expect(reverseWindow.unresolvedCount).toBe(0);
    expect(reverseWindow.acceptedCount).toBe(1);
    // A real receipt backs the counted reminder: nothing to caution about.
    expect(reverseWindow.legacyCaution).toBe(false);
  });

  it("does not downgrade an unknown outcome to a definitive failure", () => {
    const evidence = summariseReminderDeliveryEvidence(
      [
        queued(),
        {
          eventType: "annual_return_reminder_failed",
          metadata: { outboxId: OUTBOX, milestone: "1_month", channel: "email" },
        },
        {
          eventType: "annual_return_reminder_outcome_unknown",
          metadata: { outboxId: OUTBOX },
        },
      ],
      0,
    );

    expect(evidence.records[0]).toMatchObject({ state: "outcome_unknown" });
    expect(evidence.unresolvedCount).toBe(1);
  });

  it("warns when multiple reminders are counted but only one has accepted evidence", () => {
    const evidence = summariseReminderDeliveryEvidence([queued(), accepted()], 3);

    expect(evidence.acceptedCount).toBe(1);
    expect(evidence.legacyCaution).toBe(true);
  });

  it("keys records per outbox so two chases for one case stay separate", () => {
    const other = "bbbbbbbb-2222-4222-8222-222222222222";
    const evidence = summariseReminderDeliveryEvidence(
      [queued(), accepted(), queued({ outboxId: other, milestone: "1_week" })],
      1,
    );

    expect(evidence.records.map((record) => record.outboxId).sort()).toEqual(
      [OUTBOX, other].sort(),
    );
    expect(evidence.queuedCount).toBe(1);
    expect(evidence.acceptedCount).toBe(1);
  });

  it("treats a sent event with no queue record as legacy bookkeeping, not acceptance", () => {
    const evidence = summariseReminderDeliveryEvidence([accepted()], 1);

    expect(evidence.records).toHaveLength(0);
    expect(evidence.acceptedCount).toBe(0);
    expect(evidence.legacyCaution).toBe(true);
  });

  it("preserves the recorded unknown outcome of a legacy send", () => {
    const unknown = {
      eventType: "annual_return_reminder_outcome_unknown",
      metadata: { outboxId: OUTBOX },
    };
    for (const events of [
      [unknown, accepted()],
      [accepted(), unknown],
    ]) {
      expect(summariseReminderDeliveryEvidence(events, 1)).toMatchObject({
        records: [{ outboxId: OUTBOX, state: "outcome_unknown" }],
        unresolvedCount: 1,
        acceptedCount: 0,
        legacyCaution: true,
      });
    }
  });

  it("reports a counter with no accepted evidence as a legacy caution", () => {
    expect(summariseReminderDeliveryEvidence([], 2)).toMatchObject({
      records: [],
      acceptedCount: 0,
      legacyCaution: true,
    });
    expect(summariseReminderDeliveryEvidence([], 0).legacyCaution).toBe(false);
  });

  it("keeps failures, unknown outcomes and supersessions visible and counted", () => {
    const evidence = summariseReminderDeliveryEvidence(
      [
        queued(),
        {
          eventType: "annual_return_reminder_failed",
          metadata: { outboxId: OUTBOX, milestone: "1_month", channel: "email" },
        },
        {
          eventType: "annual_return_reminder_outcome_unknown",
          metadata: { outboxId: OUTBOX, milestone: "1_month", channel: "email" },
        },
        {
          eventType: "annual_return_reminder_superseded",
          metadata: {
            outboxId: "cccccccc-3333-4333-8333-333333333333",
            milestone: "2_week",
          },
        },
      ],
      0,
    );

    expect(evidence.records.find((record) => record.outboxId === OUTBOX)?.state).toBe(
      "outcome_unknown",
    );
    expect(evidence.unresolvedCount).toBe(1);
    expect(evidence.records.some((record) => record.state === "superseded")).toBe(true);
  });

  it("never infers that the client confirmed anything", () => {
    const evidence = summariseReminderDeliveryEvidence([queued(), accepted()], 1);
    expect(evidence.recipientConfirmed).toBe(false);
  });
});
