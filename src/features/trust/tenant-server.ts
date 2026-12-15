import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { tenantCommand, type TenantPreview, type TenantResult } from "./tenant";

const context = createServerOnlyFn(async () => {
  const [{ getRequest, setResponseHeader }, { requireStaffActor }, { recoveryRuntime }] =
    await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
      import("./workspace"),
    ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  const runtime = recoveryRuntime();
  if (!actor.active || !actor.userId || actor.role !== "Admin" || !runtime)
    throw Error("Unavailable");
  const [{ getSqlClient }, repository] = await Promise.all([
    import("@/server/db/client"),
    import("./tenant-repository"),
  ]);
  return { actor, workspace: runtime.workspace, sql: getSqlClient(), repository };
});

export const reviewTenant = createServerFn({ method: "POST" }).handler(
  async (): Promise<TenantPreview | null> => {
    try {
      const { actor, workspace, sql, repository } = await context();
      return await sql.begin("isolation level repeatable read read only", async (tx) => {
        await tx`set local statement_timeout='15s'`;
        return repository.tenantPreview(tx, workspace, actor);
      });
    } catch {
      return null;
    }
  },
);

export const applyTenantCommand = createServerFn({ method: "POST" })
  .validator(tenantCommand)
  .handler(async ({ data }): Promise<TenantResult | null> => {
    try {
      const { actor, workspace, sql, repository } = await context();
      return await sql.begin("isolation level repeatable read", async (tx) => {
        await tx`set local statement_timeout='15s'`;
        return repository.tenantAction(tx, workspace, actor, data);
      });
    } catch {
      return null;
    }
  });
