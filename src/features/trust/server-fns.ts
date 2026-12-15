import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";

const pauseAllInput = z.strictObject({ confirm: z.literal("pause-all") });

const operateContext = createServerOnlyFn(async () => {
  const [
    { getRequest },
    { requireStaffActor },
    { currentDataMode },
    { currentProviderMode },
    { createTrustRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("@/features/runtime/data-mode"),
    import("@/server/provider-mode"),
    import("./repository"),
  ]);
  const actor = await requireStaffActor(getRequest());
  if (
    !actor.active ||
    !actor.userId ||
    actor.role !== "Admin" ||
    currentDataMode() !== "production" ||
    currentProviderMode() !== "live"
  )
    throw new Error("Forbidden");
  return { actor, repo: createTrustRepository() };
});

export const pauseAllCompanyReminders = createServerFn({ method: "POST" })
  .validator(pauseAllInput)
  .handler(async () => {
    try {
      const { actor, repo } = await operateContext();
      try {
        return await repo.pauseAllCompanyReminders(actor);
      } finally {
        await repo.close();
      }
    } catch {
      // Never return SQL errors, contact details or provider internals.
      throw new Error("暫停操作未能確認。請重新載入，核對公司提醒狀態及人工跟進。");
    }
  });
