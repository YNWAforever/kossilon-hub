export const PLAN_KEYS = ["starter", "professional", "business"] as const;
export type PlanKey = (typeof PLAN_KEYS)[number];

export const GIB = 1024 ** 3;

export type PlanLimits = {
  activeCompanies: number;
  staffSeats: number;
  storageBytes: number;
  monthlyScans: number;
  monthlyOutboundMessages: number;
};

export type PlanDefinition = {
  key: PlanKey;
  label: string;
  limits: PlanLimits;
};

/**
 * Draft commercial packaging for protected pilot planning. Limits are
 * advisory in the observe-only phase and must not block existing casework.
 * A contracted price is recorded per subscription rather than inferred here.
 */
export const PLAN_CATALOG: Readonly<Record<PlanKey, PlanDefinition>> = {
  starter: {
    key: "starter",
    label: "Starter",
    limits: {
      activeCompanies: 100,
      staffSeats: 5,
      storageBytes: 10 * GIB,
      monthlyScans: 500,
      monthlyOutboundMessages: 1_000,
    },
  },
  professional: {
    key: "professional",
    label: "Professional",
    limits: {
      activeCompanies: 500,
      staffSeats: 20,
      storageBytes: 50 * GIB,
      monthlyScans: 3_000,
      monthlyOutboundMessages: 5_000,
    },
  },
  business: {
    key: "business",
    label: "Business",
    limits: {
      activeCompanies: 1_500,
      staffSeats: 100,
      storageBytes: 250 * GIB,
      monthlyScans: 15_000,
      monthlyOutboundMessages: 25_000,
    },
  },
};

export const PLAN_KEY_LABELS: Readonly<Record<PlanKey, string>> = {
  starter: PLAN_CATALOG.starter.label,
  professional: PLAN_CATALOG.professional.label,
  business: PLAN_CATALOG.business.label,
};

export const DIMENSION_KEYS = [
  "activeCompanies",
  "staffSeats",
  "storageBytes",
  "monthlyScans",
  "monthlyOutboundMessages",
] as const satisfies readonly (keyof PlanLimits)[];

export type LimitDimension = (typeof DIMENSION_KEYS)[number];
