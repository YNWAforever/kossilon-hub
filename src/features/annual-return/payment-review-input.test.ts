import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { recordPaymentEvidenceSchema } from "./payment-review-input";

const id = "11111111-1111-4111-8111-111111111111";
const input = {
  caseId: id,
  paymentId: id,
  documentId: id,
  proofVersionId: id,
  expectedVersion: "a".repeat(32),
  amount: "1000",
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T17:00:00Z")); // 22 December in Hong Kong
});
afterEach(() => vi.useRealTimers());

it("accepts money received up to today in Hong Kong, not later", () => {
  const parse = (receivedOn: string) =>
    recordPaymentEvidenceSchema.safeParse({ ...input, receivedOn }).success;
  expect(parse("2026-12-22")).toBe(true);
  expect(parse("2026-12-23")).toBe(false);
});
