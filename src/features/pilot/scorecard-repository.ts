import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import {
  assessPilotScorecard,
  pilotScorecardWriteSchema,
  type PilotScoreAssessment,
  type PilotScorecardMetrics,
  type PilotScorecardWrite,
  type PilotSystemMeasures,
} from "./scorecard";

type Tx = postgres.TransactionSql;
type Query = SqlClient | Tx;

export type PilotScorecardRecord = PilotScorecardMetrics & {
  id: string;
  updatedAt: string;
};
export type PilotScorecardView = {
  scorecard: PilotScorecardRecord | null;
  system: PilotSystemMeasures;
  assessment: PilotScoreAssessment | null;
};

async function migrationAvailable(tx: Query) {
  const [row] = await tx`select to_regclass('public.pilot_scorecard') is not null as present`;
  return row?.present === true;
}

async function systemMeasures(tx: Query, businessDate: string): Promise<PilotSystemMeasures> {
  const [safety] = await tx<
    {
      missed: number;
      reminders: number;
      unfinished: number;
    }[]
  >`select
    (select count(*)::int from annual_return_cases
      where filing_due_date < ${businessDate}::date and completed_at is null
        and current_status not in ('Filed','Completed')) as missed,
    (select count(*)::int from companies where reminder_activation_id is not null) as reminders,
    (select count(*)::int from notification_outbox
      where redacted_at is null and (
        status in ('pending','processing')
        or (status='failed' and (attempt_count < max_attempts or dispatch_started_attempt is not null))
      )) as unfinished`;
  const [responsesPresent] = await tx`
    select to_regclass('public.client_response_requests') is not null as present`;
  let completedResponses = 0;
  let averageResponseHours: number | null = null;
  if (responsesPresent.present) {
    const [responses] = await tx<{ completed: number; average: number | null }[]>`
      select count(*)::int as completed,
        avg(extract(epoch from (submitted_at - created_at)) / 3600)::float8 as average
      from client_response_requests where status='submitted' and submitted_at is not null`;
    completedResponses = responses.completed;
    averageResponseHours = responses.average === null ? null : Number(responses.average);
  }
  return {
    missedDeadlines: safety.missed,
    activeCompanyReminders: safety.reminders,
    unfinishedMessages: safety.unfinished,
    completedResponses,
    averageResponseHours,
  };
}

type ScorecardRow = {
  id: string;
  firm_label: string;
  onboarding_actual_minutes: number | null;
  onboarding_target_minutes: number;
  baseline_minutes_per_filing: string | number | null;
  actual_minutes_per_filing: string | number | null;
  target_reduction_percent: number;
  baseline_response_hours: string | number | null;
  target_response_hours: string | number | null;
  handover_verified: boolean;
  recovery_verified: boolean;
  operator_unauthorized_sends: number;
  willingness: "unknown" | "positive" | "negative";
  willingness_note: string | null;
  revision: number;
  updated_at: Date;
};

function optionalNumber(value: string | number | null) {
  return value === null ? null : Number(value);
}

function mapRecord(row: ScorecardRow): PilotScorecardRecord {
  return {
    id: row.id,
    firmLabel: row.firm_label,
    onboardingActualMinutes: row.onboarding_actual_minutes,
    onboardingTargetMinutes: row.onboarding_target_minutes,
    baselineMinutesPerFiling: optionalNumber(row.baseline_minutes_per_filing),
    actualMinutesPerFiling: optionalNumber(row.actual_minutes_per_filing),
    targetReductionPercent: row.target_reduction_percent,
    baselineResponseHours: optionalNumber(row.baseline_response_hours),
    targetResponseHours: optionalNumber(row.target_response_hours),
    handoverVerified: row.handover_verified,
    recoveryVerified: row.recovery_verified,
    operatorUnauthorizedSends: row.operator_unauthorized_sends,
    willingness: row.willingness,
    willingnessNote: row.willingness_note,
    revision: row.revision,
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function createPilotScorecardRepository(sql: Query = getSqlClient()) {
  function runAdmin<T>(
    actor: AuthenticatedActor,
    write: boolean,
    operation: (tx: Tx, userId: string) => Promise<T>,
  ): Promise<T> {
    const execute = async (tx: Tx) => {
      if (!actor.active || actor.role !== "Admin" || !actor.userId)
        throw new Error("Forbidden: Admin required");
      const admin = await requireCurrentNarAdmin(tx, actor, write);
      if (write) await assertApplicationWriteSchema(tx);
      return operation(tx, admin.userId);
    };
    return (
      "begin" in sql
        ? sql.begin(
            write ? "isolation level read committed" : "isolation level repeatable read read only",
            execute,
          )
        : sql.savepoint(execute)
    ) as Promise<T>;
  }

  return {
    read(actor: AuthenticatedActor, businessDate: string) {
      return runAdmin<PilotScorecardView | null>(actor, false, async (tx) => {
        if (!(await migrationAvailable(tx))) return null;
        const system = await systemMeasures(tx, businessDate);
        const [row] = await tx<ScorecardRow[]>`select * from pilot_scorecard where singleton`;
        if (!row) return { scorecard: null, system, assessment: null };
        const scorecard = mapRecord(row);
        return {
          scorecard,
          system,
          assessment: assessPilotScorecard(scorecard, system),
        };
      });
    },

    save(actor: AuthenticatedActor, value: PilotScorecardWrite) {
      return runAdmin<{ revision: number } | null>(actor, true, async (tx, userId) => {
        if (!(await migrationAvailable(tx))) return null;
        const input = pilotScorecardWriteSchema.parse(value);
        const [existing] = await tx<{ id: string; revision: number }[]>`
          select id,revision from pilot_scorecard where singleton for update`;
        if ((existing?.revision ?? 0) !== input.expectedRevision)
          throw new Error("Scorecard changed; reload before saving");
        let saved: { id: string; revision: number };
        if (!existing) {
          const [inserted] = await tx<{ id: string; revision: number }[]>`
            insert into pilot_scorecard(
              firm_label,onboarding_actual_minutes,onboarding_target_minutes,
              baseline_minutes_per_filing,actual_minutes_per_filing,target_reduction_percent,
              baseline_response_hours,target_response_hours,handover_verified,recovery_verified,
              operator_unauthorized_sends,willingness,willingness_note,revision,updated_by,updated_at
            ) values(
              ${input.firmLabel},${input.onboardingActualMinutes},${input.onboardingTargetMinutes},
              ${input.baselineMinutesPerFiling},${input.actualMinutesPerFiling},${input.targetReductionPercent},
              ${input.baselineResponseHours},${input.targetResponseHours},${input.handoverVerified},${input.recoveryVerified},
              ${input.operatorUnauthorizedSends},${input.willingness},${input.willingnessNote},1,${userId},clock_timestamp()
            ) returning id,revision`;
          saved = inserted;
        } else {
          const [updated] = await tx<{ id: string; revision: number }[]>`
            update pilot_scorecard set
              firm_label=${input.firmLabel},onboarding_actual_minutes=${input.onboardingActualMinutes},
              onboarding_target_minutes=${input.onboardingTargetMinutes},
              baseline_minutes_per_filing=${input.baselineMinutesPerFiling},
              actual_minutes_per_filing=${input.actualMinutesPerFiling},
              target_reduction_percent=${input.targetReductionPercent},
              baseline_response_hours=${input.baselineResponseHours},
              target_response_hours=${input.targetResponseHours},
              handover_verified=${input.handoverVerified},recovery_verified=${input.recoveryVerified},
              operator_unauthorized_sends=${input.operatorUnauthorizedSends},
              willingness=${input.willingness},willingness_note=${input.willingnessNote},
              revision=revision+1,updated_by=${userId},updated_at=clock_timestamp()
            where singleton and revision=${existing.revision}
            returning id,revision`;
          if (!updated) throw new Error("Scorecard changed; reload before saving");
          saved = updated;
        }
        await tx`insert into pilot_scorecard_audit(scorecard_id,revision,actor_id,snapshot)
          select id,revision,${userId},to_jsonb(p) from pilot_scorecard p where singleton and id=${saved.id}`;
        return { revision: saved.revision };
      });
    },
  };
}
