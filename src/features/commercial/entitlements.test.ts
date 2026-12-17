import { describe, expect, it } from "vitest";
import {
  assessEntitlements,
  effectiveLimits,
  type CommercialSubscription,
  type UsageCounts,
} from "./entitlements";
import { GIB, PLAN_CATALOG } from "./plans";

const baseSubscription: CommercialSubscription = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  planKey: "starter",
  status: "active",
  currency: "HKD",
  monthlyPriceCents: 180_000,
  trialEndsAt: null,
  graceEndsAt: null,
  overrides: {
    activeCompanies: null,
    staffSeats: null,
    storageBytes: null,
    monthlyScans: null,
    monthlyOutboundMessages: null,
  },
  revision: 1,
  updatedAt: "2026-12-16T00:00:00.000Z",
};
const lowUsage: UsageCounts = {
  activeCompanies: 10,
  activeStaff: 2,
  storageBytes: GIB,
  documentsScanned: 20,
  outboundMessages: 30,
};

describe("commercial entitlements", () => {
  it("reports an unconfigured firm as observe-only and never blocking writes", () => {
    const result = assessEntitlements({
      subscription: null,
      usage: lowUsage,
      now: new Date("2026-12-16T00:00:00Z"),
    });
    expect(result).toMatchObject({
      configured: false,
      enforcement: "observe-only",
      blocksWrites: false,
      attention: ["subscription-unconfigured"],
    });
    expect(result.limits).toEqual([]);
  });

  it("uses plan limits and produces warning, at-limit and exceeded assessments", () => {
    const limits = PLAN_CATALOG.starter.limits;
    const result = assessEntitlements({
      subscription: baseSubscription,
      usage: {
        ...lowUsage,
        activeCompanies: limits.activeCompanies,
        activeStaff: Math.ceil(limits.staffSeats * 0.8),
        storageBytes: limits.storageBytes + 1,
        documentsScanned: 0,
        outboundMessages: 0,
      },
      now: new Date("2026-12-16T00:00:00Z"),
    });
    expect(result).toMatchObject({
      configured: true,
      enforcement: "observe-only",
      blocksWrites: false,
      attention: [],
    });
    expect(Object.fromEntries(result.limits.map((item) => [item.dimension, item.status]))).toEqual({
      activeCompanies: "at-limit",
      staffSeats: "warning",
      storageBytes: "exceeded",
      monthlyScans: "ok",
      monthlyOutboundMessages: "ok",
    });
    expect(result.limits.every((item) => item.source === "plan")).toBe(true);
  });

  it("applies explicit overrides without mutating the plan catalog", () => {
    const subscription: CommercialSubscription = {
      ...baseSubscription,
      overrides: { ...baseSubscription.overrides, activeCompanies: 25, staffSeats: 8 },
    };
    const effective = effectiveLimits(subscription);
    expect(effective.limits.activeCompanies).toBe(25);
    expect(effective.limits.staffSeats).toBe(8);
    expect(effective.sources.activeCompanies).toBe("override");
    expect(effective.sources.storageBytes).toBe("plan");
    expect(PLAN_CATALOG.starter.limits.activeCompanies).toBe(100);
  });

  it("flags ended terms, restricted statuses and an unrecorded price", () => {
    const now = new Date("2026-12-16T00:00:00Z");
    for (const [status, attention] of [
      ["trial", "trial-ended"],
      ["grace", "grace-ended"],
    ] as const) {
      const result = assessEntitlements({
        subscription: {
          ...baseSubscription,
          status,
          trialEndsAt: status === "trial" ? "2026-12-15T00:00:00.000Z" : null,
          graceEndsAt: status === "grace" ? "2026-12-15T00:00:00.000Z" : null,
          monthlyPriceCents: null,
        },
        usage: lowUsage,
        now,
      });
      expect(result.attention).toEqual(expect.arrayContaining([attention, "price-unrecorded"]));
    }
    expect(
      assessEntitlements({
        subscription: { ...baseSubscription, status: "read_only" },
        usage: lowUsage,
        now,
      }).attention,
    ).toEqual(["read-only"]);
    expect(
      assessEntitlements({
        subscription: { ...baseSubscription, status: "cancelled" },
        usage: lowUsage,
        now,
      }).attention,
    ).toEqual(["cancelled"]);
  });
});
