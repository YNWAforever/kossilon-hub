import { describe, expect, it } from "vitest";
import {
  createScenario,
  visibleCompanies,
  demoReport,
  changeHandover,
  previewImport,
  canFinishSetup,
} from "./scenario";
import { guidedDemoEnabled, guidedDemoPath } from "./access";
import { reportKinds } from "@/features/operations/reports/report";

const now = new Date("2026-12-31T16:01:00Z");
const mapping = { cr: "registration", name: "name", due: "deadline" } as const;

describe("fictional SaaS scenario", () => {
  it("only opens the guided experience in the fixture build", () => {
    expect(guidedDemoEnabled("guided", false)).toBe(false);
    expect(guidedDemoEnabled("other", true)).toBe(false);
    expect(guidedDemoEnabled("guided", true)).toBe(true);
    expect(guidedDemoPath("zh-HK")).toBe("/demo?experience=guided");
    expect(guidedDemoPath("en")).toBe("/demo?experience=guided&lang=en");
  });

  it("builds 100 paused companies from a Hong Kong date with distinct role scopes", () => {
    const demo = createScenario(now);
    expect(demo.today).toBe("2027-01-01");
    expect(new Set(demo.companies.map((row) => row.cr)).size).toBe(100);
    expect(demo.companies.every((row) => row.paused)).toBe(true);
    expect(visibleCompanies(demo, "admin")).toHaveLength(100);
    expect(visibleCompanies(demo, "manager")).toHaveLength(60);
    expect(visibleCompanies(demo, "staff").length).toBeGreaterThan(0);
    expect(visibleCompanies(demo, "staff").every((row) => row.owner === "staff")).toBe(true);
    expect(demo.companies[0].due).toBe("2026-12-29");
  });

  it("allows a manager to assign and the recipient to acknowledge, and resets cleanly", () => {
    const demo = createScenario(now);
    expect(() => changeHandover(demo, "staff", "assign")).toThrow();
    const pending = changeHandover(demo, "manager", "assign");
    expect(pending.handover).toMatchObject({ pending: true, revision: 1 });
    expect(() => changeHandover(pending, "manager", "acknowledge")).toThrow();
    const done = changeHandover(pending, "staff", "acknowledge");
    expect(done.handover).toMatchObject({ pending: false, revision: 2 });
    expect(demo.handover).toBeNull();
    expect(createScenario(now).handover).toBeNull();
  });

  it("offers all six manager reports within the selected role's scope", () => {
    const demo = createScenario(now);
    for (const kind of reportKinds) {
      const report = demoReport(demo, "manager", { kind, q: "" });
      expect(report.total).toBeGreaterThan(0);
      expect(report.kind).toBe(kind);
      expect(report.generated).toBe("2027-01-01 00:01");
      expect(JSON.stringify(report)).not.toContain("示例公司 100");
    }
    expect(() => demoReport(demo, "staff", { kind: "weekly", q: "" })).toThrow();
    expect(demoReport(demo, "admin", { kind: "payments", q: "" }).total).toBe(100);
    expect(demoReport(demo, "manager", { kind: "weekly", q: "E9999999" }).total).toBe(0);
  });

  it("shows mapping errors, existing and repeat registrations, and invalid data", () => {
    const demo = createScenario(now);
    const raw = previewImport(demo, "issues", mapping);
    expect(raw.rows.map((row) => row.status)).toEqual([
      "ready",
      "existing",
      "duplicate",
      "invalid",
      "invalid",
    ]);
    expect(raw.rows[3].problem).toBe("missingName");
    expect(raw.rows[4].problem).toBe("badDate");
    expect(
      previewImport(demo, "corrected", { ...mapping, name: "registration" }).mappingValid,
    ).toBe(false);
    expect(canFinishSetup(true, true, raw)).toBe(false);
    const fixed = previewImport(demo, "corrected", mapping);
    expect(fixed.rows.map((row) => row.status)).toEqual(["ready", "ready", "ready"]);
    expect(canFinishSetup(false, true, fixed)).toBe(false);
    expect(canFinishSetup(true, true, fixed)).toBe(true);
  });
});
