import { z } from "zod";
import { HKD, type CommercialCurrency } from "./usage";

export const PAYMENT_METHODS = ["fps", "bank_transfer", "cheque", "other"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  fps: "轉數快 FPS",
  bank_transfer: "銀行轉帳",
  cheque: "支票",
  other: "其他",
};

export type InvoiceStatus =
  | "open"
  | "partial"
  | "paid"
  | "void"
  /** Checkout money was refunded or charged back and the balance is owed again. */
  | "partially_refunded"
  | "refunded";
export type PaymentStatus = "pending" | "approved" | "rejected";

export type InvoiceSummary = {
  approvedCents: number;
  simulatedCents: number;
  providerTestCents: number;
  /**
   * Checkout settlements reversed by a refund or chargeback, capped at what
   * checkout settled. Subtracted from the money received, so the ledger no
   * longer reads a refunded invoice as settled.
   */
  reversedCents: number;
  pendingCents: number;
  creditedCents: number;
  outstandingCents: number;
  availableToRecordCents: number;
  status: InvoiceStatus;
  overdue: boolean;
};

export function summarizeInvoice(
  invoice: { amountCents: number; dueDate: string; voidedAt: string | null },
  payments: readonly { amountCents: number; status: PaymentStatus }[],
  credits: readonly { amountCents: number }[],
  today: string,
  simulatedCents = 0,
  providerTestCents = 0,
  reversedCheckoutCents = 0,
): InvoiceSummary {
  const approvedCents = payments
    .filter((payment) => payment.status === "approved")
    .reduce((sum, payment) => sum + payment.amountCents, 0);
  const pendingCents = payments
    .filter((payment) => payment.status === "pending")
    .reduce((sum, payment) => sum + payment.amountCents, 0);
  const creditedCents = credits.reduce((sum, credit) => sum + credit.amountCents, 0);
  const checkoutCents = simulatedCents + providerTestCents;
  const reversedCents = Math.min(Math.max(0, reversedCheckoutCents), checkoutCents);
  const voided = invoice.voidedAt !== null;
  const outstandingCents = voided
    ? 0
    : Math.max(
        0,
        invoice.amountCents - approvedCents - creditedCents - (checkoutCents - reversedCents),
      );
  const availableToRecordCents = Math.max(0, outstandingCents - pendingCents);
  const netReceivedCents = approvedCents + creditedCents + checkoutCents - reversedCents;
  const status: InvoiceStatus = voided
    ? "void"
    : outstandingCents === 0
      ? "paid"
      : reversedCents > 0
        ? netReceivedCents > 0
          ? "partially_refunded"
          : "refunded"
        : approvedCents > 0 || creditedCents > 0 || simulatedCents > 0 || providerTestCents > 0
          ? "partial"
          : "open";
  return {
    approvedCents,
    simulatedCents,
    providerTestCents,
    reversedCents,
    pendingCents,
    creditedCents,
    outstandingCents,
    availableToRecordCents,
    status,
    overdue: !voided && outstandingCents > 0 && today > invoice.dueDate,
  };
}

export const PROVIDERS = ["mock", "stripe", "airwallex"] as const;
export type CollectionProvider = (typeof PROVIDERS)[number];

export const collectionProviderEventSchema = z.strictObject({
  id: z.string().trim().min(1).max(200),
  provider: z.enum(PROVIDERS),
  kind: z.enum(["payment.succeeded", "payment.failed", "refund.succeeded"]),
  invoiceNumber: z.string().regex(/^INV-[0-9]{8}-[A-F0-9]{8}$/),
  amountCents: z.int().positive().max(1_000_000_000_000),
  currency: z.literal(HKD),
  occurredAt: z.iso.datetime(),
});
export type ProviderCollectionEvent = z.infer<typeof collectionProviderEventSchema>;
export type NormalizedProviderEvent = ProviderCollectionEvent & {
  idempotencyKey: string;
  currency: CommercialCurrency;
};

export function normalizeProviderEvent(raw: unknown): NormalizedProviderEvent | null {
  const parsed = collectionProviderEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  return {
    ...parsed.data,
    idempotencyKey: `${parsed.data.provider}:${parsed.data.id}`,
  };
}

function canonicalEvent(event: NormalizedProviderEvent): string {
  return JSON.stringify([
    event.provider,
    event.id,
    event.kind,
    event.invoiceNumber,
    event.amountCents,
    event.currency,
    event.occurredAt,
  ]);
}

/**
 * Provider-neutral replay boundary for a future H4 adapter. It never mutates
 * money records, cannot retry an event and separates conflicting reuse of an
 * idempotency key from an identical replay.
 */
export function dedupeProviderEvents(rawEvents: readonly unknown[]): {
  accepted: NormalizedProviderEvent[];
  duplicates: string[];
  conflicts: string[];
  invalid: number[];
} {
  const seen = new Map<string, NormalizedProviderEvent>();
  const accepted: NormalizedProviderEvent[] = [];
  const duplicates: string[] = [];
  const conflicts: string[] = [];
  const invalid: number[] = [];
  rawEvents.forEach((raw, index) => {
    const event = normalizeProviderEvent(raw);
    if (!event) {
      invalid.push(index);
      return;
    }
    const previous = seen.get(event.idempotencyKey);
    if (!previous) {
      seen.set(event.idempotencyKey, event);
      accepted.push(event);
    } else if (canonicalEvent(previous) === canonicalEvent(event))
      duplicates.push(event.idempotencyKey);
    else conflicts.push(event.idempotencyKey);
  });
  return { accepted, duplicates, conflicts, invalid };
}
