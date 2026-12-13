import type postgres from "postgres";
import { z } from "zod";
import type { AuthenticatedActor } from "@/features/auth/types";
import { caseScopeSql } from "@/features/annual-return/case-scope";
import { readyForApprovalSql } from "@/features/annual-return/readiness-sql";
import { checklistItemChineseName } from "@/lib/checklist-item-label";
import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { daysBetween } from "@/lib/date-math";
import type { SqlClient } from "@/server/db/client";
import { operationalRead } from "@/server/db/operational-read";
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
type Result = { counts: Partial<PortfolioPage["counts"]> | null; rows: DbRow[] };

// One snapshot for the counters and items. Scope first, then combine sources,
// then rank: the earliest filing must never hide a later matching exception.
export async function readPortfolio(
  sql: SqlClient | postgres.TransactionSql,
  actor: AuthenticatedActor,
  request: PortfolioQuery,
  now = new Date(),
): Promise<PortfolioPage> {
  const scope = portfolioScope(actor);
  const { q, filter, page, companyId } = portfolioInput.parse(request);
  const today = hongKongBusinessDate(now);
  return operationalRead(sql, async (tx) => {
    const [result] = await tx<Result[]>`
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
    ), filings as materialized (
      select arc.id,arc.company_id,arc.owner_id,arc.return_year,arc.filing_due_date,
        greatest(arc.created_at,arc.updated_at) changed
      from annual_return_cases arc join clients c on c.id=arc.company_id
      where ${caseScopeSql(tx, { ...scope, activeOnly: true }, today)}
        and arc.completed_at is null and arc.locked_at is null and coalesce(arc.import_origin,'client')='client'
    ), checklist as (
      select i.case_id, max(i.updated_at) changed,
        count(*) filter(where i.required and i.status='Missing') as missing,
        count(*) filter(where i.required and i.status='Rejected') as rejected,
        count(*) filter(where i.status='Received') as waiting,
        (array_agg(i.item_label order by (i.status='Rejected') desc,i.id)
          filter(where i.required and i.status in ('Missing','Rejected')))[1] first_label
      from annual_return_checklist_items i join filings f on f.id=i.case_id group by i.case_id
    ), held as (
      select u.company_id,u.case_id,count(*) as n
      from document_upload_intents u join clients c on c.id=u.company_id
      where u.status='quarantined'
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
        i.first_label, i.missing, i.rejected, i.waiting,
        (greatest(f.changed,i.changed,
          (select max(n.updated_at) from case_notes n where n.case_id=f.id),
          (select max(e.created_at) from timeline_events e where e.company_id=f.company_id and e.case_id=f.id and e.actor_type='user'),
          (select max(d.uploaded_at) from documents d where d.case_id=f.id and d.company_id=f.company_id),
          (select max(p.updated_at) from payments p where p.case_id=f.id and p.company_id=f.company_id)
        ) at time zone 'Asia/Hong_Kong')::date as activity
      from filings f left join checklist i on i.case_id=f.id
      union all
      select s.company_id,s.id,'renewal',c.assigned_owner_id,s.renewal_date,null,s.service_type,
        null,null,null,null,null
      from service_subscriptions s join clients c on c.id=s.company_id
      where c.owns_company and s.status='Active'
    ), items as (
      select * from work
      union all
      select c.id,c.id,'company',c.assigned_owner_id,null,null,null,null,null,null,null,null
      from clients c where c.owns_company and (
        not exists(select from work w where w.company_id=c.id)
        or exists(select from held h where h.company_id=c.id and h.case_id is null))
    ), classified as (
      select w.*, c.company_name,c.paused,owner.name as owner_name,coalesce(h.n,0) as quarantined,
        array_remove(array[
          case when w.due<${today}::date then 'overdue' end,
          case when w.kind='filing' and w.due<${today}::date and w.activity<=${today}::date-${STALLED_DAYS}::int then 'stalled' end,
          case when w.missing>0 then 'missing' end,
          case when w.rejected>0 then 'rejected' end,
          case when w.waiting>0 then 'review' end,
          case when owner.id is null then 'unassigned' end,
          case when c.contact_gap then 'contact' end,
          case when cancelled.item is not null then 'cancelled' end,
          case when h.n>0 then 'quarantine' end
        ],null) as issues
      from items w join clients c on c.id=w.company_id left join users owner on owner.id=w.owner_id and owner.active
      left join held h on h.company_id=w.company_id and
        ((w.kind='filing' and h.case_id=w.id) or (w.kind='company' and h.case_id is null))
      left join cancelled on cancelled.company_id=w.company_id and cancelled.kind=w.kind and cancelled.item=w.id::text
        and (w.kind='filing' or cancelled.period=w.due::text)
    ), ranked as (
      select *,row_number() over(partition by company_id order by due nulls last,kind,id) as rn,
        count(*) over(partition by company_id) company_items,
        count(*) filter(where cardinality(issues)>0) over(partition by company_id) company_exceptions
      from classified
    ), tagged as materialized (
      select *,issues||array_remove(array[
        'all',case when rn=1 then 'overview' end,
        case when cardinality(issues)>0 then 'exceptions' end,
        case when due between ${today}::date and ${today}::date+7 then 'upcoming' end,
        case when paused then 'paused' end
      ],null) as tags from ranked
    ), totals as (
      select tag,count(*) as n from tagged cross join lateral unnest(tags) as tag group by tag
    ), page as materialized (
      select * from tagged where ${filter}=any(tags)
      order by due nulls last,company_id,kind,id limit ${PAGE_SIZE} offset ${(page - 1) * PAGE_SIZE}
    )
    select (select jsonb_object_agg(tag,n) from totals) as counts,
      coalesce((select jsonb_agg(jsonb_build_object(
        'id',p.id,'kind',p.kind,'companyId',p.company_id,'companyName',p.company_name,
        'year',p.return_year,'serviceType',p.service_type,'dueDate',p.due,'ownerName',p.owner_name,
        'lastActivity',p.activity,'firstDocument',p.first_label,
        'documentCount',coalesce(p.missing,0)+coalesce(p.rejected,0),'reviewCount',coalesce(p.waiting,0),
        'quarantined',p.quarantined,'issues',p.issues,'paused',p.paused,
        'companyItems',p.company_items,'companyExceptions',p.company_exceptions,
        'ready',case when p.kind='filing' and p.quarantined=0 then ${readyForApprovalSql(tx)} else false end
      ) order by p.due nulls last,p.company_id,p.kind,p.id)
      from page p left join annual_return_cases arc on p.kind='filing' and arc.id=p.id),'[]'::jsonb) as rows
  `;
    if (!result) throw new Error("Portfolio unavailable");
    const counts = Object.fromEntries(
      filters.map((key) => [key, Number(result.counts?.[key] ?? 0)]),
    ) as PortfolioPage["counts"];
    return {
      businessDate: today,
      total: counts[filter],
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
