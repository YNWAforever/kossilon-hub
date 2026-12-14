import type postgres from "postgres";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { AnnualReturnStatus } from "@/features/annual-return/types";
import { annualReturnStatusLabels } from "@/features/annual-return/labels";
import { creditedPaymentEvidenceSql } from "@/features/annual-return/payment-evidence-state";
import { SERVICE_TYPE_LABELS } from "@/features/service-subscriptions/constants";
import type { ServiceType } from "@/features/service-subscriptions/types";
import { operationalRead } from "@/server/db/operational-read";
import { stateNames, type FollowUpState } from "../follow-up";
import { followUpsAvailable } from "../follow-up-repository";
import { portfolioLabels } from "../portfolio-labels";
import type { PortfolioIssue } from "../portfolio";
import { portfolioDataset } from "../portfolio-repository";
import {
  makeReport,
  reportInput,
  reportScope,
  reportWindow,
  REPORT_LIMIT,
  type ReportInput,
  type Cell,
} from "./report";

type Tx = postgres.TransactionSql;
const limit = REPORT_LIMIT + 1;
type Item = {
  company_name: string;
  kind: "company" | "renewal" | "filing";
  due: string | null;
  owner_name: string | null;
  return_year: number | null;
  service_type: ServiceType | null;
  issues: PortfolioIssue[];
  follow_status: FollowUpState["status"] | null;
  follow_due: string | null;
  follow_owner: string | null;
  pending: boolean | null;
};

function describeItem(r: Item, weekly: boolean): Cell[] {
  const label =
    r.kind === "company"
      ? "公司資料"
      : r.kind === "renewal" && r.service_type
        ? SERVICE_TYPE_LABELS[r.service_type] + "續期"
        : String(r.return_year) + (weekly ? "" : " 年周年申報");
  const issues = r.issues.map((i) => portfolioLabels[i]).join("、") || "—";
  const follow =
    r.follow_status && r.follow_status !== "done"
      ? [
          r.follow_owner ?? "需重新指派",
          r.follow_due,
          r.pending ? "待接手" : null,
          stateNames[r.follow_status],
        ]
          .filter(Boolean)
          .join(" · ")
      : "—";
  return [r.company_name, label, r.due ?? "—", r.owner_name ?? "待指派", issues, follow];
}

// A comparison key, never a permission grant. Never send database identities,
// contact information or the underlying revision to the browser.
export async function reportAccess(tx: Tx, actor: AuthenticatedActor) {
  reportScope(actor);
  const [eligible] = await tx<
    { access: string }[]
  >`select encode(sha256(convert_to(jsonb_build_array(
    u.id,sp.id,u.team_id,u.role,sp.auth_user_id,sp.access_revision)::text,'UTF8')),'hex') as access
   from users u join staff_profiles sp on sp.user_id=u.id
   where u.id=${actor.userId} and sp.auth_user_id=${actor.authUserId} and u.active and sp.active
     and u.role=${actor.role} and sp.role=u.role and sp.team_id is not distinct from u.team_id
     and u.team_id is not distinct from ${actor.teamId}::uuid`;
  if (!eligible) throw Error("Forbidden");
  return eligible.access;
}

export async function readManagementReport(
  tx: Tx,
  actor: AuthenticatedActor,
  raw: ReportInput,
  now = new Date(),
  expectedAccess?: string,
) {
  const scope = reportScope(actor);
  const input = reportInput.parse(raw);
  const { start, end } = reportWindow(input, now);
  const { kind } = input;
  // Re-resolve the staff identity inside the same snapshot as report data.
  const access = await reportAccess(tx, actor);
  if (expectedAccess !== undefined && access !== expectedAccess) throw Error("Access changed");
  return operationalRead(tx, async (db) => {
    const enabled = await followUpsAvailable(db);
    if (!enabled && kind !== "monthly" && kind !== "payments")
      throw Error("Incomplete internal follow-up data");
    const dataset = portfolioDataset(db, actor, { q: input.q }, now, enabled);
    let rows: Cell[][];
    if (kind === "monthly") {
      const result = await db<
        {
          company_name: string;
          return_year: number;
          due: string;
          owner_name: string | null;
          current_status: AnnualReturnStatus;
          finished: string | null;
        }[]
      >`
      ${dataset}
      select c.company_name,a.return_year,a.filing_due_date::text due,u.name owner_name,a.current_status,
        (a.completed_at at time zone 'Asia/Hong_Kong')::date::text finished
      from annual_return_cases a join clients c on c.id=a.company_id
      left join users u on u.id=a.owner_id and u.active and exists(select from staff_profiles sp
        where sp.user_id=u.id and sp.active and sp.role=u.role and sp.team_id is not distinct from u.team_id)
      where coalesce(a.import_origin,'client')='client' and a.filing_due_date between ${start}::date and ${end}::date
      order by a.filing_due_date,c.company_name,a.id limit ${limit}`;
      rows = result.map((r) => [
        r.company_name,
        String(r.return_year),
        r.due,
        r.owner_name ?? "待指派",
        annualReturnStatusLabels[r.current_status],
        r.finished ?? "—",
      ]);
    } else if (kind === "payments") {
      const result = await db<
        {
          company_name: string;
          return_year: number;
          due: string;
          amount: number;
          credit: string;
          balance: string;
        }[]
      >`
      ${dataset}
      select c.company_name,a.return_year,p.due_date::text due,p.amount,verified.credit::text,
        greatest(0,p.amount-verified.credit)::text balance
      from payments p join clients c on c.id=p.company_id
      join annual_return_cases a on a.id=p.case_id and a.company_id=c.id
      cross join lateral (
       select coalesce(sum(e.amount),0) credit from payment_evidence_entries e
       join documents d on d.id=e.document_id join document_versions v on v.id=e.proof_version_id
       join document_upload_intents i on i.id=v.intent_id
       where e.payment_id=p.id and ${creditedPaymentEvidenceSql(db)}
      ) verified
      where coalesce(a.import_origin,'client')='client' and p.status<>'Not invoiced' and p.currency='HKD'
      order by p.due_date,c.company_name,p.id limit ${limit}`;
      rows = result.map((r) => [
        r.company_name,
        String(r.return_year),
        r.due,
        Number(r.amount),
        Number(r.credit),
        Number(r.balance),
      ]);
    } else if (kind === "workload") {
      const result = await db<
        {
          name: string;
          total: number;
          overdue: number;
          upcoming: number;
          exceptions: number;
          actions: number;
          handover: number;
        }[]
      >`
      ${dataset}, responsibilities as (
        select case when owner_name is not null then owner_id end as person,owner_name as name,
          true as work,'overdue'=any(tags) as overdue,'upcoming'=any(tags) as upcoming,
          'exceptions'=any(tags) as exception,false as pending
          from tagged where 'all'=any(tags) and kind<>'company'
        union all
        select follow_owner_id,follow_owner,false,false,false,false,pending
          from tagged where 'followUp'=any(tags)
      )
      , grouped as (
      select person,name,count(*) filter(where work)::int total,
        count(*) filter(where overdue)::int overdue,count(*) filter(where upcoming)::int upcoming,
        count(*) filter(where exception)::int exceptions,count(*) filter(where not work)::int actions,
        count(*) filter(where pending)::int handover
        from responsibilities group by person,name
      )
      select case when g.person is null then '待指派'
        when count(*) over(partition by g.name)>1 then g.name||' · '||coalesce(t.name,'全公司')||' #'||
          row_number() over(partition by g.name,u.team_id order by g.person)::text
        else g.name end as name,g.total,g.overdue,g.upcoming,g.exceptions,g.actions,g.handover
      from grouped g left join users u on u.id=g.person left join teams t on t.id=u.team_id
      order by g.overdue desc,g.total desc,g.name,g.person limit ${limit}`;
      rows = result.map((r) => [
        r.name,
        r.total,
        r.overdue,
        r.upcoming,
        r.exceptions,
        r.actions,
        r.handover,
      ]);
    } else {
      const predicate =
        kind === "exceptions"
          ? db`tags && array['exceptions','followUpDue','blocked','handover','supervisor']::text[]`
          : db`kind=${kind === "weekly" ? "filing" : "renewal"} and due<=${end}::date`;
      const result = await db<Item[]>`
      ${dataset}
      select company_name,kind,due::text as due,owner_name,return_year,service_type,issues,follow_status,follow_due::text,follow_owner,pending
      from tagged where 'all'=any(tags) and ${predicate}
      order by tagged.due nulls last,company_name,company_id,kind,id limit ${limit}`;
      rows = result.map((r) => describeItem(r, kind === "weekly"));
    }
    return { ...makeReport(input, now, scope, rows), access };
  });
}
