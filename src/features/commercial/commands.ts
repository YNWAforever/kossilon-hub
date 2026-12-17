import { z } from "zod";
import { SUBSCRIPTION_STATUSES } from "./entitlements";
import { PAYMENT_METHODS } from "./collections";
import { PLAN_KEYS } from "./plans";
import { HKD } from "./usage";

const reason = z.string().trim().min(3).max(300);
const expectedRevision = z.int().positive();
const amountCents = z.int().positive().max(1_000_000_000_000);
const isoDate = z.iso.date();

export const checkoutCommand = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("start"),
    invoiceId: z.uuid(),
    idempotencyKey: z.uuid(),
    expectedCents: amountCents,
  }),
  z.strictObject({
    action: z.literal("simulate"),
    sessionId: z.uuid(),
    kind: z.enum(["payment.succeeded", "payment.failed", "refund.succeeded", "chargeback"]),
  }),
  z.strictObject({ action: z.literal("resume"), sessionId: z.uuid() }),
  z.strictObject({ action: z.literal("acknowledge"), exceptionId: z.uuid() }),
]);
export type CheckoutCommand = z.infer<typeof checkoutCommand>;

export const limitOverridesInput = z
  .strictObject({
    activeCompanies: z.int().min(1).max(1_000_000).nullable().optional(),
    staffSeats: z.int().min(1).max(100_000).nullable().optional(),
    storageBytes: z.int().min(1).max(1_099_511_627_776).nullable().optional(),
    monthlyScans: z.int().min(1).max(100_000_000).nullable().optional(),
    monthlyOutboundMessages: z.int().min(1).max(100_000_000).nullable().optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "At least one override field is required");

export const subscriptionCommand = z
  .discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("initialize"),
      planKey: z.enum(PLAN_KEYS),
      status: z.enum(["trial", "active"]),
      trialDays: z.int().min(1).max(90).nullable().optional(),
      monthlyPriceCents: z.int().min(0).max(1_000_000_000).nullable().optional(),
      reason,
    }),
    z.strictObject({
      action: z.literal("change-plan"),
      expectedRevision,
      planKey: z.enum(PLAN_KEYS),
      reason,
    }),
    z.strictObject({
      action: z.literal("change-status"),
      expectedRevision,
      status: z.enum(SUBSCRIPTION_STATUSES),
      termDays: z.int().min(1).max(90).nullable().optional(),
      reason,
    }),
    z.strictObject({
      action: z.literal("override-limits"),
      expectedRevision,
      overrides: limitOverridesInput,
      reason,
    }),
    z.strictObject({
      action: z.literal("set-price"),
      expectedRevision,
      monthlyPriceCents: z.int().min(0).max(1_000_000_000).nullable(),
      reason,
    }),
  ])
  .superRefine((command, context) => {
    if (
      command.action === "initialize" &&
      command.status === "trial" &&
      command.trialDays == null
    ) {
      context.addIssue({ code: "custom", path: ["trialDays"], message: "Trial days are required" });
    }
    if (
      command.action === "change-status" &&
      (command.status === "trial" || command.status === "grace") &&
      command.termDays == null
    ) {
      context.addIssue({ code: "custom", path: ["termDays"], message: "Term days are required" });
    }
  });
export type SubscriptionCommand = z.infer<typeof subscriptionCommand>;

export const collectionCommand = z
  .discriminatedUnion("action", [
    z.strictObject({
      action: z.literal("create-invoice"),
      idempotencyKey: z.uuid(),
      description: z.string().trim().min(3).max(240),
      amountCents,
      currency: z.literal(HKD),
      dueDate: isoDate,
      periodStart: isoDate.nullable().optional(),
      periodEnd: isoDate.nullable().optional(),
    }),
    z.strictObject({
      action: z.literal("record-payment"),
      invoiceId: z.uuid(),
      amountCents,
      method: z.enum(PAYMENT_METHODS),
      reference: z.string().trim().min(3).max(120),
      receivedOn: isoDate,
    }),
    z.strictObject({
      action: z.literal("review-payment"),
      paymentId: z.uuid(),
      decision: z.enum(["approved", "rejected"]),
      reason,
    }),
    z.strictObject({
      action: z.literal("issue-credit"),
      idempotencyKey: z.uuid(),
      invoiceId: z.uuid(),
      amountCents,
      reason,
    }),
    z.strictObject({
      action: z.literal("void-invoice"),
      invoiceId: z.uuid(),
      reason,
    }),
  ])
  .superRefine((command, context) => {
    if (command.action !== "create-invoice") return;
    const start = command.periodStart ?? null;
    const end = command.periodEnd ?? null;
    if ((start === null) !== (end === null))
      context.addIssue({
        code: "custom",
        path: ["periodEnd"],
        message: "Both period dates are required together",
      });
    if (start && end && start > end)
      context.addIssue({
        code: "custom",
        path: ["periodEnd"],
        message: "Period end precedes start",
      });
  });
export type CollectionCommand = z.infer<typeof collectionCommand>;
