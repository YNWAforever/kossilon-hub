import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { pilotScorecardWriteSchema, type PilotScorecardWrite } from "./scorecard";
import type { PilotScorecardView } from "./scorecard-repository";

const context = createServerOnlyFn(async () => {
  const [
    { getRequest, setResponseHeader },
    { requireStaffActor },
    { currentDataMode },
    { currentProviderMode },
    { createPilotScorecardRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("@/features/runtime/data-mode"),
    import("@/server/provider-mode"),
    import("./scorecard-repository"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (
    !actor.active ||
    !actor.userId ||
    actor.role !== "Admin" ||
    currentDataMode() !== "production" ||
    currentProviderMode() !== "live"
  )
    throw new Error("Forbidden");
  return { actor, repo: createPilotScorecardRepository() };
});

export const getPilotScorecard = createServerFn({ method: "GET" }).handler(
  async (): Promise<PilotScorecardView | null> => {
    try {
      const [{ hongKongBusinessDate }, { actor, repo }] = await Promise.all([
        import("@/lib/hong-kong-time"),
        context(),
      ]);
      return await repo.read(actor, hongKongBusinessDate());
    } catch {
      return null;
    }
  },
);

export const savePilotScorecard = createServerFn({ method: "POST" })
  .validator(pilotScorecardWriteSchema)
  .handler(
    async ({ data }: { data: PilotScorecardWrite }): Promise<{ revision: number } | null> => {
      try {
        const { actor, repo } = await context();
        return await repo.save(actor, data);
      } catch {
        return null;
      }
    },
  );
