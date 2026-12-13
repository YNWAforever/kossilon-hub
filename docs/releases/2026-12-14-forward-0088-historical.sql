BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = public, pg_temp;
DO $target$
BEGIN
  IF current_database() <> 'neondb'
     OR current_setting('neon.project_id', true) IS DISTINCT FROM 'red-morning-00331124'
     OR coalesce(current_setting('kossilon.expected_branch', true), '') !~ '^br-[a-z0-9-]+$'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM current_setting('kossilon.expected_branch', true)
     OR current_setting('server_version_num')::int / 10000 <> 18
     OR current_schema() IS DISTINCT FROM 'public'
  THEN RAISE EXCEPTION '0088: unexpected target or missing branch binding'; END IF;
END
$target$;
DO $admission$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0088: migration lock busy'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles r
      WHERE r.rolname::text=current_setting('kossilon.expected_app_role',true) AND r.rolcanlogin
        AND has_schema_privilege(r.oid,'public','USAGE')
        AND has_table_privilege(r.oid,'public.schema_migrations','SELECT')
        AND has_table_privilege(r.oid,'public.companies','SELECT')
        AND has_table_privilege(r.oid,'public.annual_return_cases','SELECT')
        AND has_table_privilege(r.oid,'public.staff_profiles','SELECT'))
  THEN RAISE EXCEPTION '0088: missing or ineligible application role'; END IF;
END
$admission$;
LOCK TABLE public.teams, public.users, public.companies IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.company_contacts, public.notification_outbox, public.annual_return_cases, public.service_subscriptions, public.timeline_events, public.annual_return_reminder_events, public.service_subscription_reminder_periods, public.schema_release_receipts, public.schema_migrations IN SHARE MODE;
DO $pre$
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations) <> 71
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex')
         FROM public.schema_migrations) IS DISTINCT FROM '68b0766f436d7fd06ce93d36f5f520adc00ad065fc9c980c7a53ae71eea5d16d' OR (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
        WHERE attrelid='public.schema_migrations'::regclass AND attnum>0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id','applied_at']
     OR (SELECT count(*) FROM public.schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM public.schema_release_receipts WHERE id='kossilon-historical-release-20261002'
          AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
          AND indrelid='public.service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_activation_id'
          AND atttypid='uuid'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_revision'
          AND atttypid='bigint'::regtype AND NOT attisdropped AND attnotnull AND atthasdef)
     OR to_regprocedure('public.cancel_unstarted_company_reminders(uuid)') IS NULL
     OR EXISTS (
       SELECT FROM (VALUES
         ('public.notification_outbox','notification_outbox_service_subscription_period',5,'public.record_service_subscription_reminder_period()'),
         ('public.service_subscription_reminder_periods','service_subscription_reminder_period_mirror',5,'public.mirror_service_subscription_reminder_event()'),
         ('public.companies','guard_company_reminders',19,'public.guard_company_reminders()'),
         ('public.company_contacts','pause_after_primary_change',29,'public.pause_after_primary_change()')
       ) required(rel,name,kind,fn)
       WHERE NOT EXISTS (SELECT FROM pg_trigger t
         WHERE t.tgrelid=to_regclass(required.rel) AND t.tgname=required.name AND t.tgtype=required.kind
           AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgfoid=to_regprocedure(required.fn))
     )
  THEN RAISE EXCEPTION '0088: incorrect ledger, receipt or prior safeguards'; END IF;
  IF to_regclass('public.portfolio_follow_up_events') IS NOT NULL
     OR to_regtype('public.portfolio_follow_up_events') IS NOT NULL
  THEN RAISE EXCEPTION '0088: follow-up object already exists'; END IF;
  IF (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('pending','processing')
          OR dispatch_started_attempt IS NOT NULL OR (status='failed' AND attempt_count<max_attempts)
          OR (channel='email' AND status='sent'))
  THEN RAISE EXCEPTION '0088: paused pilot baseline changed'; END IF;
  PERFORM set_config('kossilon.before_0088', encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.companies t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.company_contacts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.notification_outbox t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_cases t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscriptions t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.timeline_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_reminder_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscription_reminder_periods t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_release_receipts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_migrations t WHERE id<>'0088_portfolio_follow_ups.sql')
  )::text, 'UTF8')), 'hex'), true);
END
$pre$;
-- Internal only. No subscriptions to dispatch, client-facing timelines or reminder queues.
set local lock_timeout = '5s';
create table portfolio_follow_up_events (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references teams(id),
  company_id uuid not null references companies(id),
  subject_kind text not null check (subject_kind in ('filing','renewal','company')),
  subject_id uuid not null,
  renewal_date date,
  revision integer not null check (revision > 0),
  actor_id uuid not null references users(id),
  assignee_id uuid not null references users(id),
  action text not null check (action in ('start','assign','acknowledge','note','block','resume','reschedule','requestReview','return','complete')),
  status text not null check (status in ('open','blocked','review','done')),
  due_date date not null,
  pending boolean not null,
  requested_by uuid references users(id),
  note text check (length(btrim(note)) between 1 and 1000),
  created_at timestamptz not null default clock_timestamp(),
  check ((subject_kind='renewal') = (renewal_date is not null)),
  check (subject_kind<>'company' or subject_id=company_id),
  check ((status='review') = (requested_by is not null)),
  check (not pending or status in ('open','blocked')),
  check (action='acknowledge' or note is not null),
  unique nulls not distinct (company_id,team_id,subject_kind,subject_id,renewal_date,revision)
);
revoke all on portfolio_follow_up_events from public;
INSERT INTO public.schema_migrations(id) VALUES ('0088_portfolio_follow_ups.sql');
DO $post$
DECLARE
  events oid := 'public.portfolio_follow_up_events'::regclass;
  app oid := (SELECT oid FROM pg_roles WHERE rolname::text=current_setting('kossilon.expected_app_role',true) AND rolcanlogin);
BEGIN
  IF (SELECT count(*) FROM public.schema_migrations) <> 72
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex')
         FROM public.schema_migrations) IS DISTINCT FROM '842d810fce8322d81d42ae68a0466751aebaae020734178be67ad18431907498' OR (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
        WHERE attrelid='public.schema_migrations'::regclass AND attnum>0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id','applied_at']
     OR (SELECT count(*) FROM public.schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM public.schema_release_receipts WHERE id='kossilon-historical-release-20261002'
          AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
          AND indrelid='public.service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_activation_id'
          AND atttypid='uuid'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_revision'
          AND atttypid='bigint'::regtype AND NOT attisdropped AND attnotnull AND atthasdef)
     OR to_regprocedure('public.cancel_unstarted_company_reminders(uuid)') IS NULL
     OR EXISTS (
       SELECT FROM (VALUES
         ('public.notification_outbox','notification_outbox_service_subscription_period',5,'public.record_service_subscription_reminder_period()'),
         ('public.service_subscription_reminder_periods','service_subscription_reminder_period_mirror',5,'public.mirror_service_subscription_reminder_event()'),
         ('public.companies','guard_company_reminders',19,'public.guard_company_reminders()'),
         ('public.company_contacts','pause_after_primary_change',29,'public.pause_after_primary_change()')
       ) required(rel,name,kind,fn)
       WHERE NOT EXISTS (SELECT FROM pg_trigger t
         WHERE t.tgrelid=to_regclass(required.rel) AND t.tgname=required.name AND t.tgtype=required.kind
           AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgfoid=to_regprocedure(required.fn))
     )
  THEN RAISE EXCEPTION '0088: final ledger, receipt or prior safeguards changed'; END IF;
  IF (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('pending','processing')
          OR dispatch_started_attempt IS NOT NULL OR (status='failed' AND attempt_count<max_attempts)
          OR (channel='email' AND status='sent')) OR encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.companies t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.company_contacts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.notification_outbox t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_cases t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscriptions t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.timeline_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_reminder_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscription_reminder_periods t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_release_receipts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_migrations t WHERE id<>'0088_portfolio_follow_ups.sql')
  )::text, 'UTF8')), 'hex') IS DISTINCT FROM current_setting('kossilon.before_0088',true)
  THEN RAISE EXCEPTION '0088: protected rows changed'; END IF;
  IF EXISTS (SELECT FROM public.portfolio_follow_up_events)
     OR (SELECT array_agg(attname::text||':'||format_type(atttypid,atttypmod)||CASE WHEN attnotnull THEN '!' ELSE '?' END ORDER BY attnum)
         FROM pg_attribute WHERE attrelid=events AND attnum>0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id:uuid!','team_id:uuid!','company_id:uuid!','subject_kind:text!','subject_id:uuid!',
        'renewal_date:date?','revision:integer!','actor_id:uuid!','assignee_id:uuid!','action:text!','status:text!',
        'due_date:date!','pending:boolean!','requested_by:uuid?','note:text?','created_at:timestamp with time zone!']
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid=events AND contype='c' AND convalidated) <> 10
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid=events AND contype='f' AND convalidated) <> 5
     OR NOT EXISTS (SELECT FROM pg_index WHERE indrelid=events AND indisprimary AND indisvalid AND indisready AND indkey::text='1')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indrelid=events AND indisunique AND indnullsnotdistinct
          AND indisvalid AND indisready AND indpred IS NULL AND indkey::text='3 2 4 5 6 7')
     OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid=events AND NOT tgisinternal)
  THEN RAISE EXCEPTION '0088: unexpected event table or revision constraints'; END IF;
  IF app IS NULL OR NOT has_table_privilege(app,events,'SELECT') OR NOT has_table_privilege(app,events,'INSERT')
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid=events AND relkind='r' AND NOT relrowsecurity
       AND relowner=(SELECT relowner FROM pg_class WHERE oid='public.companies'::regclass))
     OR EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
       WHERE c.oid=events AND a.grantee<>c.relowner AND
         (a.grantee<>app OR a.privilege_type NOT IN ('SELECT','INSERT') OR a.is_grantable))
  THEN RAISE EXCEPTION '0088: unexpected owner or privileges'; END IF;
END
$post$;
COMMIT;
