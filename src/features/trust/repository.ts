import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import {
  COMPANY_REMINDER_NOTIFICATION_TYPES,
  type PauseAllCompanyRemindersResult,
  type ReminderSafetySnapshot,
} from "./reminders";

type Tx = postgres.TransactionSql;
type Query = SqlClient | Tx;
type ReminderCounts = Pick<
  ReminderSafetySnapshot,
  "queuedUnstartedReminders" | "inFlightReminders" | "cancelledByPause"
>;

const types = [...COMPANY_REMINDER_NOTIFICATION_TYPES];

async function reminderCounts(db: Query, companyIds?: readonly string[]): Promise<ReminderCounts> {
  const scope = companyIds ? db`and company_id=any(${companyIds}::uuid[])` : db``;
  const [row] = await db<
    { queued: string | number; in_flight: string | number; cancelled: string | number }[]
  >`
    select
      count(*) filter (
        where redacted_at is null and dispatch_started_attempt is null
          and (
            status in ('pending','processing')
            or (status='failed' and attempt_count < max_attempts)
          )
      ) queued,
      count(*) filter (
        where redacted_at is null and dispatch_started_attempt is not null
          and status in ('pending','processing','failed')
      ) in_flight,
      count(*) filter (
        where status='cancelled' and last_error_code='company_reminders_paused'
      ) cancelled
    from notification_outbox
    where notification_type = any(${types}::text[]) ${scope}
  `;
  return {
    queuedUnstartedReminders: Number(row?.queued ?? 0),
    inFlightReminders: Number(row?.in_flight ?? 0),
    cancelledByPause: Number(row?.cancelled ?? 0),
  };
}

async function reminderCountsByCompany(
  db: Query,
  companyIds: readonly string[],
): Promise<Map<string, ReminderCounts>> {
  const rows = await db<
    {
      company_id: string;
      queued: string | number;
      in_flight: string | number;
      cancelled: string | number;
    }[]
  >`
    select company_id,
      count(*) filter (
        where redacted_at is null and dispatch_started_attempt is null
          and (
            status in ('pending','processing')
            or (status='failed' and attempt_count < max_attempts)
          )
      ) queued,
      count(*) filter (
        where redacted_at is null and dispatch_started_attempt is not null
          and status in ('pending','processing','failed')
      ) in_flight,
      count(*) filter (
        where status='cancelled' and last_error_code='company_reminders_paused'
      ) cancelled
    from notification_outbox
    where notification_type = any(${types}::text[])
      and company_id=any(${companyIds}::uuid[])
    group by company_id
  `;
  return new Map(
    rows.map((row) => [
      row.company_id,
      {
        queuedUnstartedReminders: Number(row.queued),
        inFlightReminders: Number(row.in_flight),
        cancelledByPause: Number(row.cancelled),
      },
    ]),
  );
}

function totals(byCompany: ReadonlyMap<string, ReminderCounts>): ReminderCounts {
  let queuedUnstartedReminders = 0;
  let inFlightReminders = 0;
  let cancelledByPause = 0;
  for (const row of byCompany.values()) {
    queuedUnstartedReminders += row.queuedUnstartedReminders;
    inFlightReminders += row.inFlightReminders;
    cancelledByPause += row.cancelledByPause;
  }
  return { queuedUnstartedReminders, inFlightReminders, cancelledByPause };
}

async function reminderSafety(db: Query): Promise<ReminderSafetySnapshot> {
  const [active, counts] = await Promise.all([
    db<{ active: string | number }[]>`
      select count(*) active from companies where reminder_activation_id is not null
    `,
    reminderCounts(db),
  ]);
  return { activeCompanies: Number(active[0]?.active ?? 0), ...counts };
}

export function createTrustRepository(sql?: Query) {
  const db = sql ?? getSqlClient();
  const owns = !sql;

  return {
    reminderSafety: () => reminderSafety(db),

    pauseAllCompanyReminders(actor: AuthenticatedActor): Promise<PauseAllCompanyRemindersResult> {
      const run = async (tx: Tx): Promise<PauseAllCompanyRemindersResult> => {
        if (!actor.active || actor.role !== "Admin" || !actor.userId)
          throw new Error("Forbidden: Admin required");
        await assertApplicationWriteSchema(tx);
        const admin = await requireCurrentNarAdmin(tx, actor, true);

        // The trigger from 0087 is the single cancellation rule. Lock the active
        // policy rows first, measure exactly what it is about to cancel, and
        // leave any message a provider may already have received untouched.
        const active = await tx<{ id: string }[]>`
          select id from companies
          where reminder_activation_id is not null
          order by id
          for update
        `;
        if (active.length === 0)
          return {
            pausedCompanies: 0,
            cancelledQueuedReminders: 0,
            inFlightRemindersNotCancelled: 0,
          };
        const ids = active.map((row) => row.id);
        const beforeByCompany = await reminderCountsByCompany(tx, ids);
        const before = totals(beforeByCompany);
        const updated = await tx<{ id: string }[]>`
          update companies set reminder_activation_id=null
          where id=any(${ids}::uuid[])
          returning id
        `;
        if (updated.length !== active.length)
          throw new Error("Company reminder state changed during pause; no result recorded.");
        const afterByCompany = await reminderCountsByCompany(tx, ids);
        const after = totals(afterByCompany);
        // A new reminder racing the trigger would carry an activation ID that
        // no longer matches. Fail rather than report a partial cancellation.
        if (after.queuedUnstartedReminders !== 0)
          throw new Error("Reminder queue changed during pause; retry the pause.");
        const cancelled = after.cancelledByPause - before.cancelledByPause;
        if (cancelled < 0) throw new Error("Reminder cancellation count was inconsistent.");
        const events = updated.map(({ id }) => {
          const beforeCompany = beforeByCompany.get(id) ?? {
            queuedUnstartedReminders: 0,
            inFlightReminders: 0,
            cancelledByPause: 0,
          };
          const afterCompany = afterByCompany.get(id) ?? beforeCompany;
          const companyCancelled = afterCompany.cancelledByPause - beforeCompany.cancelledByPause;
          if (companyCancelled < 0)
            throw new Error("Per-company reminder cancellation count was inconsistent.");
          return {
            company_id: id,
            cancelled: companyCancelled,
            in_flight: beforeCompany.inFlightReminders,
          };
        });
        await tx`
          insert into timeline_events(
            company_id,event_type,actor_type,actor_id,description,metadata
          )
          select event.company_id,'company_reminders_paused','user',${admin.userId},
            '已由全域緊急安全控制暫停公司自動提醒。',
            jsonb_build_object(
              'scope','global_kill_switch',
              'cancelledQueuedReminders',event.cancelled,
              'inFlightRemindersNotCancelled',event.in_flight
            )
          from jsonb_to_recordset(${tx.json(events)}::jsonb)
            as event(company_id uuid,cancelled integer,in_flight integer)
        `;
        return {
          pausedCompanies: updated.length,
          cancelledQueuedReminders: cancelled,
          inFlightRemindersNotCancelled: before.inFlightReminders,
        };
      };
      return (
        "begin" in db ? db.begin("isolation level read committed", run) : (db as Tx).savepoint(run)
      ) as Promise<PauseAllCompanyRemindersResult>;
    },

    async close() {
      if (owns && "end" in db) await db.end();
    },
  };
}
