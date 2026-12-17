import type { TransactionSql } from "postgres";
import type { SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  lockStaffLifecycleExclusive,
  lockStaffLifecycleShared,
} from "@/features/auth/staff-lifecycle";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import { boundWorkspace, recoveryRuntime } from "@/features/trust/workspace";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";

export type PilotSql = SqlClient | TransactionSql;
export type PilotScope = { tx: TransactionSql; workspaceId: string; scope: string };
export type PilotAdmin = PilotScope & { adminId: string; revision: number };

// Take the staff lifecycle lock first, then the workspace row. A change to a
// staff assignment, invitation, approval or revocation cannot race this action.
export function inPilotWorkspace<T>(
  sql: PilotSql,
  write: boolean,
  run: (scope: PilotScope) => Promise<T>,
): Promise<T> {
  async function execute(tx: TransactionSql) {
    const workspace = recoveryRuntime()?.workspace;
    if (
      !workspace ||
      workspace.environment !== "preview" ||
      currentOperatingProfile().id !== "email-first-pilot"
    )
      throw new Error("Pilot preview required");
    if (write) {
      await lockStaffLifecycleExclusive(tx);
      await assertApplicationWriteSchema(tx);
    } else await lockStaffLifecycleShared(tx);
    const binding = await boundWorkspace(tx, workspace, write);
    if (!binding) throw new Error("Unverified workspace");
    const [installed] =
      await tx`select id from schema_migrations where id='0093_pilot_activation_controls.sql'`;
    if (!installed) throw new Error("Pilot controls unavailable");
    return run({ tx, workspaceId: workspace.id, scope: binding.scope });
  }
  return ("begin" in sql ? sql.begin(execute) : sql.savepoint(execute)) as Promise<T>;
}
export function asPilotAdmin<T>(
  sql: PilotSql,
  actor: AuthenticatedActor,
  write: boolean,
  run: (scope: PilotAdmin) => Promise<T>,
) {
  return inPilotWorkspace(sql, write, async (ctx) => {
    if (!actor.active || actor.role !== "Admin" || !actor.userId) throw new Error("Forbidden");
    const admin = await requireCurrentNarAdmin(ctx.tx, actor, true);
    const [row] = await ctx.tx<
      { access_revision: number }[]
    >`select access_revision from staff_profiles where user_id=${admin.userId} and (team_id is null or exists(select from teams t where t.id=staff_profiles.team_id and t.active))`;
    if (!row) throw new Error("Inactive staff team");
    return run({ ...ctx, adminId: admin.userId, revision: row.access_revision });
  });
}
