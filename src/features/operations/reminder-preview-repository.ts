import type { TransactionSql } from "postgres";

import { getSqlClient, type SqlClient } from "@/server/db/client";

import { caseScopeSql } from "@/features/annual-return/case-scope";
import type { CaseFilters } from "@/features/annual-return/repository";
import { REMINDER_MILESTONES, type ReminderMilestone } from "@/lib/reminder-cadence";
import type { ChecklistStatus } from "@/features/annual-return/types";
import type { TodayCandidateRead } from "./today-reminders";

import type {
  AnnualReminderPreviewCandidate,
  ReminderContact,
  SubscriptionReminderPeriodPreview,
  SubscriptionReminderPreviewCandidate,
} from "./reminder-preview";

/**
 * Read-only rows for the reminder preview.
 *
 * This is deliberately its own query rather than a call into the reminder
 * sweeps: the sweeps lock, insert and enqueue, and a screen that shows what they
 * would do must not be able to cause any of that. It reads the same tables and
 * applies the same filters, and the shared eligibility rules are then replayed
 * by `buildReminderPreview` with the same `dueMilestone`, `shouldChaseClient`
 * and `resolveReminderRecipient` the sweeps use.
 *
 * Operations uses only live candidates. The bounded Today read can identify
 * a historical exclusion, but never feeds those records into the preview.
 */

/** Matches the reminder sweeps' scan limit; a preview must not understate them. */
export const REMINDER_PREVIEW_SCAN_LIMIT = 5000;

// The sweep's candidate window: a subscription whose renewal is beyond this is
// not considered, because none of the three milestone thresholds can be due.
const SUBSCRIPTION_HORIZON_DAYS = 30;

const CHECKLIST_STATUSES: readonly ChecklistStatus[] = [
  "Missing",
  "Received",
  "Verified",
  "Rejected",
];

type AnnualCaseRow = {
  paused: boolean;
  case_id: string;
  historical: boolean;
  company_id: string;
  company_name: string;
  filing_due_date: string;
  fired_milestones: string[] | null;
  checklist: { required: boolean; status: string }[] | null;
  primary_email: string | null;
  primary_phone: string | null;
};

type SubscriptionRow = {
  paused: boolean;
  subscription_id: string;
  company_id: string;
  company_name: string;
  renewal_date: string;
  periods: { milestone: string; outcome: string }[] | null;
  primary_email: string | null;
  primary_phone: string | null;
};

export type ReminderPreviewScope = {
  /**
   * Annual-return board scope derived from the actor by `caseFiltersForActor`.
   * Staff see the cases they may act on, managers their team, Admins everything.
   */
  annualFilters: CaseFilters;
  /** Company team the actor may read; `null` means global (Admin). */
  companyTeamId: string | null;
};

export type ReminderPreviewRepository = {
  loadAnnualPage: TodayCandidateRead;
  loadCandidates(input: { businessDate: string; scope: ReminderPreviewScope }): Promise<{
    annual: AnnualReminderPreviewCandidate[];
    subscriptions: SubscriptionReminderPreviewCandidate[];
    truncated: { annual: boolean; subscriptions: boolean };
  }>;
  close(): Promise<void>;
};

export function createReminderPreviewRepository(
  options: {
    sql?: SqlClient | TransactionSql;
  } = {},
): ReminderPreviewRepository {
  const sql = options.sql ?? getSqlClient();

  // Today needs a positive exclusion for reviewed imports. Operations only
  // considers live candidates. Both use the same permissions and calendar.
  function readAnnualRows(
    businessDate: string,
    filters: CaseFilters,
    limit: number,
    includeHistorical: boolean,
  ) {
    return sql<AnnualCaseRow[]>`
          select
            arc.id::text as case_id,
            (to_jsonb(c)->>'reminder_activation_id' is null or c.status<>'active') as paused,
            (c.data_origin = 'historical' or arc.import_origin = 'historical') is true as historical,
            arc.company_id::text as company_id,
            c.company_name,
            arc.filing_due_date::text as filing_due_date,
            (
              select coalesce(array_agg(e.milestone order by e.milestone), '{}'::text[])
              from annual_return_reminder_events e
              where e.case_id = arc.id
            ) as fired_milestones,
            (
              select coalesce(
                jsonb_agg(jsonb_build_object('required', i.required, 'status', i.status)),
                '[]'::jsonb
              )
              from annual_return_checklist_items i
              where i.case_id = arc.id
            ) as checklist,
            contact.email as primary_email,
            contact.phone as primary_phone
          from annual_return_cases arc
          join companies c on c.id = arc.company_id
          left join lateral (
            select email, phone from company_contacts
            where company_id = arc.company_id and is_primary = true
            limit 1
          ) contact on true
          where (c.data_origin = 'client' or (${includeHistorical} and c.data_origin = 'historical'))
            and (${includeHistorical} or coalesce(arc.import_origin, 'client') = 'client')
            and arc.locked_at is null
            and arc.completed_at is null
            and arc.current_status not in ('Filed', 'Completed')
            and arc.filing_due_date <= (${businessDate}::date + 30)
            and (${caseScopeSql(sql, filters, businessDate)})
          order by arc.filing_due_date, c.company_name, arc.id
          limit ${limit}
        `;
  }

  return {
    async loadAnnualPage({ businessDate, filters }) {
      if (!filters.caseIds.length || filters.caseIds.length > 50)
        throw new Error("Invalid reminder page size");
      const rows = await readAnnualRows(businessDate, filters, filters.caseIds.length, true);
      return rows.map((row) =>
        row.historical
          ? { kind: "historical" as const, referenceId: row.case_id }
          : toAnnualCandidate(row),
      );
    },
    async loadCandidates({ businessDate, scope }) {
      const [annualRows, subscriptionRows] = await Promise.all([
        readAnnualRows(businessDate, scope.annualFilters, REMINDER_PREVIEW_SCAN_LIMIT + 1, false),
        sql<SubscriptionRow[]>`
          select
            ss.id::text as subscription_id,
            (to_jsonb(c)->>'reminder_activation_id' is null or c.status<>'active') as paused,
            ss.company_id::text as company_id,
            c.company_name,
            ss.renewal_date::text as renewal_date,
            (
              select coalesce(
                jsonb_agg(
                  jsonb_build_object('milestone', p.milestone, 'outcome', p.outcome)
                  order by p.milestone
                ),
                '[]'::jsonb
              )
              from service_subscription_reminder_periods p
              -- Scoped to the CURRENT renewal: a period recorded for last year's
              -- renewal must not spend this year's milestone.
              where p.subscription_id = ss.id and p.renewal_date = ss.renewal_date
            ) as periods,
            contact.email as primary_email,
            contact.phone as primary_phone
          from service_subscriptions ss
          join companies c on c.id = ss.company_id
          left join lateral (
            select email, phone from company_contacts
            where company_id = ss.company_id and is_primary = true
            limit 1
          ) contact on true
          -- Same candidate gates as the subscription sweep, plus the company
          -- team the actor may read (companyTeamId is null only for Admins).
          where ss.status = 'Active'
            and c.data_origin = 'client'
            and ss.renewal_date <= (${businessDate}::date + ${SUBSCRIPTION_HORIZON_DAYS} * interval '1 day')
            and (${scope.companyTeamId}::uuid is null or c.assigned_team_id = ${scope.companyTeamId}::uuid)
            and (${scope.annualFilters.companyIds ?? null}::uuid[] is null or ss.company_id=any(${scope.annualFilters.companyIds ?? null}::uuid[]))
          order by ss.renewal_date, c.company_name, ss.id
          limit ${REMINDER_PREVIEW_SCAN_LIMIT + 1}
        `,
      ]);

      // One row past the limit proves the read was cut short. Without this the
      // screen would present a capped list as the whole due population; the
      // subscription sweep itself is unbounded, so the preview is the only
      // place that cap exists and the only place that has to admit it.
      const truncated = {
        annual: annualRows.length > REMINDER_PREVIEW_SCAN_LIMIT,
        subscriptions: subscriptionRows.length > REMINDER_PREVIEW_SCAN_LIMIT,
      };

      return {
        annual: annualRows.slice(0, REMINDER_PREVIEW_SCAN_LIMIT).map(toAnnualCandidate),
        subscriptions: subscriptionRows
          .slice(0, REMINDER_PREVIEW_SCAN_LIMIT)
          .map(toSubscriptionCandidate),
        truncated,
      };
    },

    async close() {
      // The shared singleton belongs to the request; only end a client this
      // factory opened, and today it opens none.
    },
  };
}

function contactOf(row: {
  primary_email: string | null;
  primary_phone: string | null;
}): ReminderContact {
  // A contact row with both fields empty is still a row: the sweep resolves it to
  // `unreachable_primary_contact`, and the preview must agree.
  if (row.primary_email === null && row.primary_phone === null) return null;
  return { email: row.primary_email, phone: row.primary_phone };
}

function milestonesOf(values: readonly string[] | null): ReminderMilestone[] {
  if (!values) return [];
  return values.filter((value): value is ReminderMilestone =>
    REMINDER_MILESTONES.includes(value as ReminderMilestone),
  );
}

function checklistOf(
  values: readonly { required: boolean; status: string }[] | null,
): { required: boolean; status: ChecklistStatus }[] {
  return (values ?? []).map((item) => ({
    required: item.required === true,
    // A status outside the four known values is treated as still missing rather
    // than as satisfied: the preview must never quietly stop chasing a case.
    status: CHECKLIST_STATUSES.includes(item.status as ChecklistStatus)
      ? (item.status as ChecklistStatus)
      : "Missing",
  }));
}

function toAnnualCandidate(row: AnnualCaseRow): AnnualReminderPreviewCandidate {
  return {
    kind: "annual_return",
    paused: row.paused,
    referenceId: row.case_id,
    companyId: row.company_id,
    companyName: row.company_name,
    dueDate: row.filing_due_date,
    firedMilestones: milestonesOf(row.fired_milestones),
    checklist: checklistOf(row.checklist),
    contact: contactOf(row),
  };
}

function toSubscriptionCandidate(row: SubscriptionRow): SubscriptionReminderPreviewCandidate {
  const periods = (row.periods ?? []).flatMap((period) => {
    const milestone = milestonesOf([period.milestone])[0];
    const outcome: SubscriptionReminderPeriodPreview["outcome"] | null =
      period.outcome === "queued" || period.outcome === "legacy_hold" ? period.outcome : null;
    if (!milestone || outcome === null) return [];
    return [{ milestone, outcome }];
  });
  return {
    kind: "service_subscription",
    paused: row.paused,
    referenceId: row.subscription_id,
    companyId: row.company_id,
    companyName: row.company_name,
    renewalDate: row.renewal_date,
    periods,
    contact: contactOf(row),
  };
}
