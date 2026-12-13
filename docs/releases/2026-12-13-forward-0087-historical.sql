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
  THEN RAISE EXCEPTION '0087: unexpected target or missing explicit branch binding'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0087: another migration is active'; END IF;
END
$target$;
LOCK TABLE schema_migrations, schema_release_receipts, companies, company_contacts, notification_outbox IN SHARE ROW EXCLUSIVE MODE;
DO $pre$
BEGIN
  IF (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
      WHERE attrelid='schema_migrations'::regclass AND attnum>0 AND NOT attisdropped)
      IS DISTINCT FROM ARRAY['id','applied_at'] OR (SELECT count(*) FROM schema_migrations) <> 70
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"), 'UTF8')), 'hex')
         FROM schema_migrations) IS DISTINCT FROM '98bec31abe23fd3f6edabb10070767d4ac2056171ed4dd43b15c09356aff4a6f'
     OR (SELECT count(*) FROM schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM schema_release_receipts WHERE id='kossilon-historical-release-20261002'
                    AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
                    AND indrelid='service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='notification_outbox'::regclass
                    AND tgname='notification_outbox_service_subscription_period' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='record_service_subscription_reminder_period()'::regprocedure)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='service_subscription_reminder_periods'::regclass
                    AND tgname='service_subscription_reminder_period_mirror' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='mirror_service_subscription_reminder_event()'::regprocedure)
  THEN RAISE EXCEPTION '0087: historical ledger, receipt or 0086 objects differ'; END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND NOT attisdropped
             AND attname IN ('reminder_activation_id','reminder_revision'))
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace
                AND proname IN ('cancel_unstarted_company_reminders','guard_company_reminders','pause_after_primary_change'))
     OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid IN ('companies'::regclass,'company_contacts'::regclass)
                AND tgname IN ('guard_company_reminders','pause_after_primary_change'))
  THEN RAISE EXCEPTION '0087: unexpected pre-existing objects'; END IF;
  IF EXISTS (SELECT FROM company_contacts)
     OR (SELECT count(*) FROM companies) <> 3
     OR (SELECT count(*) FROM notification_outbox) <> 4
     OR EXISTS (SELECT FROM notification_outbox WHERE dispatch_started_attempt IS NOT NULL
                OR status IN ('pending','processing') OR (status='failed' AND attempt_count<max_attempts))
  THEN RAISE EXCEPTION '0087: contacts, portfolio or outbox differ from the paused pilot'; END IF;
  PERFORM set_config('kossilon.queue_before', (SELECT md5(string_agg(to_jsonb(o)::text, E'\n' ORDER BY o.id)) FROM notification_outbox o), true);
END
$pre$;
-- A NULL activation means paused, including for every existing company. Each
-- approval gets a new ID so a previous queue entry cannot outlive a pause.
set local lock_timeout = '5s';
alter table companies
  add column reminder_activation_id uuid,
  add column reminder_revision bigint not null default 0;

-- Only scheduled customer reminders. Do not touch staff alerts, manual
-- correspondence, exhausted attempts or calls that may already be on the wire.
create function cancel_unstarted_company_reminders(target uuid)
returns void language sql set search_path = public as $$
  update notification_outbox set status='cancelled',updated_at=clock_timestamp(),
    last_error_code='company_reminders_paused',last_error_message='Company automation paused'
  where (target is null or company_id=target)
    and notification_type in (
      'annual_return_reminder_1_month','annual_return_reminder_2_week','annual_return_reminder_1_week',
      'service_subscription_reminder_1_month','service_subscription_reminder_2_week','service_subscription_reminder_1_week'
    )
    and redacted_at is null and dispatch_started_attempt is null
    and (status in ('pending','processing') or (status='failed' and attempt_count<max_attempts));
$$;

select cancel_unstarted_company_reminders(null);

create function guard_company_reminders() returns trigger language plpgsql set search_path = public as $$
begin
  if new.status <> 'active' or new.data_origin <> 'client' then
    new.reminder_activation_id := null;
  end if;
  if new.reminder_activation_id is distinct from old.reminder_activation_id
     or new.reminder_revision is distinct from old.reminder_revision then
    new.reminder_revision := old.reminder_revision + 1;
    perform cancel_unstarted_company_reminders(new.id);
  end if;
  return new;
end;
$$;
create trigger guard_company_reminders before update of reminder_activation_id,reminder_revision,status,data_origin
  on companies for each row execute function guard_company_reminders();

-- All contact write paths, including the existing client editor, share this
-- rule. Editing an unrelated secondary contact never changes the policy.
create function pause_after_primary_change() returns trigger language plpgsql set search_path = public as $$
declare
  before_id uuid;
  after_id uuid;
  target uuid;
begin
  if tg_op='UPDATE' and
    (old.company_id,old.is_primary,old.name,old.role,old.email,old.phone)
    is not distinct from (new.company_id,new.is_primary,new.name,new.role,new.email,new.phone)
  then return null; end if;
  if tg_op <> 'INSERT' and old.is_primary then before_id := old.company_id; end if;
  if tg_op <> 'DELETE' and new.is_primary then after_id := new.company_id; end if;
  for target in select distinct x from unnest(array[before_id,after_id]) x where x is not null order by x
  loop
    update companies set reminder_activation_id=null,reminder_revision=reminder_revision+1
    where id=target;
  end loop;
  return null;
end;
$$;
create trigger pause_after_primary_change after insert or update or delete on company_contacts
  for each row execute function pause_after_primary_change();
INSERT INTO schema_migrations(id) VALUES ('0087_company_reminder_activation.sql');
DO $post$
BEGIN
  IF (SELECT count(*) FROM schema_migrations) <> 71
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"), 'UTF8')), 'hex')
         FROM schema_migrations) IS DISTINCT FROM '68b0766f436d7fd06ce93d36f5f520adc00ad065fc9c980c7a53ae71eea5d16d'
     OR (SELECT count(*) FROM schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM schema_release_receipts WHERE id='kossilon-historical-release-20261002'
                    AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
                    AND indrelid='service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='notification_outbox'::regclass
                    AND tgname='notification_outbox_service_subscription_period' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='record_service_subscription_reminder_period()'::regprocedure)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='service_subscription_reminder_periods'::regclass
                    AND tgname='service_subscription_reminder_period_mirror' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='mirror_service_subscription_reminder_event()'::regprocedure)
  THEN RAISE EXCEPTION '0087: ledger or renewal history check failed'; END IF;
  IF EXISTS (SELECT FROM company_contacts)
     OR (SELECT count(*) FROM companies) <> 3
     OR (SELECT count(*) FROM notification_outbox) <> 4
     OR EXISTS (SELECT FROM notification_outbox WHERE dispatch_started_attempt IS NOT NULL
                OR status IN ('pending','processing') OR (status='failed' AND attempt_count<max_attempts))
     OR (SELECT md5(string_agg(to_jsonb(o)::text, E'\n' ORDER BY o.id)) FROM notification_outbox o) IS DISTINCT FROM current_setting('kossilon.queue_before')
     OR EXISTS (SELECT FROM companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
  THEN RAISE EXCEPTION '0087: pause or outbox invariant failed'; END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND attname='reminder_activation_id'
                 AND atttypid='uuid'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND attname='reminder_revision'
                 AND atttypid='bigint'::regtype AND attnotnull AND atthasdef AND NOT attisdropped)
     OR to_regprocedure('public.cancel_unstarted_company_reminders(uuid)') IS NULL
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='companies'::regclass AND tgenabled='O'
                 AND tgname='guard_company_reminders' AND tgtype=19 AND tgfoid='guard_company_reminders()'::regprocedure)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='company_contacts'::regclass AND tgenabled='O'
                 AND tgname='pause_after_primary_change' AND tgtype=29 AND tgfoid='pause_after_primary_change()'::regprocedure)
  THEN RAISE EXCEPTION '0087: missing or disabled pause controls'; END IF;
END
$post$;
COMMIT;
