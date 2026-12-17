import { z } from "zod";
import { demoPlans } from "../../src/features/saas-demo/plans.ts";

export type PlanName = keyof typeof demoPlans;
export const trialDurationDays = 14;
export const subscriptionStatuses = ["trialing", "active", "suspended", "cancelled"] as const;
const status = z.enum(subscriptionStatuses);
const timestamp = z.iso.datetime();
export const planSchema = z.enum(Object.keys(demoPlans) as PlanName[]);
const plan = planSchema;
const historyEvent = z.strictObject({
  at: timestamp,
  event: z.enum([
    "trial_started",
    "activated",
    "plan_changed",
    "suspended",
    "resumed",
    "cancelled",
  ]),
  from: status,
  to: status,
  plan,
  previousPlan: plan.nullable(),
});
export type SubscriptionEvent = z.infer<typeof historyEvent>;
export const subscriptionSchema = z.strictObject({
  status,
  startedAt: timestamp,
  trialEndsAt: timestamp,
  suspendedFrom: z.enum(["trialing", "active"]).nullable(),
  revision: z.number().int().positive(),
  history: z.array(historyEvent).min(1),
});
export type Subscription = z.infer<typeof subscriptionSchema>;
export function newSubscription(plan: PlanName, now: Date): Subscription {
  const at = now.toISOString();
  return {
    status: "trialing",
    startedAt: at,
    trialEndsAt: new Date(now.getTime() + trialDurationDays * 86400000).toISOString(),
    suspendedFrom: null,
    revision: 1,
    history: [
      { at, event: "trial_started", from: "trialing", to: "trialing", plan, previousPlan: null },
    ],
  };
}
export type EffectiveStatus = (typeof subscriptionStatuses)[number] | "trial_expired";
export type DenialReason =
  | "suspended"
  | "cancelled"
  | "trial_expired"
  | "plan_limit"
  | "invalid_usage";
export function subscriptionStatus(sub: Subscription, now: Date): EffectiveStatus {
  return sub.status === "trialing" && now.getTime() >= Date.parse(sub.trialEndsAt)
    ? "trial_expired"
    : sub.status;
}
export function subscriptionEntitlement(sub: Subscription, limit: number, now: Date, used: number) {
  const state = subscriptionStatus(sub, now);
  const valid = Number.isSafeInteger(used) && used >= 0 && Number.isSafeInteger(limit) && limit > 0;
  let reason: DenialReason | null = null;
  if (state === "suspended" || state === "cancelled" || state === "trial_expired") reason = state;
  else if (!valid) reason = "invalid_usage";
  else if (used >= limit) reason = "plan_limit";
  return {
    status: state,
    used,
    limit,
    remaining: valid ? Math.max(0, limit - used) : 0,
    overage: valid ? Math.max(0, used - limit) : 0,
    canAdd: reason === null,
    reason,
  };
}
export type Entitlement = ReturnType<typeof subscriptionEntitlement>;
export function canAddCompany(sub: Subscription, limit: number, now: Date, used: number) {
  const result = subscriptionEntitlement(sub, limit, now, used);
  return result.canAdd;
}
export function changePlanRank(from: string, to: string): "upgrade" | "downgrade" | "same" | null {
  const names = Object.keys(demoPlans);
  const a = names.indexOf(from),
    b = names.indexOf(to);
  if (a < 0 || b < 0) return null;
  return a === b ? "same" : b > a ? "upgrade" : "downgrade";
}
