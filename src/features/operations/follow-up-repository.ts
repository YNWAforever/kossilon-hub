import type postgres from "postgres";
import type { AuthenticatedActor } from "@/features/auth/types";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import {
  actionsFor,
  followUpInput,
  followUpSource,
  transition,
  type FollowUpSource,
  type FollowUpInput,
  type FollowUpState,
  type FollowUpDetail,
} from "./follow-up";
import { portfolioScope } from "./portfolio";

type Tx = postgres.TransactionSql;

export async function followUpsAvailable(tx: Tx) {
  const [relations] = await tx`select to_regclass('public.portfolio_follow_up_events') is not null
    and to_regclass('public.schema_migrations') is not null as present`;
  if (!relations?.present) return false;
  const [row] =
    await tx`select exists(select from public.schema_migrations where id='0088_portfolio_follow_ups.sql') as installed`;
  return row?.installed === true;
}

// The caller owns a transaction. Lock the company first to serialize even concurrent
// first assignments. Revalidate membership, company and period before every append.
async function resolve(tx: Tx, actor: AuthenticatedActor, source: FollowUpSource, write: boolean) {
  const scope = portfolioScope(actor);
  if (!(await followUpsAvailable(tx))) throw Error("Follow-up unavailable");
  const [company] = await tx`select assigned_team_id team,assigned_owner_id owner from companies
 where id=${source.companyId} and status='active' and data_origin='client'
 and (${scope.teamId ?? null}::uuid is null or assigned_team_id=${scope.teamId ?? null}::uuid)
 ${write ? tx`for update` : tx``}`;
  if (!company) throw Error("Forbidden");
  let owner: string = company.owner,
    reviewer: string | null = null;
  const period = source.kind === "renewal" ? source.period : null;
  if (source.kind === "filing") {
    const [filing] = await tx`select owner_id,reviewer_id from annual_return_cases
      where id=${source.id} and company_id=${source.companyId}
      and current_status not in ('Filed','Completed') and completed_at is null and locked_at is null
      and coalesce(import_origin,'client')='client' ${write ? tx`for share` : tx``}`;
    if (!filing) throw Error("Forbidden");
    owner = filing.owner_id;
    reviewer = filing.reviewer_id;
  } else if (source.kind === "renewal") {
    const [subscription] = await tx`select id from service_subscriptions where id=${source.id}
      and company_id=${source.companyId} and status='Active' and renewal_date=${source.period}::date
      ${write ? tx`for share` : tx``}`;
    if (!subscription) throw Error("Forbidden");
  } else if (source.id !== source.companyId) throw Error("Forbidden");

  const candidates = await tx<{ id: string; name: string; role: string; self: boolean }[]>`
  select u.id,u.name,u.role,(sp.auth_user_id=${actor.authUserId} and u.id=${actor.userId} and u.role=${actor.role}
    and u.team_id is not distinct from ${actor.teamId}::uuid) as self
  from users u join staff_profiles sp on sp.user_id=u.id
    and sp.active and u.active and sp.role=u.role and sp.team_id is not distinct from u.team_id
  where u.role='Admin' or (u.team_id=${company.team} and (u.role='Manager' or (u.role='Staff'
    and (u.id=${owner} or u.id=${reviewer}::uuid))))
  order by u.name,u.id ${write ? tx`for share of u,sp` : tx``}`;
  const me = candidates.find((p) => p.self);
  if (!me) throw Error("Forbidden");
  const viewer = { id: me.id, manager: me.role === "Manager" || me.role === "Admin" };
  const subject = tx`f.company_id=${source.companyId} and f.team_id=${company.team}
  and f.subject_kind=${source.kind} and f.subject_id=${source.id}
  and f.renewal_date is not distinct from ${period}::date`;
  const [previous] = await tx<FollowUpState[]>`
   select revision,assignee_id as "assigneeId",status,due_date::text as due,pending,requested_by as "requestedBy"
   from portfolio_follow_up_events f where ${subject} order by revision desc limit 1`;
  return {
    viewer,
    subject,
    period,
    team: company.team,
    current: previous ?? null,
    people: candidates.map(({ id, name }) => ({ id, name })),
  };
}

export async function readFollowUp(
  tx: Tx,
  actor: AuthenticatedActor,
  raw: FollowUpSource,
): Promise<FollowUpDetail> {
  const source = followUpSource.parse(raw);
  const { current, viewer, people, subject, team } = await resolve(tx, actor, source, false);
  const history = await tx<FollowUpDetail["history"]>`
  select f.revision,f.action,u.name actor,a.name assignee,f.due_date::text due,f.note,
   to_char(f.created_at at time zone 'Asia/Hong_Kong','YYYY-MM-DD HH24:MI') as at
  from portfolio_follow_up_events f join users u on u.id=f.actor_id join users a on a.id=f.assignee_id
  where ${subject} order by f.revision desc limit 40`;
  return {
    teamId: team,
    current,
    people,
    actions: actionsFor(current, viewer),
    history: [...history],
  };
}

export async function recordFollowUp(tx: Tx, actor: AuthenticatedActor, raw: FollowUpInput) {
  const input = followUpInput.parse(raw);
  const { source } = input;
  const { viewer, current, people, team, period } = await resolve(tx, actor, source, true);
  if (team !== input.expectedTeamId) throw Error("Company team changed");
  await assertApplicationWriteSchema(tx);
  const next = transition(current, input, viewer);
  // A supervisor can still return or close an orphaned review. A return
  // allows an explicit reassignment, without silently transferring ownership.
  if (
    (input.action === "assign" || input.action === "start") &&
    !people.some((p) => p.id === next.assigneeId)
  )
    throw Error("Assignee no longer eligible");
  await tx`insert into portfolio_follow_up_events
   (company_id,team_id,subject_kind,subject_id,renewal_date,revision,actor_id,assignee_id,action,status,due_date,pending,requested_by,note)
   values(${source.companyId},${team},${source.kind},${source.id},${period},${next.revision},${viewer.id},
   ${next.assigneeId},${input.action},${next.status},${next.due},${next.pending},${next.requestedBy},
   ${input.action === "acknowledge" ? null : input.note})`;
  return { revision: next.revision };
}
