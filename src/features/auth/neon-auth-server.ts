import { getSqlClient } from "@/server/db/client";
import {
  assertClientCompanyAccess,
  assertStaffAccess,
  type ClientCompanyMembership,
} from "./authorization";
import { neonAuthCookies } from "./neon-auth-cookies";
import type { AuthenticatedActor, AuthRole, VerifiedAuthUser } from "./types";
import {
  assertApplicationWriteSchema,
  type ApplicationSchemaSql,
} from "@/server/application-schema";

type NeonSession = { user: VerifiedAuthUser; session?: { createdAt?: string; userId?: string } };

export type NeonSessionAdapter = {
  getSession(request: Request): Promise<NeonSession | null>;
  signOut(request: Request): Promise<Response>;
};

type StaffProfileRow = {
  user_id: string;
  session_after?: Date | null;
  role: string;
  team_id: string | null;
  active: boolean;
};

type ClientMembershipRow = {
  company_id: string;
  active: boolean;
};

export type AuthDependencies = {
  auth?: NeonSessionAdapter;
  sql?: ApplicationSchemaSql;
};

export function getNeonAuthUrl(): string {
  const value = process.env.NEON_AUTH_URL?.trim();

  if (!value) {
    throw new Error("NEON_AUTH_URL is required.");
  }

  const url = new URL(value);
  if (url.protocol !== "https:") {
    throw new Error("NEON_AUTH_URL must use HTTPS.");
  }

  return url.toString().replace(/\/$/, "");
}

function requestHeaders(request: Request): Headers {
  const headers = new Headers({ accept: "application/json" });
  // Allowlisted rather than forwarded wholesale: this request leaves the Worker
  // for the Neon Auth origin, and the app's other cookies have no business there.
  const cookie = neonAuthCookies(request.headers.get("cookie"));
  if (cookie) headers.set("cookie", cookie);
  return headers;
}

export function createNeonSessionAdapter(
  url = getNeonAuthUrl(),
  fetcher: typeof fetch = fetch,
): NeonSessionAdapter {
  return {
    async getSession(request) {
      const response = await fetcher(`${url}/get-session`, {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        headers: requestHeaders(request),
      });

      if (response.status === 401) return null;
      if (!response.ok) throw new Error("Neon Auth session verification failed.");

      const value = (await response.json()) as Partial<NeonSession> | null;
      if (
        !value?.user ||
        typeof value.user.id !== "string" ||
        typeof value.user.email !== "string"
      ) {
        return null;
      }

      if (value.session?.userId !== undefined && value.session.userId !== value.user.id)
        return null;
      return {
        user: value.user,
        ...(value.session
          ? { session: { createdAt: value.session.createdAt, userId: value.session.userId } }
          : {}),
      };
    },

    signOut(request) {
      return fetcher(`${url}/sign-out`, {
        method: "POST",
        headers: requestHeaders(request),
      });
    },
  };
}

function normalizeRole(value: string): AuthRole {
  if (value === "Admin" || value === "Manager" || value === "Staff" || value === "Client") {
    return value;
  }

  throw new Error("Forbidden: staff profile has an invalid role.");
}

export async function requireActor(
  request: Request,
  dependencies: AuthDependencies = {},
): Promise<AuthenticatedActor> {
  const auth = dependencies.auth ?? createNeonSessionAdapter();
  const sql = dependencies.sql ?? getSqlClient();
  const session = await auth.getSession(request);

  if (!session) {
    throw new Error("Unauthorized: a verified Neon Auth session is required.");
  }

  async function admit(actor: AuthenticatedActor): Promise<AuthenticatedActor> {
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method)) {
      await assertApplicationWriteSchema(sql);
    }
    return actor;
  }

  const staffRows = await sql<StaffProfileRow[]>`
    select sp.user_id, sp.role, sp.team_id,
      (select max(e.created_at) from staff_access_events e where e.target_user_id=sp.user_id
        and (e.event_type='disabled' or (e.event_type='access_changed'
          and e.metadata#>>'{before,active}'='false' and e.metadata#>>'{after,active}'='true'))) session_after,
      (sp.active and u.active and sp.role=u.role and sp.team_id is not distinct from u.team_id) active
    from staff_profiles sp join users u on u.id=sp.user_id
    where sp.auth_user_id = ${session.user.id}
    limit 1
  `;
  const staff = staffRows[0];

  if (staff) {
    if (!staff.active)
      throw new Error("Forbidden: staff account is inactive or access state is inconsistent.");
    if (staff.session_after) {
      const issued = session.session?.createdAt;
      if (typeof issued !== "string" || !(Date.parse(issued) > staff.session_after.getTime()))
        throw new Error("Forbidden: sign in again with a fresh staff session.");
    }
    return admit({
      authUserId: session.user.id,
      userId: staff.user_id,
      role: normalizeRole(staff.role),
      teamId: staff.team_id,
      active: staff.active,
    });
  }

  const membershipRows = await sql<ClientMembershipRow[]>`
    select company_id, active
    from client_company_memberships
    where auth_user_id = ${session.user.id}
      and active = true
    limit 1
  `;
  const membership = membershipRows[0];

  if (!membership) {
    throw new Error("Forbidden: user is not provisioned with an active company membership.");
  }

  return admit({
    authUserId: session.user.id,
    userId: null,
    role: "Client",
    teamId: null,
    active: membership.active,
  });
}

export async function requireStaffActor(
  request: Request,
  dependencies: AuthDependencies = {},
): Promise<AuthenticatedActor> {
  return assertStaffAccess(await requireActor(request, dependencies));
}

/**
 * Every company this client actor may see. requireClientCompanyAccess answers
 * "may I see company X" but there was no way to ask "which companies are mine",
 * so a Client sign-in had no route to discover its own cases and the portal was
 * unreachable for the actors it exists to serve.
 */
export async function listActiveClientCompanyIds(
  request: Request,
  dependencies: AuthDependencies = {},
): Promise<string[]> {
  const actor = await requireActor(request, dependencies);

  if (actor.role !== "Client") {
    throw new Error("Forbidden: client access is required.");
  }

  if (!actor.active) {
    throw new Error("Forbidden: client account is inactive.");
  }

  const sql = dependencies.sql ?? getSqlClient();
  const rows = await sql<ClientMembershipRow[]>`
    select company_id, active
    from client_company_memberships
    where auth_user_id = ${actor.authUserId}
      and active = true
  `;

  return rows.filter((row) => row.active).map((row) => row.company_id);
}

export async function requireClientCompanyAccess(
  request: Request,
  companyId: string,
  dependencies: AuthDependencies = {},
): Promise<AuthenticatedActor> {
  const actor = await requireActor(request, dependencies);
  const sql = dependencies.sql ?? getSqlClient();
  const rows = await sql<ClientMembershipRow[]>`
    select company_id, active
    from client_company_memberships
    where auth_user_id = ${actor.authUserId}
      and company_id = ${companyId}
  `;
  const memberships: ClientCompanyMembership[] = rows.map((row) => ({
    companyId: row.company_id,
    active: row.active,
  }));

  return assertClientCompanyAccess(actor, companyId, memberships);
}
