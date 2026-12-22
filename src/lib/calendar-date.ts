import { z } from "zod";
import { hongKongBusinessDate } from "./hong-kong-time";

/**
 * A real YYYY-MM-DD calendar date. The forms only checked the shape, so
 * 2025-02-31 reached Postgres and came back as a 500 instead of a validation
 * error the person could fix.
 */
export function isCalendarDate(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export const CALENDAR_DATE_MESSAGE = "日期無效，請輸入真實存在的日期（YYYY-MM-DD）。";

export const calendarDateSchema = z.string().refine(isCalendarDate, CALENDAR_DATE_MESSAGE);

/** For something that has already taken effect, by the Hong Kong calendar. */
export const pastOrTodaySchema = calendarDateSchema.refine(
  (date) => date <= hongKongBusinessDate(),
  "日期不能遲於今日。",
);
