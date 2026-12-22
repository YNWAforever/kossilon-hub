import { z } from "zod";
import { pastOrTodaySchema } from "@/lib/calendar-date";
export const PAYMENT_RETURN_REASONS = [
  "unreadable",
  "amount_mismatch",
  "date_mismatch",
  "duplicate_proof",
  "wrong_account",
  "other",
] as const;
const INVALID_AMOUNT = "請輸入大於 0 的金額，最多兩位小數，例如 1200.50。";
const source = {
  caseId: z.string().guid(),
  paymentId: z.string().guid(),
  documentId: z.string().guid(),
  proofVersionId: z.string().guid(),
  expectedVersion: z.string().regex(/^[0-9a-f]{32}$/),
};
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (value) => !isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value,
    "Actual valid date required",
  );
export const recordPaymentEvidenceSchema = z
  .object({
    ...source,
    amount: z
      .string()
      .regex(/^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/, INVALID_AMOUNT)
      .refine((v) => Number(v) > 0, INVALID_AMOUNT),
    receivedOn: date.pipe(pastOrTodaySchema),
    reference: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export const paymentReviewSchema = z
  .object({
    ...source,
    decision: z.enum(["verified", "rejected"]),
    reasonCode: z.enum(PAYMENT_RETURN_REASONS).optional(),
    reasonText: z.string().trim().min(1).max(500).optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    if (value.decision === "rejected" && (!value.reasonCode || !value.reasonText))
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Concrete return reason is required" });
  });
export type PaymentReviewInput = z.infer<typeof paymentReviewSchema>;
