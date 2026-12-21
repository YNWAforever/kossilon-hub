import { describe, expect, it } from "vitest";
import {
  CLIENT_SEND_WINDOW_HKT,
  isExemptFromClientSendWindow,
  isWithinClientSendWindow,
  nextClientSendWindowOpensAt,
} from "./send-window";

// Hong Kong is UTC+8 with no daylight saving: 09:00 HKT is 01:00Z, 20:00 HKT is 12:00Z.
describe("client send window (09:00–20:00 Asia/Hong_Kong)", () => {
  it("declares the owner-approved window", () => {
    expect(CLIENT_SEND_WINDOW_HKT).toEqual({ opensAtHour: 9, closesAtHour: 20 });
  });

  it("is open from 09:00 up to but not including 20:00 HKT", () => {
    expect(isWithinClientSendWindow("2026-12-22T00:59:59.000Z")).toBe(false); // 08:59:59
    expect(isWithinClientSendWindow("2026-12-22T01:00:00.000Z")).toBe(true); // 09:00
    expect(isWithinClientSendWindow("2026-12-22T11:59:59.000Z")).toBe(true); // 19:59:59
    expect(isWithinClientSendWindow("2026-12-22T12:00:00.000Z")).toBe(false); // 20:00
    expect(isWithinClientSendWindow("2026-12-21T19:00:00.000Z")).toBe(false); // 03:00 on the 22nd
  });

  it("uses Hong Kong time, not the server's local clock or UTC", () => {
    // 16:30Z is 00:30 HKT the next day: UTC afternoon, Hong Kong night.
    expect(isWithinClientSendWindow("2026-12-22T16:30:00.000Z")).toBe(false);
    // 23:30Z is 07:30 HKT; 02:00Z is 10:00 HKT.
    expect(isWithinClientSendWindow("2026-12-22T23:30:00.000Z")).toBe(false);
    expect(isWithinClientSendWindow("2026-12-23T02:00:00.000Z")).toBe(true);
  });

  it("names the next 09:00 HKT a deferred message waits for", () => {
    // 21:00 HKT on the 22nd -> 09:00 HKT on the 23rd.
    expect(nextClientSendWindowOpensAt("2026-12-22T13:00:00.000Z")).toBe(
      "2026-12-23T01:00:00.000Z",
    );
    // 03:00 HKT on the 22nd -> 09:00 HKT the same Hong Kong day.
    expect(nextClientSendWindowOpensAt("2026-12-21T19:00:00.000Z")).toBe(
      "2026-12-22T01:00:00.000Z",
    );
    // Inside the window it is already open.
    expect(nextClientSendWindowOpensAt("2026-12-22T03:00:00.000Z")).toBe(
      "2026-12-22T03:00:00.000Z",
    );
  });

  it("exempts only staff-internal SLA alerts", () => {
    expect(isExemptFromClientSendWindow("work_item_sla_warning")).toBe(true);
    expect(isExemptFromClientSendWindow("work_item_sla_breach")).toBe(true);
    expect(isExemptFromClientSendWindow("annual_return_reminder_1_week")).toBe(false);
    expect(isExemptFromClientSendWindow("service_subscription_reminder_1_month")).toBe(false);
    expect(isExemptFromClientSendWindow("whatsapp_template")).toBe(false);
    expect(isExemptFromClientSendWindow("work_item_slab")).toBe(false);
  });
});
