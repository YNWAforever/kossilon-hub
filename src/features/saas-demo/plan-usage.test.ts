import { describe, expect, it } from "vitest";
import { createScenario } from "./scenario";
import { demoPlanUsage, summarizeUsage, type UsageCompany } from "./plan-usage";

describe("fictional software plans", () => {
  const demo = createScenario(new Date("2026-12-14T02:00:00Z"));

  it("counts a company once and excludes archived companies and import previews", () => {
    const rows: UsageCompany[] = [
      { companyId: "sample-1", state: "active" },
      { companyId: "sample-1", state: "active" },
      { companyId: "sample-2", state: "archived" },
      { companyId: "sample-3", state: "import-preview" },
      { companyId: "sample-1", state: "import-preview" },
    ];
    expect(summarizeUsage(rows, 100)).toEqual({
      used: 1,
      limit: 100,
      remaining: 99,
      overage: 0,
      status: "under",
    });
  });

  it("reconciles each scenario to the fictional portfolio without modifying it", () => {
    expect(demoPlanUsage(demo, "admin", "under", "starter")).toMatchObject({
      used: 82,
      remaining: 18,
      status: "under",
    });
    expect(demoPlanUsage(demo, "admin", "at", "starter")).toMatchObject({
      used: demo.companies.length,
      remaining: 0,
      overage: 0,
      status: "at",
    });
    expect(demoPlanUsage(demo, "admin", "over", "starter")).toMatchObject({
      used: 108,
      remaining: 0,
      overage: 8,
      status: "over",
    });
    expect(demo.companies).toHaveLength(100);
    expect(demo.companies.every((company) => company.paused)).toBe(true);
  });

  it("compares the same company count against each suggested plan", () => {
    expect(demoPlanUsage(demo, "admin", "over", "professional")).toMatchObject({
      used: 108,
      limit: 500,
      remaining: 392,
      status: "under",
    });
    expect(demoPlanUsage(demo, "admin", "over", "business")).toMatchObject({
      used: 108,
      limit: 1500,
      remaining: 1392,
    });
  });

  it("does not provide a firm-wide usage summary for staff or managers", () => {
    expect(demoPlanUsage(demo, "staff", "at", "starter")).toBeNull();
    expect(demoPlanUsage(demo, "manager", "at", "starter")).toBeNull();
  });
});
