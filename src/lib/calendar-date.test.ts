import { describe, expect, it } from "vitest";
import { calendarDateSchema, isCalendarDate } from "./calendar-date";

describe("isCalendarDate", () => {
  it.each(["2025-02-28", "2024-02-29", "2026-12-31", "2000-02-29"])("accepts %s", (value) =>
    expect(isCalendarDate(value)).toBe(true),
  );
  it.each([
    "2025-02-31",
    "2025-02-29",
    "1900-02-29",
    "2026-13-01",
    "2026-00-10",
    "2026-04-31",
    "2026-1-01",
    "",
    "2026-01-01T00:00:00Z",
  ])("rejects %j", (value) => expect(isCalendarDate(value)).toBe(false));
  it("reports a 繁中 validation error rather than passing an impossible date to Postgres", () => {
    const result = calendarDateSchema.safeParse("2025-02-31");
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toMatch(/日期/);
  });
});
