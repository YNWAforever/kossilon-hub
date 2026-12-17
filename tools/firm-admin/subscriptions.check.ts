import assert from "node:assert/strict";
import { test } from "node:test";
import { demoPlans } from "../../src/features/saas-demo/plans.ts";
import {
  canAddCompany,
  changePlanRank,
  subscriptionEntitlement,
  newSubscription,
  trialDurationDays,
} from "./subscriptions.ts";

const began = new Date("2026-12-01T02:00:00Z");
const base = newSubscription("starter", began);
test("new fictional subscription begins a fourteen-day trial and has no payment authority", () => {
  assert.equal(trialDurationDays, 14);
  assert.equal(base.status, "trialing");
  assert.equal(base.revision, 1);
  assert.equal(base.trialEndsAt, "2026-12-15T02:00:00.000Z");
  assert.deepEqual(
    base.history.map((h) => h.event),
    ["trial_started"],
  );
  assert.equal(
    subscriptionEntitlement(base, demoPlans.starter.limit, new Date("2026-12-15T01:59:59.999Z"), 0)
      .canAdd,
    true,
  );
  assert.equal(
    subscriptionEntitlement(base, demoPlans.starter.limit, new Date("2026-12-15T02:00:00.000Z"), 0)
      .reason,
    "trial_expired",
  );
});
test("usage respects capacity and status independently of stored company count", () => {
  const active = { ...base, status: "active" as const };
  for (const [used, reason] of [
    [0, null],
    [99, null],
    [100, "plan_limit"],
    [101, "plan_limit"],
  ] as const) {
    const v = subscriptionEntitlement(active, 100, began, used);
    assert.equal(v.canAdd, reason === null);
    assert.equal(v.reason, reason);
    assert.equal(v.used, used);
    assert.equal(v.remaining, Math.max(0, 100 - used));
    assert.equal(v.overage, Math.max(0, used - 100));
  }
  for (const status of ["suspended", "cancelled"] as const) {
    const v = subscriptionEntitlement({ ...base, status }, 100, began, 0);
    assert.equal(v.canAdd, false);
    assert.equal(v.reason, status);
  }
  assert.equal(subscriptionEntitlement(active, 100, began, -1).canAdd, false);
  assert.equal(subscriptionEntitlement(active, 500, began, 100).canAdd, true);
  assert.equal(canAddCompany(active, 100, began, 99), true);
  assert.equal(canAddCompany(active, 100, began, 100), false);
});
test("plans have explicit direction and limits from the shared catalogue", () => {
  assert.equal(changePlanRank("starter", "professional"), "upgrade");
  assert.equal(changePlanRank("business", "starter"), "downgrade");
  assert.equal(changePlanRank("starter", "starter"), "same");
  assert.equal(changePlanRank("starter", "invalid"), null);
  for (const { limit } of Object.values(demoPlans)) {
    const value = subscriptionEntitlement({ ...base, status: "active" }, limit, began, limit - 1);
    assert.equal(value.canAdd, true);
    assert.equal(value.remaining, 1);
    assert.deepEqual(Object.keys(value).sort(), [
      "canAdd",
      "limit",
      "overage",
      "reason",
      "remaining",
      "status",
      "used",
    ]);
    assert.equal(value.status, "active");
  }
});
