import { describe, expect, it } from "vitest";
import { isCaseCommandRefusal } from "./command-refusal";

describe("case command refusals", () => {
  it.each([
    "Forbidden: active staff identity required.",
    "Cannot move from Upcoming to Filed.",
    "Cannot prepare/approve annual return case: 尚欠文件。",
    "Cannot complete annual return case: Filing reference is required.",
    "Completed annual return cases are locked.",
    "Verified checklist items require a document.",
    "Payment received requires a payment proof document.",
    "Filing receipt has already been accepted.",
    "Annual return case not found.",
  ])("%s means nothing was written", (message) => {
    expect(isCaseCommandRefusal(new Error(message))).toBe(true);
  });

  it.each(["lost response", "Failed to fetch", "connection terminated unexpectedly", ""])(
    "treats %j as an unknown result",
    (message) => {
      expect(isCaseCommandRefusal(new Error(message))).toBe(false);
    },
  );
  it("counts a refusal about who may do it", () => {
    expect(
      isCaseCommandRefusal(
        new Error(
          "Only admins, team managers, or assigned reviewers can complete annual return cases.",
        ),
      ),
    ).toBe(true);
  });
  it("counts refused input", () => {
    const issues = [{ code: "custom", path: ["receivedOn"], message: "日期不能遲於今日。" }];
    expect(isCaseCommandRefusal(new Error(JSON.stringify(issues)))).toBe(true);
  });
  it("treats a non-error as unknown", () => {
    expect(isCaseCommandRefusal(undefined)).toBe(false);
  });
});
