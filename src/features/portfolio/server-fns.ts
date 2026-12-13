import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { contactSource, readContactRows } from "./contact-import";

const token = z.string().regex(/^[a-f0-9]{64}$/);
const company = z.object({ companyId: z.string().guid() }).strict();
const previewImport = z.object({ source: contactSource }).strict();
const confirmed = { token, confirmed: z.literal(true) };

const context = createServerOnlyFn(async () => {
  const [
    { getRequest },
    { requireStaffActor },
    { currentDataMode },
    { currentProviderMode },
    { createPortfolioRepository },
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
  return { actor, repo: createPortfolioRepository() };
});
const reminderSettings = createServerOnlyFn(async () => {
  const [{ hongKongBusinessDate }, { currentReminderChannels }, { resolvePortalOrigin }] =
    await Promise.all([
      import("@/lib/hong-kong-time"),
      import("@/features/notifications/reminder-recipient"),
      import("@/features/auth/portal-link"),
    ]);
  return {
    businessDate: hongKongBusinessDate(),
    channels: currentReminderChannels(),
    portalOrigin: resolvePortalOrigin().origin,
  };
});

// Contact sheets and approval details never travel in a URL. Do not forward
// parser errors, database diagnostics or sheet contents to the browser.
async function safely<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch {
    throw new Error("操作未能確認，請重新載入並核對資料。");
  }
}
export const previewPortfolioContacts = createServerFn({ method: "POST" })
  .validator(previewImport)
  .handler(({ data }) =>
    safely(async () => {
      const { actor, repo } = await context();
      return repo.previewContacts(actor, await readContactRows(data.source));
    }),
  );
export const applyPortfolioContacts = createServerFn({ method: "POST" })
  .validator(
    previewImport.extend({
      ...confirmed,
      selected: z.array(z.number().int().positive()).min(1).max(100),
    }),
  )
  .handler(({ data }) =>
    safely(async () => {
      const { actor, repo } = await context();
      return repo.applyContacts(
        actor,
        await readContactRows(data.source),
        data.selected,
        data.token,
      );
    }),
  );
export const previewCompanyReminders = createServerFn({ method: "POST" })
  .validator(company)
  .handler(({ data }) =>
    safely(async () => {
      const { actor, repo } = await context();
      return repo.previewActivation(actor, data.companyId, await reminderSettings());
    }),
  );
export const activateCompanyReminders = createServerFn({ method: "POST" })
  .validator(company.extend(confirmed))
  .handler(({ data }) =>
    safely(async () => {
      const { actor, repo } = await context();
      return repo.activate(actor, data.companyId, data.token, await reminderSettings());
    }),
  );
export const pauseCompanyReminders = createServerFn({ method: "POST" })
  .validator(company)
  .handler(({ data }) =>
    safely(async () => {
      const { actor, repo } = await context();
      return repo.pause(actor, data.companyId);
    }),
  );
