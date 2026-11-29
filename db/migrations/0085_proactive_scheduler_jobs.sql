-- Applied by db-migrate.ts like every other forward migration.
-- Rehearsed on a disposable Postgres against both lineages before this file
-- existed here; see integration-audit/95 for the harness.
--
--
-- Widens the maintenance job-kind contract by the three grouped jobs the
-- proactive scheduler needs. It accepts EITHER existing before-state and
-- converges on one after-state, because the two lineages disagree:
--
--   fresh lineage      five kinds   (0073_bulk_maintenance_job_kind.sql)
--   historical lineage eleven kinds (production: also runBulkOperations,
--                                    drainInboundMediaDownloads, runNarImportStageJobs)
--
-- Taking the union rather than the intersection means this migration never
-- narrows a constraint, so it cannot fail on existing rows and cannot make a
-- running build unable to record the job it just finished.
set local lock_timeout = '5s';
lock table maintenance_job_runs in share row exclusive mode;

create temporary table proactive_before_five (
  job_kind text check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkAssignments'
  ))
) on commit drop;

create temporary table proactive_before_historical (
  job_kind text check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
    'runNarImportStageJobs','runBulkAssignments'
  ))
) on commit drop;

create temporary table proactive_after (
  job_kind text check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
    'runNarImportStageJobs','runBulkAssignments',
    'runReminderSweeps','dispatchNotifications','runDocumentPipeline'
  ))
) on commit drop;

do $$
declare
  current_name text;
  current_def text;
  five_def text;
  historical_def text;
  after_def text;
  checks integer;
begin
  select count(*), min(conname), min(pg_get_constraintdef(oid))
    into checks, current_name, current_def
  from pg_constraint
  where conrelid = 'maintenance_job_runs'::regclass
    and contype = 'c'
    and conkey = array[
      (select attnum from pg_attribute
        where attrelid = 'maintenance_job_runs'::regclass and attname = 'job_kind')
    ]::smallint[];

  select pg_get_constraintdef(oid) into five_def
    from pg_constraint where conrelid = 'proactive_before_five'::regclass and contype = 'c';
  select pg_get_constraintdef(oid) into historical_def
    from pg_constraint where conrelid = 'proactive_before_historical'::regclass and contype = 'c';
  select pg_get_constraintdef(oid) into after_def
    from pg_constraint where conrelid = 'proactive_after'::regclass and contype = 'c';

  -- One constraint on job_kind, and it must be a state this migration knows.
  -- Anything else means the contract moved without us; stopping is the only
  -- safe answer, because the alternative is silently dropping a kind that
  -- something is already recording.
  if checks <> 1 then
    raise exception 'Expected exactly one check constraint on maintenance_job_runs.job_kind, found %', checks;
  end if;
  if current_def not in (five_def, historical_def, after_def) then
    raise exception 'Unrecognized maintenance job-kind contract: %', current_def;
  end if;

  if current_def <> after_def then
    execute format('alter table maintenance_job_runs drop constraint %I', current_name);
    alter table maintenance_job_runs add constraint maintenance_job_runs_job_kind_check check (
      job_kind in (
        'evaluateEscalations','settleNotificationAttempts','redactNotifications',
        'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
        'runNarImportStageJobs','runBulkAssignments',
        'runReminderSweeps','dispatchNotifications','runDocumentPipeline'
      )
    );
  end if;
end $$;
