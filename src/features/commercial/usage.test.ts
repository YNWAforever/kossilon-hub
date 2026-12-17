import { describe, expect, it } from "vitest";
import {
  COST_MODEL,
  estimateInfrastructureCost,
  estimateMargin,
  hongKongDate,
  hongKongMonthWindow,
} from "./usage";

describe("usage windows and HKD cost estimates", () => {
  it("uses Hong Kong calendar months across the UTC boundary", () => {
    const now = new Date("2026-12-31T16:30:00.000Z");
    expect(hongKongDate(now)).toBe("2027-01-01");
    const window = hongKongMonthWindow(now);
    expect(window.periodStart).toBe("2027-01-01");
    expect(window.periodEnd).toBe("2027-02-01");
    expect(window.start.toISOString()).toBe("2026-12-31T16:00:00.000Z");
    expect(window.end.toISOString()).toBe("2027-01-31T16:00:00.000Z");
  });

  it("rounds partial storage GiB up, uses integer cents and labels the planning model", () => {
    const estimate = estimateInfrastructureCost({
      activeCompanies: 100,
      activeStaff: 20,
      storageBytes: 1024 ** 3 + 1,
      documentsScanned: 12,
      outboundMessages: 340,
    });
    expect(estimate).toEqual({
      modelVersion: COST_MODEL.version,
      currency: "HKD",
      billableStorageGiB: 2,
      fixedCents: 2_500,
      storageCents: 40,
      scanCents: 180,
      outboundCents: 680,
      totalCents: 3_400,
    });
  });

  it("leaves margin unknown until the contracted monthly price is recorded", () => {
    expect(estimateMargin(null, 3400)).toEqual({
      revenueCents: null,
      grossMarginCents: null,
      marginBps: null,
    });
    expect(estimateMargin(180_000, 3400)).toEqual({
      revenueCents: 180_000,
      grossMarginCents: 176_600,
      marginBps: 9811,
    });
    expect(estimateMargin(0, 3400)).toEqual({
      revenueCents: 0,
      grossMarginCents: -3400,
      marginBps: null,
    });
  });
});
