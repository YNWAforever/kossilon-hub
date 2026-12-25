set local lock_timeout = '5s';
lock table maintenance_job_runs in share row exclusive mode;

-- The stabilization release added durable scheduled jobs for expired upload
-- cleanup and document analysis, but 0085's job-kind constraint still only
-- admits the original proactive scheduler jobs. A claim for either new kind is
-- rejected before the job can run, so widen the contract in the same release.
create temporary table maintenance_kind_before (
  job_kind text check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
    'runNarImportStageJobs','runBulkAssignments',
    'runReminderSweeps','dispatchNotifications','runDocumentPipeline'
  ))
) on commit drop;

create temporary table maintenance_kind_after (
  job_kind text check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
    'runNarImportStageJobs','runBulkAssignments',
    'runReminderSweeps','dispatchNotifications','runDocumentPipeline',
    'cleanupExpiredUploads','runDocumentAnalysis'
  ))
) on commit drop;

do $$
declare
  current_name text;
  current_def text;
  before_def text;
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

  select pg_get_constraintdef(oid) into before_def
    from pg_constraint where conrelid = 'maintenance_kind_before'::regclass and contype = 'c';
  select pg_get_constraintdef(oid) into after_def
    from pg_constraint where conrelid = 'maintenance_kind_after'::regclass and contype = 'c';

  if checks <> 1 then
    raise exception 'Expected exactly one check constraint on maintenance_job_runs.job_kind, found %', checks;
  end if;
  if current_def not in (before_def, after_def) then
    raise exception 'Unrecognized maintenance job-kind contract: %', current_def;
  end if;

  if current_def <> after_def then
    execute format('alter table maintenance_job_runs drop constraint %I', current_name);
    alter table maintenance_job_runs add constraint maintenance_job_runs_job_kind_check check (
      job_kind in (
        'evaluateEscalations','settleNotificationAttempts','redactNotifications',
        'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
        'runNarImportStageJobs','runBulkAssignments',
        'runReminderSweeps','dispatchNotifications','runDocumentPipeline',
        'cleanupExpiredUploads','runDocumentAnalysis'
      )
    );
  end if;
end $$;
