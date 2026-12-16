import { getSqlClient } from "@/server/db/client";
import type { AuthenticatedActor, VerifiedAuthUser } from "@/features/auth/types";
import { asPilotAdmin, inPilotWorkspace, type PilotSql } from "@/features/pilot/control-scope";
import { resolveEmergencyPauses } from "@/features/runtime/operating-profile";
import {
  createInvitationToken,
  createStaffInvitationSchema,
  invitationStatus,
  invitationTokenHash,
  validInvitationToken,
  type CreateStaffInvitation,
  type InvitationDisplayStatus,
} from "./invitations";

type Role = "Admin" | "Manager" | "Staff";
type Invite = {
  id: string;
  email: string;
  display_name: string;
  role: Role;
  team_id: string | null;
  expires_at: Date;
  accepted_at: Date | null;
  revoked_at: Date | null;
};
export type StaffInvitationView = {
  id: string;
  email: string;
  displayName: string;
  role: Role;
  teamId: string | null;
  status: InvitationDisplayStatus;
  expiresAt: string;
};
function requireInvitations() {
  if (resolveEmergencyPauses(process.env).staff_invitations) throw new Error("Invitations paused");
}
export function createStaffInvitationRepository(sql: PilotSql = getSqlClient()) {
  return {
    create(actor: AuthenticatedActor, rawInput: CreateStaffInvitation) {
      return asPilotAdmin(
        sql,
        actor,
        true,
        async ({ tx, workspaceId, scope, adminId, revision }) => {
          requireInvitations();
          const input = createStaffInvitationSchema.parse(rawInput);
          const [existing] = await tx`select id from users where lower(email)=${input.email}`;
          if (existing) throw new Error("Staff account exists");
          if (input.teamId) {
            const [team] =
              await tx`select id from teams where id=${input.teamId} and active for share`;
            if (!team) throw new Error("Inactive team");
          }
          // Close an expired invitation before reissuing. Never invalidate a usable one silently.
          await tx`update staff_identity_invitations set revoked_at=clock_timestamp(),revoked_by=${adminId}
          where workspace_id=${workspaceId} and scope_sha256=${scope} and lower(email)=${input.email} and accepted_at is null and revoked_at is null and expires_at<=clock_timestamp()`;
          const [open] =
            await tx`select id from staff_identity_invitations where lower(email)=${input.email} and accepted_at is null and revoked_at is null`;
          if (open) throw new Error("Invitation exists");
          const token = createInvitationToken();
          const [row] = await tx<
            { id: string; expires_at: Date }[]
          >`insert into staff_identity_invitations(
          workspace_id,scope_sha256,email,display_name,role,team_id,token_hash,invited_by,inviter_revision,created_at,expires_at)
          values(${workspaceId},${scope},${input.email},${input.displayName},${input.role},${input.teamId ?? null},
          ${invitationTokenHash(token)},${adminId},${revision},statement_timestamp(),statement_timestamp()+${input.expiresInHours}::int * interval '1 hour') returning id,expires_at`;
          return {
            id: row.id,
            token,
            expiresAt: row.expires_at.toISOString(),
            deliveryMode: "simulated" as const,
          };
        },
      );
    },
    list(actor: AuthenticatedActor): Promise<StaffInvitationView[]> {
      return asPilotAdmin(sql, actor, false, async ({ tx, workspaceId, scope }) => {
        const rows = await tx<
          (Invite & { observed_at: Date })[]
        >`select id,email,display_name,role,team_id,expires_at,accepted_at,revoked_at,clock_timestamp() observed_at from staff_identity_invitations
          where workspace_id=${workspaceId} and scope_sha256=${scope} order by created_at desc,id desc limit 200`;
        return rows.map((row) => ({
          id: row.id,
          email: row.email,
          displayName: row.display_name,
          role: row.role,
          teamId: row.team_id,
          status: invitationStatus(
            { acceptedAt: row.accepted_at, revokedAt: row.revoked_at, expiresAt: row.expires_at },
            row.observed_at,
          ),
          expiresAt: row.expires_at.toISOString(),
        }));
      });
    },
    revoke(actor: AuthenticatedActor, id: string) {
      return asPilotAdmin(sql, actor, true, async ({ tx, adminId, workspaceId, scope }) => {
        const [row] =
          await tx`update staff_identity_invitations set revoked_at=clock_timestamp(),revoked_by=${adminId}
          where id=${id} and workspace_id=${workspaceId} and scope_sha256=${scope} and accepted_at is null and revoked_at is null returning id`;
        return !!row;
      });
    },
    async accept(token: string, user: VerifiedAuthUser) {
      const refused = { ok: false as const };
      if (
        !validInvitationToken(token) ||
        user.emailVerified !== true ||
        !user.id.trim() ||
        !user.email.trim()
      )
        return refused;
      return inPilotWorkspace(sql, true, async ({ tx, workspaceId, scope }) => {
        requireInvitations();
        const [invite] = await tx<
          (Invite & { invited_by: string })[]
        >`select i.id,i.email,i.display_name,i.role,i.team_id,i.invited_by
          from staff_identity_invitations i join users u on u.id=i.invited_by join staff_profiles sp on sp.user_id=u.id
          where i.token_hash=${invitationTokenHash(token)} and i.workspace_id=${workspaceId} and i.scope_sha256=${scope}
          and i.email=${user.email.trim().toLowerCase()} and i.revoked_at is null and i.accepted_at is null and i.expires_at>clock_timestamp()
          and u.active and sp.active and u.role='Admin' and sp.role=u.role and sp.team_id is not distinct from u.team_id
          and sp.access_revision=i.inviter_revision and (u.team_id is null or exists(select from teams t where t.id=u.team_id and t.active))
          for update of i for share of sp,u`;
        if (!invite) return refused;
        if (invite.team_id) {
          const [team] =
            await tx`select id from teams where id=${invite.team_id} and active for share`;
          if (!team) return refused;
        }
        const [conflict] = await tx`select id from staff_profiles where auth_user_id=${user.id}
          union all select id from users where lower(email)=${invite.email}
          union all select id from client_company_memberships where auth_user_id=${user.id}`;
        if (conflict) return refused;
        const [created] = await tx<
          { id: string }[]
        >`insert into users(name,email,role,team_id,active) values(${invite.display_name},${invite.email},${invite.role},${invite.team_id},true) returning id`;
        await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values(${created.id},${user.id},${invite.role},${invite.team_id},true)`;
        const [used] =
          await tx`update staff_identity_invitations set accepted_at=clock_timestamp(),accepted_user_id=${created.id},accepted_auth_user_id=${user.id}
          where id=${invite.id} and accepted_at is null and revoked_at is null and expires_at>clock_timestamp() returning id`;
        if (!used) throw new Error("Invitation no longer usable");
        await tx`insert into staff_access_events(target_user_id,actor_user_id,event_type,new_role,new_team_id,metadata)
          values(${created.id},${invite.invited_by},'linked',${invite.role},${invite.team_id},${tx.json({ invitationId: invite.id, deliveryMode: "simulated" })})`;
        return { ok: true as const, userId: created.id };
      });
    },
  };
}
