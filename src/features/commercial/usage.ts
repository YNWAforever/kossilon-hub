import type { UsageCounts } from "./entitlements";

export const HKD = "HKD" as const;
export type CommercialCurrency = typeof HKD;

export const GIB = 1024 ** 3;

/**
 * Planning estimate only. Provider invoices remain the source of truth, and
 * the version travels with every recorded snapshot so historical estimates do
 * not change silently when rates are revised.
 */
export const COST_MODEL = {
  version: "planning-2026-12-hkd-v1",
  currency: HKD,
  fixedMonthlyCents: 2_500,
  storagePerGibMonthCents: 20,
  scanCents: 15,
  outboundMessageCents: 2,
} as const;

const HKT_OFFSET_MS = 8 * 60 * 60 * 1000;

function hktDate(date: Date): string {
  return new Date(date.getTime() + HKT_OFFSET_MS).toISOString().slice(0, 10);
}

export function hongKongDate(now: Date): string {
  return hktDate(now);
}

export function hongKongMonthWindow(now: Date) {
  const local = new Date(now.getTime() + HKT_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth();
  const start = new Date(Date.UTC(year, month, 1) - HKT_OFFSET_MS);
  const end = new Date(Date.UTC(year, month + 1, 1) - HKT_OFFSET_MS);
  return {
    start,
    end,
    periodStart: hktDate(start),
    periodEnd: hktDate(end),
  };
}

export type CostEstimate = {
  modelVersion: typeof COST_MODEL.version;
  currency: CommercialCurrency;
  billableStorageGiB: number;
  fixedCents: number;
  storageCents: number;
  scanCents: number;
  outboundCents: number;
  totalCents: number;
};

export function estimateInfrastructureCost(usage: UsageCounts): CostEstimate {
  const billableStorageGiB = Math.ceil(usage.storageBytes / GIB);
  const storageCents = billableStorageGiB * COST_MODEL.storagePerGibMonthCents;
  const scanCents = usage.documentsScanned * COST_MODEL.scanCents;
  const outboundCents = usage.outboundMessages * COST_MODEL.outboundMessageCents;
  return {
    modelVersion: COST_MODEL.version,
    currency: COST_MODEL.currency,
    billableStorageGiB,
    fixedCents: COST_MODEL.fixedMonthlyCents,
    storageCents,
    scanCents,
    outboundCents,
    totalCents: COST_MODEL.fixedMonthlyCents + storageCents + scanCents + outboundCents,
  };
}

export function estimateMargin(
  monthlyPriceCents: number | null,
  costCents: number,
): { revenueCents: number | null; grossMarginCents: number | null; marginBps: number | null } {
  if (monthlyPriceCents === null) {
    return { revenueCents: null, grossMarginCents: null, marginBps: null };
  }
  const grossMarginCents = monthlyPriceCents - costCents;
  return {
    revenueCents: monthlyPriceCents,
    grossMarginCents,
    marginBps:
      monthlyPriceCents > 0 ? Math.floor((grossMarginCents * 10_000) / monthlyPriceCents) : null,
  };
}
