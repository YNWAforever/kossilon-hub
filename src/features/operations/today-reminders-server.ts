import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import type { TodayDecision } from "./today-reminders";

export const todayReminderRequest = z
  .object({
    caseIds: z
      .array(z.string().guid().toLowerCase())
      .min(1)
      .max(50)
      .refine((ids) => new Set(ids).size === ids.length),
    q: z.string().max(200).optional(),
  })
  .strict();

export const getTodayReminderDecisions = createServerFn({ method: "GET" })
  .validator(todayReminderRequest)
  .handler(async ({ data }): Promise<TodayDecision[]> => {
    const [{ getRequest }, { requireStaffActor }] = await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
    ]);
    const actor = await requireStaffActor(getRequest());
    const [
      { getTodayReminderDecisionsForActor },
      { createReminderPreviewRepository },
      { currentReminderChannels },
      { resolvePortalOrigin },
    ] = await Promise.all([
      import("./today-reminders"),
      import("./reminder-preview-repository"),
      import("@/features/notifications/reminder-recipient"),
      import("@/features/auth/portal-link"),
    ]);
    const repository = createReminderPreviewRepository();
    try {
      return await getTodayReminderDecisionsForActor(actor, data, {
        read: repository.loadAnnualPage,
        now: new Date(),
        channels: currentReminderChannels(),
        portalOriginAvailable: resolvePortalOrigin().origin !== null,
      });
    } finally {
      await repository.close();
    }
  });
