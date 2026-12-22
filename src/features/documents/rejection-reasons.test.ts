import { describe, expect, it } from "vitest";
import {
  composeRejectionReason,
  DOCUMENT_REJECTION_REASONS,
  rejectionReasonText,
} from "./rejection-reasons";

describe("the reason a client reads", () => {
  it.each(DOCUMENT_REJECTION_REASONS.map((reason) => [reason.code, reason.label] as const))(
    "drops the internal code %s",
    (code, label) => {
      expect(rejectionReasonText(composeRejectionReason(code))).toBe(label);
      expect(rejectionReasonText(composeRejectionReason(code, "第 2 頁"))).toBe(
        `${label} — 第 2 頁`,
      );
    },
  );
  it("leaves a reason that carries no known code alone", () => {
    expect(rejectionReasonText("備註: 請重交")).toBe("備註: 請重交");
  });
});
