export const demoPlans = {
  starter: { label: "Starter", limit: 100 },
  professional: { label: "Professional", limit: 500 },
  business: { label: "Business", limit: 1500 },
} as const;

export type DemoPlan = keyof typeof demoPlans;
