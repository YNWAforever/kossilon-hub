import { describe, it, expect } from "vitest";
import { PRODUCT_NAME } from "@/lib/brand";
import { reportInput, reportWindow, reportScope, makeReport, REPORT_LIMIT } from "./report";
import { readXlsxWorkbook } from "@/features/nar-import/xlsx/workbook";
import { workbook } from "./excel";

const admin = {
  userId: "20000000-0000-0000-0000-000000000001",
  authUserId: "admin",
  active: true,
  teamId: null,
  role: "Admin" as const,
};
const date = new Date("2026-12-31T16:00:00Z");
describe("management reporting", () => {
  it("permits only active managers with a team and admins and rejects forged scope", () => {
    expect(reportScope(admin)).toBe("全公司");
    expect(reportScope({ ...admin, role: "Manager", teamId: "alpha" })).toBe("我的團隊");
    for (const a of [
      { ...admin, active: false },
      { ...admin, userId: null },
      { ...admin, role: "Staff" as const },
      { ...admin, role: "Client" as const },
      { ...admin, role: "Manager" as const },
    ])
      expect(() => reportScope(a)).toThrow();
    for (const patch of [
      { teamId: "bad" },
      { page: 2 },
      { kind: "email" },
      { q: "a".repeat(201) },
      { month: "2026-12" },
      { q: "bad\0" },
    ])
      expect(reportInput.safeParse({ kind: "weekly", ...patch }).success).toBe(false);
    expect(reportInput.safeParse({ kind: "monthly", month: "2026-13" }).success).toBe(false);
  });
  it("sets inclusive deadlines in Hong Kong, including leap years and month changes", () => {
    expect(reportWindow({ kind: "weekly", q: "" }, date)).toMatchObject({
      today: "2027-01-01",
      end: "2027-01-08",
    });
    expect(reportWindow({ kind: "renewals", q: "" }, date)).toMatchObject({ end: "2027-03-31" });
    expect(reportWindow({ kind: "monthly", month: "2024-02", q: "" }, date)).toMatchObject({
      start: "2024-02-01",
      end: "2024-02-29",
    });
    expect(() => reportWindow({ kind: "monthly", month: "2027-02", q: "" }, date)).toThrow();
  });
  it("refuses silent truncation and retains fractional credited balances", () => {
    const input = { kind: "payments" as const, q: "" };
    const payment = ["Company", 2027, "2027-02-10", 125.5, 23.2, 102.3];
    expect(() =>
      makeReport(
        input,
        date,
        "全公司",
        Array.from({ length: REPORT_LIMIT + 1 }, () => payment),
      ),
    ).toThrow();
    expect(
      makeReport(input, date, "全公司", [payment, payment]).metrics.map((m) => m.value),
    ).toEqual([251, 46.4, 204.6]);
  });
  it("delivers literal text in a real workbook with numeric money and the last row", async () => {
    const label = '=1+2 <公司> & "A"';
    const r = makeReport({ kind: "payments", q: "" }, date, "全公司", [
      [label, 2027, "2027-02-10", 1800, 250.35, 1549.65],
      ["@last", 2026, "2027-01-02", 30, 30, 0],
    ]);
    const parsed = await readXlsxWorkbook(await workbook(r));
    const rows = Array.from(parsed.sheets[0].rows.values());
    expect(rows[0].get("A")?.text).toContain(PRODUCT_NAME);
    const row = rows.find((c) => c.get("A")?.text === label);
    expect(row?.get("A")?.fromFormula).toBe(false);
    expect(row?.get("E")?.numeric).toBe(250.35);
    expect(rows.at(-1)?.get("A")?.text).toBe("@last");
    expect(rows.at(-1)?.get("F")?.numeric).toBe(0);
  });
});
