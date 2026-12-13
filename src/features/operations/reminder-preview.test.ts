import { describe, expect, it } from "vitest";

import {
  buildReminderPreview,
  type AnnualReminderPreviewCandidate,
  type ReminderPreviewCandidate,
  type SubscriptionReminderPreviewCandidate,
} from "./reminder-preview";

const BUSINESS_DATE = "2026-11-29";
const BOTH_CHANNELS = { email: true, whatsapp: true };
const EMAIL_ONLY = { email: true, whatsapp: false };
const NO_CHANNELS = { email: false, whatsapp: false };

function annual(
  overrides: Partial<AnnualReminderPreviewCandidate> = {},
): AnnualReminderPreviewCandidate {
  return {
    kind: "annual_return",
    referenceId: "case-1",
    companyId: "company-1",
    companyName: "Harbour Trading Limited",
    dueDate: "2026-12-15", // 16 days away: the 1_month milestone is applicable
    firedMilestones: [],
    checklist: [{ required: true, status: "Missing" }],
    contact: { email: "secretary@example.test", phone: null },
    ...overrides,
  };
}

function subscription(
  overrides: Partial<SubscriptionReminderPreviewCandidate> = {},
): SubscriptionReminderPreviewCandidate {
  return {
    kind: "service_subscription",
    referenceId: "subscription-1",
    companyId: "company-2",
    companyName: "Jade Peak Services Limited",
    renewalDate: "2026-12-15",
    periods: [],
    contact: { email: "secretary@example.test", phone: null },
    ...overrides,
  };
}

function build(
  candidates: ReminderPreviewCandidate[],
  channels = BOTH_CHANNELS,
  portalOriginAvailable = true,
) {
  return buildReminderPreview({
    businessDate: BUSINESS_DATE,
    channels,
    portalOriginAvailable,
    candidates,
  });
}

describe("annual-return reminder preview", () => {
  it("routes a dual-channel contact to email on an email-only firm", () => {
    const preview = build(
      [annual({ contact: { email: "secretary@example.test", phone: "+85290000001" } })],
      EMAIL_ONLY,
    );

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "eligible",
        channel: "email",
        milestone: "1_month",
        reviewTarget: null,
      }),
    ]);
    // The preview decides eligibility; it does not copy the contact book. The
    // recipient address stays in the repository and never reaches the screen.
    expect(preview.rows[0]).not.toHaveProperty("recipient");
    expect(JSON.stringify(preview)).not.toContain("secretary@example.test");
    expect(preview.counts).toMatchObject({ eligible: 1, skipped: 0, requiresReview: 0, total: 1 });
  });

  it("uses WhatsApp first only when that channel is configured and the phone exists", () => {
    const preview = build([annual({ contact: { email: null, phone: "+85290000001" } })]);

    expect(preview.rows[0]).toMatchObject({ status: "eligible", channel: "whatsapp" });
  });

  it("does not promise an email reminder when no app origin can carry its filing link", () => {
    const preview = build([annual()], EMAIL_ONLY, false);

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "skipped",
        reason: "no_portal_origin",
        reviewTarget: null,
      }),
    ]);
    expect(preview.bySkipReason.no_portal_origin).toBe(1);
  });

  it("still allows a WhatsApp reminder when only the portal origin is missing", () => {
    const preview = build(
      [annual({ contact: { email: "secretary@example.test", phone: "+85290000001" } })],
      BOTH_CHANNELS,
      false,
    );

    expect(preview.rows[0]).toMatchObject({ status: "eligible", channel: "whatsapp" });
  });

  it("reports a missing primary contact as a skip with a route to the contact editor", () => {
    const preview = build([annual({ contact: null })]);

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "skipped",
        reason: "no_primary_contact",
        reviewTarget: "contacts",
      }),
    ]);
    expect(preview.bySkipReason.no_primary_contact).toBe(1);
  });

  it("reports an unusable primary contact separately from a missing one", () => {
    const preview = build([annual({ contact: { email: " ", phone: "" } })]);

    expect(preview.rows[0]).toMatchObject({
      status: "skipped",
      reason: "unreachable_primary_contact",
      reviewTarget: "contacts",
    });
  });

  it("does not offer the contact editor as a fix when no channel is configured", () => {
    const preview = build([annual()], NO_CHANNELS);

    expect(preview.rows[0]).toMatchObject({
      status: "skipped",
      reason: "no_configured_channel",
      reviewTarget: null,
    });
    expect(preview.bySkipReason.no_configured_channel).toBe(1);
  });

  it("keeps a case with nothing outstanding out of the preview", () => {
    const preview = build([annual({ checklist: [{ required: true, status: "Received" }] })]);

    expect(preview.rows).toEqual([]);
    expect(preview.counts.total).toBe(0);
  });

  it("hands a rejected document after the cadence is spent to a person, not to the sweep", () => {
    const preview = build([
      annual({
        dueDate: "2026-12-03", // 4 days away: 1_week is the applicable milestone
        firedMilestones: ["1_week"],
        checklist: [{ required: true, status: "Rejected" }],
      }),
    ]);

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "requires_review",
        review: "rejected_document",
        reviewTarget: "annual-return-case",
        milestone: "1_week",
      }),
    ]);
    expect(preview.counts).toMatchObject({ eligible: 0, requiresReview: 1 });
  });

  it("does not manufacture follow-up work when the spent case owes nothing", () => {
    const preview = build([
      annual({
        dueDate: "2026-12-03",
        firedMilestones: ["1_week"],
        checklist: [{ required: true, status: "Verified" }],
      }),
    ]);

    expect(preview.rows).toEqual([]);
  });

  it("ignores a case that is further out than the first milestone window", () => {
    const preview = build([annual({ dueDate: "2027-02-15" })]);

    expect(preview.rows).toEqual([]);
  });
});

describe("service-subscription reminder preview", () => {
  it("marks an unrecorded milestone for the current renewal eligible", () => {
    const preview = build([subscription()]);

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "eligible",
        milestone: "1_month",
        reviewTarget: null,
      }),
    ]);
  });

  it("treats a recorded queued period as spent instead of eligible", () => {
    const preview = build([
      subscription({ periods: [{ milestone: "1_month", outcome: "queued" }] }),
    ]);

    expect(preview.rows).toEqual([]);
  });

  it("never labels a legacy_hold period eligible and marks it for staff review", () => {
    const preview = build([
      subscription({ periods: [{ milestone: "1_month", outcome: "legacy_hold" }] }),
    ]);

    expect(preview.rows).toEqual([
      expect.objectContaining({
        status: "requires_review",
        review: "legacy_hold",
        reviewTarget: "service-subscriptions",
        milestone: "1_month",
      }),
    ]);
    expect(preview.counts).toMatchObject({ eligible: 0, requiresReview: 1 });
  });

  it("still marks the next unrecorded milestone eligible after a spent one", () => {
    const preview = build([
      subscription({
        renewalDate: "2026-12-04", // 5 days away: 1_week is applicable
        periods: [{ milestone: "1_month", outcome: "queued" }],
      }),
    ]);

    expect(preview.rows).toEqual([
      expect.objectContaining({ status: "eligible", milestone: "1_week" }),
    ]);
  });

  it("scopes milestones to the renewal period, so the same milestone is eligible the next year", () => {
    const nextYear = buildReminderPreview({
      businessDate: "2027-11-29",
      channels: BOTH_CHANNELS,
      portalOriginAvailable: true,
      candidates: [subscription({ renewalDate: "2027-12-15", periods: [] })],
    });

    expect(nextYear.rows).toEqual([
      expect.objectContaining({ status: "eligible", milestone: "1_month" }),
    ]);
  });

  it("reports an unreachable contact for a due renewal with the contact editor route", () => {
    const preview = build([subscription({ contact: null })]);

    expect(preview.rows[0]).toMatchObject({
      status: "skipped",
      reason: "no_primary_contact",
      reviewTarget: "contacts",
    });
  });
});

describe("reminder preview totals", () => {
  it("reports a truncated read instead of presenting it as a complete list", () => {
    const preview = buildReminderPreview({
      businessDate: BUSINESS_DATE,
      channels: BOTH_CHANNELS,
      portalOriginAvailable: true,
      truncated: { annual: true },
      candidates: [],
    });

    expect(preview.truncated).toEqual({ annual: true, subscriptions: false });
  });

  it("orders review work first and counts every status once", () => {
    const preview = build([
      annual({ referenceId: "case-eligible", contact: { email: "a@example.test", phone: null } }),
      annual({ referenceId: "case-skipped", contact: null }),
      subscription({ periods: [{ milestone: "1_month", outcome: "legacy_hold" }] }),
    ]);

    expect(preview.rows.map((row) => row.status)).toEqual([
      "requires_review",
      "skipped",
      "eligible",
    ]);
    expect(preview.counts).toEqual({ eligible: 1, skipped: 1, requiresReview: 1, total: 3 });
    expect(preview.bySkipReason).toEqual({
      no_primary_contact: 1,
      unreachable_primary_contact: 0,
      no_configured_channel: 0,
      no_portal_origin: 0,
      automation_paused: 0,
    });
  });
});
