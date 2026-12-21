import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createClientSchema } from "./server-fns";

const client = {
  nameEn: "Example Limited",
  nameZh: null,
  incorporationDate: "2024-02-29",
  annualReturnBasisDate: "2025-02-28",
};

function dateIssues(change: Partial<typeof client>) {
  const result = createClientSchema.safeParse({ ...client, ...change });
  if (result.success) return [];
  return result.error.issues.map((issue) => issue.path[0]).filter((field) => field in change);
}

describe("client register dates", () => {
  it("accepts real dates and refuses impossible ones at their field", () => {
    expect(dateIssues({ incorporationDate: "2024-02-29" })).toEqual([]);
    expect(dateIssues({ incorporationDate: "2025-02-31" })).toEqual(["incorporationDate"]);
    expect(dateIssues({ annualReturnBasisDate: "2025-02-29" })).toEqual(["annualReturnBasisDate"]);
  });

  // The officer, shareholding, controller, inspection and subscription
  // schemas are private; a shape-only regex in any of them lets 2025-02-31 reach
  // Postgres and come back as a 500.
  it.each([
    "src/features/clients/server-fns.ts",
    "src/features/service-subscriptions/server-fns.ts",
  ])("%s never checks only the shape of a date", (path) => {
    expect(readFileSync(path, "utf8")).not.toContain("\\d{4}-\\d{2}-\\d{2}");
  });
});
