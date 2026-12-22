import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pastOrTodaySchema } from "./calendar-date";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-21T17:00:00Z") }));
afterEach(() => vi.useRealTimers());

it("accepts today in Hong Kong and refuses tomorrow", () => {
  // 01:00 on the 22nd in Hong Kong, still the 21st in UTC.
  expect(pastOrTodaySchema.safeParse("2026-12-22").success).toBe(true);
  expect(pastOrTodaySchema.safeParse("2026-12-23").success).toBe(false);
  expect(pastOrTodaySchema.safeParse("2026-02-30").success).toBe(false);
});
