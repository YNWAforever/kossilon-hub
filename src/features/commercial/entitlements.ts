import {
  DIMENSION_KEYS,
  PLAN_CATALOG,
  type LimitDimension,
  type PlanKey,
  type PlanLimits,
} from "./plans";
import type { CommercialCurrency } from "./usage";

export const SUBSCRIPTION_STATUSES = [
  "trial",
  "active",
  "grace",
  "read_only",
  "cancelled",
] as const;
export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUSES)[number];

export type SubscriptionOverrides = Record<LimitDimension, number | null>;

export type CommercialSubscription = {
  id: string;
  workspaceId: string;
  planKey: PlanKey;
  status: SubscriptionStatus;
  currency: CommercialCurrency;
  monthlyPriceCents: number | null;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  overrides: SubscriptionOverrides;
  revision: number;
  updatedAt: string;
};

export type UsageCounts = {
  activeCompanies: number;
  activeStaff: number;
  storageBytes: number;
  documentsScanned: number;
  outboundMessages: number;
};

export type LimitAssessmentStatus = "ok" | "warning" | "at-limit" | "exceeded";

export type LimitAssessment = {
  dimension: LimitDimension;
  used: number;
  limit: number;
  source: "plan" | "override";
  status: LimitAssessmentStatus;
  remaining: number;
  utilizationPercent: number | null;
};

export type EntitlementAttention =
  | "subscription-unconfigured"
  | "trial-ended"
  | "grace-ended"
  | "read-only"
  | "cancelled"
  | "price-unrecorded";

export type EntitlementAssessment = {
  configured: boolean;
  enforcement: "observe-only";
  blocksWrites: false;
  status: SubscriptionStatus | null;
  attention: EntitlementAttention[];
  limits: LimitAssessment[];
};

export const LIMIT_LABELS: Record<LimitDimension, string> = {
  activeCompanies: "活躍公司",
  staffSeats: "有效員工座位",
  storageBytes: "文件儲存",
  monthlyScans: "本月掃描",
  monthlyOutboundMessages: "本月外送訊息",
};

export function effectiveLimits(subscription: CommercialSubscription): {
  limits: PlanLimits;
  sources: Record<LimitDimension, "plan" | "override">;
} {
  const base = PLAN_CATALOG[subscription.planKey].limits;
  const limits = { ...base };
  const sources = {} as Record<LimitDimension, "plan" | "override">;
  for (const dimension of DIMENSION_KEYS) {
    const override = subscription.overrides[dimension];
    if (override !== null) {
      limits[dimension] = override;
      sources[dimension] = "override";
    } else {
      sources[dimension] = "plan";
    }
  }
  return { limits, sources };
}

function usageFor(usage: UsageCounts, dimension: LimitDimension): number {
  switch (dimension) {
    case "activeCompanies":
      return usage.activeCompanies;
    case "staffSeats":
      return usage.activeStaff;
    case "storageBytes":
      return usage.storageBytes;
    case "monthlyScans":
      return usage.documentsScanned;
    case "monthlyOutboundMessages":
      return usage.outboundMessages;
  }
}

export function assessEntitlements(input: {
  subscription: CommercialSubscription | null;
  usage: UsageCounts;
  now: Date;
}): EntitlementAssessment {
  if (!input.subscription) {
    return {
      configured: false,
      enforcement: "observe-only",
      blocksWrites: false,
      status: null,
      attention: ["subscription-unconfigured"],
      limits: [],
    };
  }
  const { subscription, usage, now } = input;
  const { limits, sources } = effectiveLimits(subscription);
  const attention: EntitlementAttention[] = [];
  if (subscription.trialEndsAt && Date.parse(subscription.trialEndsAt) <= now.getTime())
    attention.push("trial-ended");
  if (subscription.graceEndsAt && Date.parse(subscription.graceEndsAt) <= now.getTime())
    attention.push("grace-ended");
  if (subscription.status === "read_only") attention.push("read-only");
  if (subscription.status === "cancelled") attention.push("cancelled");
  if (subscription.monthlyPriceCents === null) attention.push("price-unrecorded");
  const assessments = DIMENSION_KEYS.map((dimension): LimitAssessment => {
    const used = usageFor(usage, dimension);
    const limit = limits[dimension];
    const status: LimitAssessmentStatus =
      used >= limit
        ? used === limit
          ? "at-limit"
          : "exceeded"
        : used * 5 >= limit * 4
          ? "warning"
          : "ok";
    return {
      dimension,
      used,
      limit,
      source: sources[dimension],
      status,
      remaining: Math.max(0, limit - used),
      utilizationPercent: limit > 0 ? Math.round((used * 1000) / limit) / 10 : null,
    };
  });
  return {
    configured: true,
    enforcement: "observe-only",
    blocksWrites: false,
    status: subscription.status,
    attention,
    limits: assessments,
  };
}
