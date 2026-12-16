import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { checkoutCommand, collectionCommand, subscriptionCommand } from "./commands";
import type { CommercialActionResult, CommercialStatus } from "./repository";

const context = createServerOnlyFn(async () => {
  const [{ getRequest, setResponseHeader }, { requireStaffActor }, { createCommercialRepository }] =
    await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
      import("./repository"),
    ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (!actor.active || actor.role !== "Admin" || !actor.userId) throw new Error("Forbidden");
  return { actor, repository: createCommercialRepository() };
});

function unavailable(): CommercialActionResult {
  return { ok: false, outcome: "unchanged" };
}

export const getCommercialStatus = createServerFn({ method: "GET" }).handler(
  async (): Promise<CommercialStatus | null> => {
    try {
      const { actor, repository } = await context();
      return await repository.status(actor);
    } catch {
      return null;
    }
  },
);

export const changeCommercialSubscription = createServerFn({ method: "POST" })
  .validator(subscriptionCommand)
  .handler(async ({ data }): Promise<CommercialActionResult> => {
    try {
      const { actor, repository } = await context();
      return await repository.applySubscription(actor, data);
    } catch {
      return unavailable();
    }
  });

export const changeCommercialCollection = createServerFn({ method: "POST" })
  .validator(collectionCommand)
  .handler(async ({ data }): Promise<CommercialActionResult> => {
    try {
      const { actor, repository } = await context();
      return await repository.applyCollection(actor, data);
    } catch {
      return unavailable();
    }
  });

export const recordCommercialUsageSnapshot = createServerFn({ method: "POST" }).handler(
  async (): Promise<CommercialActionResult> => {
    try {
      const { actor, repository } = await context();
      return await repository.recordUsageSnapshot(actor);
    } catch {
      return unavailable();
    }
  },
);

export const changeCommercialCheckout = createServerFn({ method: "POST" })
  .validator(checkoutCommand)
  .handler(async ({ data }): Promise<CommercialActionResult> => {
    try {
      const { actor, repository } = await context();
      return await repository.checkout(actor, data);
    } catch {
      return unavailable();
    }
  });
