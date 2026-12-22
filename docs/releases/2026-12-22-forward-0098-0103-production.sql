-- Guarded production package for migrations 0098-0103 on the historical ledger.
-- Requires 0089-0097 first. Set kossilon.expected_branch and
-- kossilon.expected_app_role on the session, then run this file as one unit.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SET LOCAL search_path = public, pg_temp;
DO $target$
BEGIN
  IF current_database() <> 'neondb'
     OR current_setting('neon.project_id', true) IS DISTINCT FROM 'red-morning-00331124'
     OR coalesce(current_setting('kossilon.expected_branch', true), '') !~ '^br-[a-z0-9-]+$'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM current_setting('kossilon.expected_branch', true)
     OR current_setting('server_version_num')::int / 10000 <> 18
     OR current_schema() IS DISTINCT FROM 'public'
  THEN RAISE EXCEPTION '0098-0103: unexpected target or missing branch binding'; END IF;
END
$target$;
DO $admission$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0098-0103: migration lock busy'; END IF;
  IF NOT has_schema_privilege(current_user, 'public', 'CREATE')
  THEN RAISE EXCEPTION '0098-0103: executing role cannot create in public'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles r
      WHERE r.rolname::text=current_setting('kossilon.expected_app_role',true) AND r.rolcanlogin
        AND has_schema_privilege(r.oid,'public','USAGE')
        AND has_table_privilege(r.oid,'public.schema_migrations','SELECT')
        AND has_table_privilege(r.oid,'public.companies','SELECT')
        AND has_table_privilege(r.oid,'public.annual_return_cases','SELECT')
        AND has_table_privilege(r.oid,'public.staff_profiles','SELECT'))
  THEN RAISE EXCEPTION '0098-0103: missing or ineligible application role'; END IF;
END
$admission$;
LOCK TABLE public.companies, public.company_contacts, public.notification_outbox, public.annual_return_cases, public.service_subscriptions, public.timeline_events, public.users, public.teams, public.schema_release_receipts, public.work_items, public.commercial_checkout_sessions IN SHARE ROW EXCLUSIVE MODE;
DO $pre$
BEGIN
  IF NOT ((SELECT count(*) FROM public.schema_migrations) = 81
     AND (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex') FROM public.schema_migrations) = '598a1bbcfa348d0ea41e1ede6ca7b2ddde8c523c9a1904f662a92789ce36683b')
  THEN RAISE EXCEPTION '0098-0103: ledger mismatch'; END IF;
  IF NOT ((SELECT count(*) FROM public.schema_release_receipts) = 1
     AND EXISTS (SELECT FROM public.schema_release_receipts WHERE id='kossilon-historical-release-20261002'
          AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     AND EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.notification_outbox'::regclass AND attname='dispatch_started_attempt'
          AND atttypid='integer'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     AND EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.notification_outbox_dispatch_marker_idx')
          AND indrelid='public.notification_outbox'::regclass AND indisvalid AND indisready AND indisunique = false)
     AND NOT EXISTS (
       SELECT FROM (VALUES
         ('public.notification_outbox','notification_outbox_service_subscription_period',5,'public.record_service_subscription_reminder_period()'),
         ('public.service_subscription_reminder_periods','service_subscription_reminder_period_mirror',5,'public.mirror_service_subscription_reminder_event()'),
         ('public.companies','guard_company_reminders',19,'public.guard_company_reminders()'),
         ('public.company_contacts','pause_after_primary_change',29,'public.pause_after_primary_change()')
       ) required(rel,name,kind,fn)
       WHERE NOT EXISTS (SELECT FROM pg_trigger t
         WHERE t.tgrelid=to_regclass(required.rel) AND t.tgname=required.name AND t.tgtype=required.kind
           AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgfoid=to_regprocedure(required.fn))
     ))
  THEN RAISE EXCEPTION '0098-0103: receipt, dispatch marker or prior safeguards differ'; END IF;
  IF (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.annual_return_cases) <> 3
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status <> 'cancelled'
          OR dispatch_started_attempt IS NOT NULL OR attempt_count <> 0 OR sent_at IS NOT NULL)
  THEN RAISE EXCEPTION '0098-0103: paused pilot baseline changed'; END IF;
  IF EXISTS (SELECT FROM unnest(ARRAY['document_upload_chunks','nar_import_upload_sessions','nar_import_upload_chunks','commercial_checkout_reversals','notification_email_suppressions']) t WHERE to_regclass('public.' || t) IS NOT NULL)
  THEN RAISE EXCEPTION '0098-0103: target object already exists'; END IF;
  PERFORM set_config('kossilon.h98_before', encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.companies t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.company_contacts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.notification_outbox t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_cases t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscriptions t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.timeline_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.users t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.teams t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_release_receipts t)
  )::text, 'UTF8')), 'hex'), true);
  -- 0098 may only leave one active item for each unfinished case that had any.
  PERFORM set_config('kossilon.h98_active_cases', (SELECT count(DISTINCT w.annual_return_case_id)::text FROM public.work_items w
    JOIN public.annual_return_cases c ON c.id=w.annual_return_case_id
    WHERE w.case_type='annual_return' AND w.status IN ('open','in_progress','blocked')
      AND c.current_status <> 'Completed' AND c.completed_at IS NULL), true);
END
$pre$;
-- 0098: close the annual-return work items that per-event keys left open.
--
-- Every annual-return event (status change, checklist, payment, filing proof)
-- inserted a new work item under a random source_event_key, and nothing on the
-- annual-return side ever closed one, so the queue kept one open item per event
-- and evaluateEscalations warned and breached on all of them indefinitely. The
-- code now keeps at most one active item per case and closes them all when the
-- case completes; this brings existing rows into that shape.
--
-- Data only, no schema change. Idempotent: both statements touch only rows that
-- are still open/in_progress/blocked, so a second run (or an empty database)
-- updates nothing. completed_at is set alongside status='completed', as
-- work_items_completion_state_check requires. The SLA snapshot columns are not
-- touched, so work_items_sla_snapshot_immutable is satisfied.

-- 1. A Completed case needs no further attention: close all of its active items.
update work_items wi
set status = 'completed',
    completed_at = coalesce(arc.completed_at, now()),
    version = wi.version + 1,
    updated_at = now()
from annual_return_cases arc
where wi.case_type = 'annual_return'
  and wi.annual_return_case_id = arc.id
  and wi.status in ('open', 'in_progress', 'blocked')
  and (arc.current_status = 'Completed' or arc.completed_at is not null);

-- 2. Any other case keeps only its newest active item; earlier ones were
--    superseded by the events that followed them.
with ranked as (
  select
    id,
    row_number() over (
      partition by annual_return_case_id
      order by created_at desc, sla_started_at desc, id desc
    ) as position
  from work_items
  where case_type = 'annual_return'
    and status in ('open', 'in_progress', 'blocked')
)
update work_items wi
set status = 'completed',
    completed_at = now(),
    version = wi.version + 1,
    updated_at = now()
from ranked
where wi.id = ranked.id
  and ranked.position > 1;
INSERT INTO public.schema_migrations(id) VALUES ('0098_close_stale_annual_return_work_items.sql');
-- H5: chunked uploads staged in Postgres.
-- Vercel Functions refuse request bodies over 4.5 MB, so a file sent whole as
-- base64 in one server-fn POST failed above ~3.3 MB. The browser now sends
-- 2 MiB chunks; the server stages them here and the existing finalize step
-- assembles them and runs the unchanged size/checksum/storage path.

-- Document chunks belong to an upload intent. Rows are deleted by a successful
-- finalize and by the expired-upload sweep; the cascade covers any intent row
-- that is ever removed outright.
create table if not exists document_upload_chunks (
  intent_id uuid not null references document_upload_intents(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0 and chunk_index < 64),
  bytes bytea not null,
  byte_length integer not null check (byte_length > 0 and byte_length <= 2097152),
  created_at timestamptz not null default now(),
  primary key (intent_id, chunk_index),
  check (octet_length(bytes) = byte_length)
);

-- The NAR workbook import has no upload intent, so it gets an equivalent
-- short-lived session owned by the Admin who opened it.
create table if not exists nar_import_upload_sessions (
  id uuid primary key default gen_random_uuid(),
  auth_user_id text not null,
  created_by uuid not null references users(id),
  file_name text not null check (length(file_name) between 1 and 255),
  size_bytes bigint not null check (size_bytes > 0 and size_bytes <= 26214400),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists nar_import_upload_sessions_expiry_idx
  on nar_import_upload_sessions (expires_at);

create table if not exists nar_import_upload_chunks (
  session_id uuid not null references nar_import_upload_sessions(id) on delete cascade,
  chunk_index integer not null check (chunk_index >= 0 and chunk_index < 64),
  bytes bytea not null,
  byte_length integer not null check (byte_length > 0 and byte_length <= 2097152),
  created_at timestamptz not null default now(),
  primary key (session_id, chunk_index),
  check (octet_length(bytes) = byte_length)
);

revoke all on document_upload_chunks, nar_import_upload_sessions, nar_import_upload_chunks
  from public;
INSERT INTO public.schema_migrations(id) VALUES ('0099_chunked_upload_staging.sql');
-- M6/M7: Stripe test-mode checkout follow-through.
--
-- M6. Superseding a Stripe Checkout Session locally (a manual FPS payment, a
-- credit note, a void or a changed balance) left the hosted session payable at
-- Stripe, so a client could pay twice. A superseded Stripe session is now marked
-- for provider expiry; the application calls Stripe's expire endpoint after the
-- local transaction commits and records the outcome here. 'failed' stays
-- visible to Admins until a later attempt succeeds. 'paid' is terminal: Stripe
-- took the payment before the expiry landed, and that payment has been recorded
-- for review, so there is nothing left to expire.
alter table commercial_checkout_sessions
  add column provider_expiry_state text,
  add column provider_expiry_error text,
  add column provider_expiry_attempted_at timestamptz;

alter table commercial_checkout_sessions
  add constraint commercial_checkout_sessions_provider_expiry_check check (
    (provider_expiry_state is null and provider_expiry_error is null)
    or (
      provider = 'stripe'
      and provider_expiry_state in ('pending','expired','failed','paid')
      and (provider_expiry_error is null or char_length(provider_expiry_error) between 1 and 200)
      and (provider_expiry_state = 'failed' or provider_expiry_error is null)
    )
  );

create index commercial_checkout_provider_expiry_idx
  on commercial_checkout_sessions (workspace_id, provider_expiry_state)
  where provider_expiry_state in ('pending','failed');

-- M7. Refunds and chargebacks used to raise a review exception only, and the
-- invoice kept reading as settled. The ledger now subtracts reversed money.
-- Stripe's charge.refunded carries the CUMULATIVE amount_refunded, so a row per
-- provider object (charge or dispute) keeps the largest amount seen; replays and
-- later partial refunds never double count. Integer cents only.
create table commercial_checkout_reversals (
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  session_id uuid not null,
  foreign key (workspace_id, session_id) references commercial_checkout_sessions(workspace_id, id) on delete restrict,
  kind text not null check (kind in ('refund','chargeback')),
  provider_reference text not null check (char_length(provider_reference) between 1 and 200),
  reversed_cents bigint not null check (reversed_cents between 1 and 1000000000000),
  first_receipt_id uuid not null,
  foreign key (workspace_id, first_receipt_id) references commercial_checkout_receipts(workspace_id, id) on delete restrict,
  created_at timestamptz not null,
  updated_at timestamptz not null,
  primary key (workspace_id, session_id, kind, provider_reference)
);

revoke all on commercial_checkout_reversals from public;
INSERT INTO public.schema_migrations(id) VALUES ('0100_checkout_expiry_and_reversals.sql');
set local lock_timeout = '5s';

-- Addresses the email provider told us not to write to again: a permanent
-- bounce, a spam complaint, or Resend's own suppression list. Written by the
-- Resend webhook (/api/webhooks/resend) for mail this application sent, and read
-- by the notification outbox before every claim. The pilot live-email ledger
-- (0094) keeps its own, separate suppressions; the outbox honours both.
--
-- `email` always comes from our own outbox row, never from the webhook payload.
-- It is stored trimmed and lower-cased so one address is one row. 0094's
-- '.invalid' refusal is left out on purpose: refusing the row would only make
-- the provider redeliver the same event until it gives up.
create table notification_email_suppressions (
  email text primary key check (
    email = lower(btrim(email))
    and char_length(email) <= 254
    and email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  reason text not null check (reason in ('bounce', 'complaint', 'provider_suppressed')),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  provider_message_id text not null check (char_length(provider_message_id) between 1 and 200),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);

revoke all on notification_email_suppressions from public;

-- Every event is matched to the outbox by provider message id, and a Resend
-- account shared with other products sends many ids that are not ours.
create index notification_outbox_email_message_idx
  on notification_outbox (provider_message_id)
  where channel = 'email' and provider_message_id is not null;
INSERT INTO public.schema_migrations(id) VALUES ('0101_notification_email_suppressions.sql');
set local lock_timeout = '5s';

-- A dispute the firm wins gives the money back. 0100 subtracts a chargeback from
-- the invoice when `charge.dispute.created` arrives, and nothing ever added it
-- back, so a won dispute left a paid invoice reading as unpaid.
--
-- `restored_at` marks the chargeback as undone. The row is kept as the record
-- that the dispute happened, and every balance ignores it from then on. It is
-- set once and never cleared. Refunds are never restored.
alter table commercial_checkout_reversals add column restored_at timestamptz;

alter table commercial_checkout_reversals
  add constraint commercial_checkout_reversals_restored_check check (
    restored_at is null or kind = 'chargeback'
  );

alter table commercial_checkout_receipts
  drop constraint commercial_checkout_receipts_event_kind_check;
alter table commercial_checkout_receipts
  add constraint commercial_checkout_receipts_event_kind_check check (
    event_kind in (
      'payment.succeeded','payment.failed','refund.succeeded','chargeback','chargeback.won'
    )
  );

alter table commercial_checkout_exceptions
  drop constraint commercial_checkout_exceptions_reason_check;
alter table commercial_checkout_exceptions
  add constraint commercial_checkout_exceptions_reason_check check (
    reason in (
      'workspace','account','session','invoice','currency','amount','chronology','stale',
      'ordering','balance','failed','refund','chargeback','conflict','chargeback_won'
    )
  );
INSERT INTO public.schema_migrations(id) VALUES ('0102_dispute_won_restores_balance.sql');
set local lock_timeout = '5s';

-- A refund or chargeback makes part of a paid invoice payable again, but the
-- settled session kept the invoice's only checkout slot, so that balance could
-- never be collected through checkout.
--
-- Only an unfinished session holds the slot now. A paid invoice still cannot
-- start another one: the start command locks the invoice and refuses a zero
-- balance. Settled sessions stay as they are, as the payment history.
drop index commercial_checkout_active_uidx;
create unique index commercial_checkout_active_uidx
  on commercial_checkout_sessions (workspace_id, invoice_id)
  where status in ('creating','open');
INSERT INTO public.schema_migrations(id) VALUES ('0103_checkout_after_reversal.sql');
DO $post$
DECLARE
  app oid := (SELECT oid FROM pg_roles WHERE rolname::text=current_setting('kossilon.expected_app_role',true) AND rolcanlogin);
  company_owner oid := (SELECT relowner FROM pg_class WHERE oid='public.companies'::regclass);
  new_table text;
  n bigint;
BEGIN
  IF NOT ((SELECT count(*) FROM public.schema_migrations) = 87
     AND (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex') FROM public.schema_migrations) = '36bd7745ae6303321dc7088f87383be157c2725c81c826300056c91e8ea1733f')
  THEN RAISE EXCEPTION '0098-0103: ledger mismatch'; END IF;
  IF NOT ((SELECT count(*) FROM public.schema_release_receipts) = 1
     AND EXISTS (SELECT FROM public.schema_release_receipts WHERE id='kossilon-historical-release-20261002'
          AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     AND EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.notification_outbox'::regclass AND attname='dispatch_started_attempt'
          AND atttypid='integer'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     AND EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.notification_outbox_dispatch_marker_idx')
          AND indrelid='public.notification_outbox'::regclass AND indisvalid AND indisready AND indisunique = false)
     AND NOT EXISTS (
       SELECT FROM (VALUES
         ('public.notification_outbox','notification_outbox_service_subscription_period',5,'public.record_service_subscription_reminder_period()'),
         ('public.service_subscription_reminder_periods','service_subscription_reminder_period_mirror',5,'public.mirror_service_subscription_reminder_event()'),
         ('public.companies','guard_company_reminders',19,'public.guard_company_reminders()'),
         ('public.company_contacts','pause_after_primary_change',29,'public.pause_after_primary_change()')
       ) required(rel,name,kind,fn)
       WHERE NOT EXISTS (SELECT FROM pg_trigger t
         WHERE t.tgrelid=to_regclass(required.rel) AND t.tgname=required.name AND t.tgtype=required.kind
           AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgfoid=to_regprocedure(required.fn))
     ))
  THEN RAISE EXCEPTION '0098-0103: receipt, dispatch marker or prior safeguards differ'; END IF;
  IF (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.annual_return_cases) <> 3
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status <> 'cancelled'
          OR dispatch_started_attempt IS NOT NULL OR attempt_count <> 0 OR sent_at IS NOT NULL)
  THEN RAISE EXCEPTION '0098-0103: paused pilot baseline changed'; END IF;
  IF encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.companies t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.company_contacts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.notification_outbox t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_cases t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscriptions t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.timeline_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.users t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.teams t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_release_receipts t)
  )::text, 'UTF8')), 'hex') IS DISTINCT FROM current_setting('kossilon.h98_before', true)
  THEN RAISE EXCEPTION '0098-0103: protected data changed'; END IF;
  SELECT count(*) INTO n FROM public.work_items WHERE case_type='annual_return' AND status IN ('open','in_progress','blocked');
  IF n::text IS DISTINCT FROM current_setting('kossilon.h98_active_cases', true)
  THEN RAISE EXCEPTION '0098-0103: active work items differ'; END IF;
  FOREACH new_table IN ARRAY ARRAY['document_upload_chunks','nar_import_upload_sessions','nar_import_upload_chunks','commercial_checkout_reversals','notification_email_suppressions']
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', new_table) INTO n;
    IF n <> 0 THEN RAISE EXCEPTION '0098-0103: new table is not empty'; END IF;
    IF (SELECT relowner FROM pg_class WHERE oid=('public.' || new_table)::regclass) <> company_owner
       OR NOT has_table_privilege(app, ('public.' || new_table)::regclass, 'SELECT')
       OR NOT has_table_privilege(app, ('public.' || new_table)::regclass, 'INSERT')
       OR EXISTS (SELECT FROM pg_class c, LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         WHERE c.oid=('public.' || new_table)::regclass AND (a.grantee=0 OR a.grantee NOT IN (c.relowner, app)))
    THEN RAISE EXCEPTION '0098-0103: new table owner or privileges differ'; END IF;
  END LOOP;
  IF to_regclass('public.commercial_checkout_active_uidx') IS NULL
     OR (SELECT pg_get_expr(indpred, indrelid) FROM pg_index WHERE indexrelid=to_regclass('public.commercial_checkout_active_uidx')) LIKE '%settled%'
     OR to_regclass('public.notification_outbox_email_message_idx') IS NULL
     OR (SELECT count(*) FROM pg_attribute WHERE NOT attisdropped AND (
          (attrelid='public.commercial_checkout_sessions'::regclass AND attname IN ('provider_expiry_state','provider_expiry_error','provider_expiry_attempted_at'))
          OR (attrelid='public.commercial_checkout_reversals'::regclass AND attname='restored_at'))) <> 4
  THEN RAISE EXCEPTION '0098-0103: checkout layout differs'; END IF;
END
$post$;
COMMIT;
