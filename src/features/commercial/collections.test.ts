import { describe, expect, it } from "vitest";
import { dedupeProviderEvents, normalizeProviderEvent, summarizeInvoice } from "./collections";

const invoice = { amountCents: 180_000, dueDate: "2026-12-31", voidedAt: null };

describe("invoice ledger projection", () => {
  it("separates approved, pending and credited amounts from balances owed", () => {
    expect(
      summarizeInvoice(
        invoice,
        [
          { amountCents: 80_000, status: "approved" },
          { amountCents: 50_000, status: "pending" },
          { amountCents: 20_000, status: "rejected" },
        ],
        [{ amountCents: 10_000 }],
        "2026-12-16",
      ),
    ).toEqual({
      approvedCents: 80_000,
      simulatedCents: 0,
      providerTestCents: 0,
      pendingCents: 50_000,
      creditedCents: 10_000,
      outstandingCents: 90_000,
      availableToRecordCents: 40_000,
      status: "partial",
      overdue: false,
    });
  });
  it("counts Stripe test-mode settlement separately from mock simulation and manual approval", () => {
    expect(
      summarizeInvoice(
        invoice,
        [{ amountCents: 10_000, status: "approved" }],
        [{ amountCents: 5_000 }],
        "2026-12-16",
        25_000,
        100_000,
      ),
    ).toEqual({
      approvedCents: 10_000,
      simulatedCents: 25_000,
      providerTestCents: 100_000,
      pendingCents: 0,
      creditedCents: 5_000,
      outstandingCents: 40_000,
      availableToRecordCents: 40_000,
      status: "partial",
      overdue: false,
    });
  });
  it("marks a settled invoice paid and an outstanding past-due invoice overdue", () => {
    expect(
      summarizeInvoice(invoice, [{ amountCents: 180_000, status: "approved" }], [], "2027-01-02"),
    ).toMatchObject({ outstandingCents: 0, status: "paid", overdue: false });
    expect(summarizeInvoice(invoice, [], [], "2027-01-01")).toMatchObject({
      outstandingCents: 180_000,
      status: "open",
      overdue: true,
    });
    expect(
      summarizeInvoice({ ...invoice, voidedAt: "2026-12-16T00:00:00.000Z" }, [], [], "2027-01-01"),
    ).toMatchObject({ outstandingCents: 0, availableToRecordCents: 0, status: "void" });
  });
});

describe("provider-neutral collection events", () => {
  const event = {
    id: "evt_123",
    provider: "mock",
    kind: "payment.succeeded",
    invoiceNumber: "INV-20261216-A1B2C3D4",
    amountCents: 180_000,
    currency: "HKD",
    occurredAt: "2026-12-16T09:00:00.000Z",
  };
  it("normalises a bounded event and uses provider plus id as its replay key", () => {
    expect(normalizeProviderEvent(event)).toEqual({
      ...event,
      idempotencyKey: "mock:evt_123",
    });
    expect(normalizeProviderEvent({ ...event, currency: "USD" })).toBeNull();
    expect(normalizeProviderEvent({ ...event, amountCents: -1 })).toBeNull();
  });
  it("accepts an identical replay once and separates conflicting key reuse", () => {
    const result = dedupeProviderEvents([
      event,
      { ...event },
      { ...event, amountCents: 170_000 },
      { ...event, id: "evt_bad", currency: "USD" },
    ]);
    expect(result.accepted).toHaveLength(1);
    expect(result.duplicates).toEqual(["mock:evt_123"]);
    expect(result.conflicts).toEqual(["mock:evt_123"]);
    expect(result.invalid).toEqual([3]);
  });
});
