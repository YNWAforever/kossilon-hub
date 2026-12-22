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

it.each(["-5", "0", "1,000", "abc"])("explains why %s is not an amount", (amount) => {
  const result = recordPaymentEvidenceSchema.safeParse({
    ...input,
    amount,
    receivedOn: "2026-12-22",
  });
  expect(result.error?.issues[0].message).toMatch(/請輸入大於 0 的金額/);
});
