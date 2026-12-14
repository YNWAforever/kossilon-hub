import type postgres from "postgres";
import { z } from "zod";
import type { AuthenticatedActor } from "@/features/auth/types";
import { caseScopeSql } from "@/features/annual-return/case-scope";
import {
  currentScanSql,
  currentApprovalSql,
  readyForApprovalSql,
} from "@/features/annual-return/readiness-sql";
import { checklistItemChineseName } from "@/lib/checklist-item-label";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { daysBetween } from "@/lib/date-math";
import type { SqlClient } from "@/server/db/client";
import { operationalRead } from "@/server/db/operational-read";
import { followUpsAvailable } from "./follow-up-repository";
import { followUpFilters } from "./follow-up";
import {
  filters,
  PAGE_SIZE,
  STALLED_DAYS,
  portfolioScope,
  portfolioInput,
  type PortfolioPage,
  type PortfolioQuery,
  type PortfolioRow,
} from "./portfolio";

type DbRow = Omit<PortfolioRow, "daysRemaining">;
type Result = {
  counts: Partial<PortfolioPage["counts"]> | null;
  rows: DbRow[];
  workload: PortfolioPage["workload"];
  total: number;
};

// Share the same item scope, current evidence and exception decisions with the
// reporting query. Both projections apply their own limit after classification.
export function portfolioDataset(
  tx: postgres.TransactionSql,
  actor: AuthenticatedActor,
  search: Pick<PortfolioQuery, "q" | "companyId">,
  now: Date,
  followUpsEnabled: boolean,
) {
  const scope = portfolioScope(actor);
  const manager = actor.role === "Admin" || actor.role === "Manager";
  const today = hongKongBusinessDate(now);
  const { q, companyId } = search;
  // The old schema remains readable during the separate follow-up rollout.
  const events = followUpsEnabled
    ? tx`
      select distinct on (f.company_id,f.subject_kind,f.subject_id,f.renewal_date)
        f.company_id,f.subject_kind,f.subject_id,f.renewal_date,f.due_date,f.status,f.assignee_id,f.pending,f.created_at
      from portfolio_follow_up_events f join clients c on c.id=f.company_id and c.assigned_team_id=f.team_id
      order by f.company_id,f.subject_kind,f.subject_id,f.renewal_date,f.revision desc
    `
    : tx`select null::uuid company_id,null::text subject_kind,null::uuid subject_id,null::date renewal_date,
      null::date due_date,null::text status,null::uuid assignee_id,null::boolean pending,null::timestamptz created_at where false`;
  return tx`
    with clients as materialized (
      select c.id,c.company_name,c.cr_number,c.assigned_owner_id,c.assigned_team_id,c.data_origin,
        (c.reminder_activation_id is null) as paused,
        (${scope.visibleToUserId ?? null}::uuid is null or c.assigned_owner_id=${scope.visibleToUserId ?? null}::uuid) as owns_company,
        not exists (select from company_contacts p where p.company_id=c.id and p.is_primary
          and trim(p.email) collate "C" ~ ${z.regexes.email.source}) as contact_gap
      from companies c where c.status='active' and c.data_origin='client'
        and (${companyId ?? null}::uuid is null or c.id=${companyId ?? null}::uuid)
        and (${scope.teamId ?? null}::uuid is null or c.assigned_team_id=${scope.teamId ?? null}::uuid)
        and (${q}='' or strpos(lower(c.company_name),lower(${q}))>0 or strpos(lower(c.cr_number),lower(${q}))>0)
    ), latest as materialized (${events}), filings as materialized (
      select arc.id,arc.company_id,arc.owner_id,arc.reviewer_id,arc.return_year,arc.filing_due_date,
        greatest(arc.created_at,arc.updated_at) changed
      from annual_return_cases arc join clients c on c.id=arc.company_id
      where ${caseScopeSql(tx, { ...scope, activeOnly: true }, today)}
        and arc.completed_at is null and arc.locked_at is null and coalesce(arc.import_origin,'client')='client'
    ), linked_requirements as (
      select r.case_id,r.checklist_item_id item,r.id requirement,l.document_id linked,
        (r.applicability<>'required' and r.authorized_by is not null and r.updated_at is not null
          and nullif(btrim(r.applicability_reason),'') is not null) waived,
        greatest(r.updated_at,l.created_at) changed
      from filings f join case_requirement_instances r on r.case_id=f.id
      left join requirement_evidence_links l on l.requirement_instance_id=r.id
    ), sources as (
      select * from linked_requirements
      union all
      -- Verification creates the requirement links. Until then, review the
      -- checklist receipt once, without claiming it belongs to a specific party.
      -- A legacy checklist item without instances always uses its own file.
      select ci.case_id,ci.id,null,ci.document_id,false,ci.updated_at
      from filings f join annual_return_checklist_items ci on ci.case_id=f.id
      left join linked_requirements r on r.case_id=ci.case_id and r.item=ci.id
      group by ci.id
      having count(r.requirement)=0 or (ci.status in ('Received','Rejected')
        and bool_or(not r.waived) and not coalesce(bool_or(r.linked=ci.document_id),false))
    ), evidence as (
      select ci.case_id,ci.id item,ci.item_label,ci.required,ci.status,s.requirement,s.waived,
        greatest(ci.updated_at,s.changed) changed,s.linked,
        (${currentScanSql(tx)}) is true as safe,(${currentApprovalSql(tx)}) is true as approved,
        d.verification_status='rejected' as refused,i.status='quarantined' as held
      from sources s join filings f on f.id=s.case_id
      join annual_return_checklist_items ci on ci.case_id=s.case_id and ci.id=s.item
      left join documents d on d.id=s.linked
        and d.company_id=f.company_id and (d.case_id=f.id or d.case_id is null)
      left join document_versions v on v.document_id=d.id and v.superseded_by_version_id is null
      left join document_upload_intents i on i.id=v.intent_id
    ), requirements as (
      select case_id,item,item_label,requirement,status,max(changed) changed,
        case
          when waived then null
          when requirement is null and status='Missing' then case when required then 'missing' end
          when requirement is null and status='Rejected' then case when required then 'rejected' end
          when bool_or(safe and approved) then null
          when bool_or(safe and not refused) then 'review'
          when bool_or(held) then 'quarantine'
          when bool_or(linked is not null and not safe) then 'blocked'
          when bool_or(refused) then 'rejected'
          when requirement is not null then 'missing'
          when status in ('Received','Verified') then 'blocked'
        end decision
      from evidence group by case_id,item,item_label,requirement,waived,status,required
    ), per_item as (
      -- An unlinked receipt replaces at most one missing slot. If two people
      -- owe the same item, one received file still leaves one outstanding.
      select case_id,item,item_label,max(changed) changed,
        greatest(0,count(*) filter(where decision='missing') -
          count(*) filter(where requirement is null and status in ('Received','Rejected'))) missing,
        count(*) filter(where decision='rejected') rejected,
        count(*) filter(where decision='review') waiting,
        bool_or(decision='blocked') scan_blocked, bool_or(decision='quarantine') scan_pending
      from requirements group by case_id,item,item_label
    ), checklist as (
      select case_id,max(changed) changed,sum(missing) missing,sum(rejected) rejected,
        sum(waiting) waiting,bool_or(scan_blocked) scan_blocked,bool_or(scan_pending) scan_pending,
        (array_agg(item_label order by (rejected>0) desc,item)
          filter(where missing+rejected>0))[1] first_label
      from per_item group by case_id
    ), held as (
      select u.company_id,u.case_id,count(*) filter(where u.status='quarantined') as n,
        bool_or(u.status in ('failed','rejected')) as blocked
      from document_upload_intents u join clients c on c.id=u.company_id
      where (u.status='quarantined' or (u.status in ('failed','rejected') and u.document_id is not null))
        and not exists(select from document_versions v where v.intent_id=u.id and v.superseded_by_version_id is not null)
        and ((u.case_id is null and c.owns_company) or exists(select from filings f where f.id=u.case_id and f.company_id=u.company_id))
      group by u.company_id,u.case_id
    ), cancelled as (
      -- Retention clears the payload. The durable queue event still identifies
      -- the exact filing or the subscription and renewal date it belonged to.
      select distinct o.company_id,
        case when o.notification_type like 'annual_return%' then 'filing' else 'renewal' end kind,
        case when o.notification_type like 'annual_return%' then coalesce(o.payload->>'caseId',e.case_id::text)
          else coalesce(o.payload->>'subscriptionId',e.metadata->>'subscriptionId') end as item,
        case when o.notification_type like 'service_subscription%' then coalesce(o.payload->>'renewalDate',e.metadata->>'renewalDate') end as period
      from notification_outbox o join clients c on c.id=o.company_id
      left join timeline_events e on e.company_id=o.company_id and e.metadata->>'outboxId'=o.id::text
        and e.event_type=case when o.notification_type like 'annual_return%' then 'annual_return_reminder_queued'
                              else 'service_subscription_reminder_queued' end
      where o.status='cancelled' and o.notification_type ~ '^(annual_return|service_subscription)_reminder_(1_month|2_week|1_week)$'
    ), work as (
      select f.company_id, f.id, 'filing' as kind, f.owner_id, f.filing_due_date due, f.return_year, null::text service_type,
        i.first_label, i.missing, i.rejected, i.waiting,i.scan_blocked,i.scan_pending,
        (greatest(f.changed,i.changed,
          (select max(n.updated_at) from case_notes n where n.case_id=f.id),
          (select max(e.created_at) from timeline_events e where e.company_id=f.company_id and e.case_id=f.id and e.actor_type='user'),
          (select max(d.uploaded_at) from documents d where d.case_id=f.id and d.company_id=f.company_id),
          (select max(p.updated_at) from payments p where p.case_id=f.id and p.company_id=f.company_id)
        ) at time zone 'Asia/Hong_Kong')::date as activity
      from filings f left join checklist i on i.case_id=f.id
      union all
      select s.company_id,s.id,'renewal',c.assigned_owner_id,s.renewal_date,null,s.service_type,
        null,null,null,null,null,null,null
      from service_subscriptions s join clients c on c.id=s.company_id
      where c.owns_company and s.status='Active'
    ), items as (
      select *,null::date completed_on from work
      union all
      select c.id,c.id,'company',c.assigned_owner_id,null,null,null,null,null,null,null,null,null,null,null
      from clients c where c.owns_company and (
        not exists(select from work w where w.company_id=c.id)
        or exists(select from latest l where l.company_id=c.id and l.subject_kind='company' and l.status<>'done')
        or exists(select from held h where h.company_id=c.id and h.case_id is null))
      union all
      select arc.company_id,arc.id,'filing',arc.owner_id,arc.filing_due_date,arc.return_year,
        null,null,null,null,null,null,null,null,(arc.completed_at at time zone 'Asia/Hong_Kong')::date
      from annual_return_cases arc join clients c on c.id=arc.company_id
      where ${manager} and arc.current_status='Completed' and coalesce(arc.import_origin,'client')='client'
        and arc.completed_at >= (date_trunc('month',${today}::date::timestamp) at time zone 'Asia/Hong_Kong')
        and arc.completed_at <= ${now.toISOString()}::timestamptz
    ), classified as (
      select w.*, c.company_name,c.paused,owner.name as owner_name,coalesce(h.n,0) as quarantined,
        l.status as follow_status,l.pending,l.due_date as follow_due,l.assignee_id=${actor.userId}::uuid as mine,
        assignee.name as follow_owner,assignee.id as follow_owner_id,
        greatest(w.activity,(l.created_at at time zone 'Asia/Hong_Kong')::date) as last_update,
        case when w.completed_on is not null then '{}'::text[] else array_remove(array[
          case when w.due<${today}::date then 'overdue' end,
          case when w.kind='filing' and w.due<${today}::date and greatest(w.activity,(l.created_at at time zone 'Asia/Hong_Kong')::date)<=${today}::date-${STALLED_DAYS}::int then 'stalled' end,
          case when w.missing>0 then 'missing' end,
          case when w.rejected>0 then 'rejected' end,
          case when w.waiting>0 then 'review' end,
          case when owner.id is null then 'unassigned' end,
          case when c.contact_gap then 'contact' end,
          case when cancelled.item is not null then 'cancelled' end,
          case when h.n>0 or w.scan_pending then 'quarantine' end,
          case when h.blocked or w.scan_blocked then 'scanBlocked' end
        ],null) end as issues
      from items w join clients c on c.id=w.company_id left join users owner on owner.id=w.owner_id and owner.active
        and exists(select from staff_profiles sp where sp.user_id=owner.id and sp.active
          and sp.role=owner.role and sp.team_id is not distinct from owner.team_id)
      left join latest l on l.company_id=w.company_id and l.subject_kind=w.kind and l.subject_id=w.id
        and l.renewal_date is not distinct from (case when w.kind='renewal' then w.due end)
      left join users assignee on assignee.id=l.assignee_id and assignee.active
        and (assignee.role='Admin' or (assignee.team_id=c.assigned_team_id and (
          assignee.role='Manager' or (assignee.role='Staff' and (assignee.id=w.owner_id or
            (w.kind='filing' and exists(select from filings permitted where permitted.id=w.id and permitted.reviewer_id=assignee.id)))))))
        and exists(select from staff_profiles sp where sp.user_id=assignee.id and sp.active
          and sp.role=assignee.role and sp.team_id is not distinct from assignee.team_id)
      left join held h on h.company_id=w.company_id and
        ((w.kind='filing' and h.case_id=w.id) or (w.kind='company' and h.case_id is null))
      left join cancelled on cancelled.company_id=w.company_id and cancelled.kind=w.kind and cancelled.item=w.id::text
        and (w.kind='filing' or cancelled.period=w.due::text)
    ), ranked as (
      select *,row_number() over(per_company order by due nulls last,kind,id) as rn,
        count(*) over per_company as company_items,
        count(*) filter(where cardinality(issues)>0) over per_company as company_exceptions
      from classified window per_company as (partition by company_id,(completed_on is null))
    ), tagged as materialized (
      select *,case when completed_on is not null then array['completed'] else issues||array_remove(array[
        'all',case when rn=1 then 'overview' end,
        case when cardinality(issues)>0 then 'exceptions' end,
        case when due between ${today}::date and ${today}::date+7 then 'upcoming' end,
        case when follow_status<>'done' then 'followUp' end,
        case when follow_status<>'done' and mine then 'mine' end,
        case when follow_status<>'done' and follow_due<=${today}::date then 'followUpDue' end,
        case when pending then 'handover' end,
        case when follow_status='blocked' then 'blocked' end,
        case when follow_status='review' then 'supervisor' end,
        case when paused then 'paused' end
      ],null) end as tags from ranked
    )`;
}

// One snapshot for the counters and items. Scope first, then combine sources,
// then rank: the earliest filing must never hide a later matching exception.
export async function readPortfolio(
  sql: SqlClient | postgres.TransactionSql,
  actor: AuthenticatedActor,
  request: PortfolioQuery,
  now = new Date(),
): Promise<PortfolioPage> {
  portfolioScope(actor);
  const { q, filter, page, companyId, ownerId } = portfolioInput.parse(request);
  const manager = actor.role === "Admin" || actor.role === "Manager";
  if (!manager && (ownerId || filter === "completed"))
    throw new Error("Forbidden: manager access required.");
  if (ownerId && filter !== "all" && filter !== "overdue")
    throw new Error("Invalid workload filter");
  const today = hongKongBusinessDate(now);
  return operationalRead(sql, async (tx) => {
    const followUpsEnabled = await followUpsAvailable(tx);
    if (!followUpsEnabled && followUpFilters.some((f) => f === filter))
      throw Error("Follow-up unavailable");
    const [result] = await tx<Result[]>`
    ${portfolioDataset(tx, actor, { q, companyId }, now, followUpsEnabled)}, workload as (
      select owner_id,owner_name,count(*) as total,count(*) filter(where due<${today}::date) as overdue
      from tagged where ${manager} and completed_on is null and kind<>'company' and owner_name is not null
      group by owner_id,owner_name
    ), totals as (
      select tag,count(*) as n from tagged cross join lateral unnest(tags) as tag group by tag
    ), matching as materialized (
      select * from tagged where ${filter}=any(tags)
        and (${ownerId ?? null}::uuid is null or (owner_id=${ownerId ?? null}::uuid and owner_name is not null and kind<>'company'))
    ), page as materialized (
      select * from matching
      order by case when ${followUpFilters.some((f) => f === filter)} then follow_due end,due nulls last,company_id,kind,id limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}
    )
    select (select jsonb_object_agg(tag,n) from totals) as counts,
      (select count(*)::int from matching) as total,
      (select jsonb_agg(jsonb_build_object('ownerId',owner_id,'name',owner_name,'total',total,'overdue',overdue)
        order by overdue desc,total desc,owner_name,owner_id) from workload) as workload,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'kind',p.kind,'companyId',p.company_id,'companyName',p.company_name,
        'year',p.return_year,'serviceType',p.service_type,'dueDate',p.due,'ownerName',p.owner_name,
        'lastActivity',p.last_update,'firstDocument',p.first_label,
        'followUp',case when p.completed_on is null and p.follow_status is not null then jsonb_build_object(
          'status',p.follow_status,'assignee',p.follow_owner,'due',p.follow_due,'pending',p.pending,'mine',p.mine) end,
        'documentCount',coalesce(p.missing,0)+coalesce(p.rejected,0),'reviewCount',coalesce(p.waiting,0),
        'quarantined',p.quarantined,'issues',p.issues,'paused',p.paused,
        'companyItems',p.company_items,'companyExceptions',p.company_exceptions,
        'completedOn',p.completed_on,
        'ready',case when p.kind='filing' and p.completed_on is null then ${readyForApprovalSql(tx)} else false end
      ) order by case when ${followUpFilters.some((f) => f === filter)} then p.follow_due end,p.due nulls last,p.company_id,p.kind,p.id)
      from page p left join annual_return_cases arc on p.kind='filing' and arc.id=p.id),'[]'::jsonb) as rows
  `;
    if (!result) throw new Error("Portfolio unavailable");
    const counts = Object.fromEntries(
      filters.map((key) => [key, Number(result.counts?.[key] ?? 0)]),
    ) as PortfolioPage["counts"];
    return {
      businessDate: today,
      followUpsEnabled,
      total: result.total,
      ...(manager ? { workload: result.workload ?? [] } : {}),
      counts,
      rows: result.rows.map((row) => ({
        ...row,
        firstDocument: row.firstDocument
          ? (checklistItemChineseName(row.firstDocument) ?? row.firstDocument)
          : null,
        daysRemaining: row.dueDate ? daysBetween(today, row.dueDate) : null,
      })),
    };
  });
}
