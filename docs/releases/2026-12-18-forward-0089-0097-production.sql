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
  THEN RAISE EXCEPTION '0089-0097: unexpected target or missing branch binding'; END IF;
END
$target$;
DO $admission$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0089-0097: migration lock busy'; END IF;
  IF NOT has_schema_privilege(current_user, 'public', 'CREATE')
  THEN RAISE EXCEPTION '0089-0097: executing role cannot create in public'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles r
      WHERE r.rolname::text=current_setting('kossilon.expected_app_role',true) AND r.rolcanlogin
        AND has_schema_privilege(r.oid,'public','USAGE')
        AND has_table_privilege(r.oid,'public.schema_migrations','SELECT')
        AND has_table_privilege(r.oid,'public.companies','SELECT')
        AND has_table_privilege(r.oid,'public.annual_return_cases','SELECT')
        AND has_table_privilege(r.oid,'public.staff_profiles','SELECT'))
  THEN RAISE EXCEPTION '0089-0097: missing or ineligible application role'; END IF;
END
$admission$;
LOCK TABLE public.companies, public.company_contacts, public.notification_outbox, public.annual_return_cases, public.service_subscriptions, public.timeline_events, public.users, public.teams, public.schema_release_receipts IN SHARE ROW EXCLUSIVE MODE;
DO $pre$
BEGIN
  IF NOT ((SELECT count(*) FROM public.schema_migrations) = 72
     AND (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex') FROM public.schema_migrations) = '842d810fce8322d81d42ae68a0466751aebaae020734178be67ad18431907498')
  THEN RAISE EXCEPTION '0089-0097: incorrect starting ledger'; END IF;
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
  THEN RAISE EXCEPTION '0089-0097: receipt, dispatch marker or prior safeguards differ'; END IF;
  IF (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.annual_return_cases) <> 3
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status <> 'cancelled'
          OR dispatch_started_attempt IS NOT NULL OR attempt_count <> 0 OR sent_at IS NOT NULL)
  THEN RAISE EXCEPTION '0089-0097: paused pilot baseline changed'; END IF;
  IF EXISTS (SELECT FROM (VALUES ('trust_workspace'),('trust_recovery_receipts'),('trust_tenant_events'),('trust_review_resolutions'),('portfolio_import_batches'),('client_response_requests'),('pilot_scorecard'),('pilot_scorecard_audit'),('pilot_activation_approvals'),('pilot_email_simulations'),('staff_identity_invitations'),('pilot_live_email_approvals'),('pilot_live_email_messages'),('pilot_live_email_events'),('pilot_live_email_suppressions'),('commercial_subscriptions'),('commercial_subscription_events'),('commercial_invoices'),('commercial_payment_records'),('commercial_credit_notes'),('commercial_collection_events'),('commercial_usage_snapshots'),('commercial_checkout_sessions'),('commercial_checkout_receipts'),('commercial_checkout_exceptions')) AS candidate(name)
        WHERE to_regclass('public.' || name) IS NOT NULL)
     OR to_regprocedure('public.protect_held_outbox()') IS NOT NULL
     OR EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.notification_outbox'::regclass AND t.tgname='protect_held_outbox')
  THEN RAISE EXCEPTION '0089-0097: target object already exists'; END IF;
  PERFORM set_config('kossilon.h4f_before', encode(sha256(convert_to(jsonb_build_array(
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
END
$pre$;
-- One database per firm. Enrollment is a separate, owner-reviewed operation.
-- An empty table leaves existing workspaces and their retention schedules alone.
create table trust_workspace (
  singleton boolean primary key default true check (singleton),
  id uuid not null unique,
  scope_sha256 text not null unique check (scope_sha256 ~ '^[0-9a-f]{64}$'),
  capture_hours integer not null check (capture_hours between 1 and 8760),
  restore_hours integer not null check (restore_hours between 1 and 8760),
  retention_hold boolean not null default false,
  retain_until timestamptz
);

create table trust_recovery_receipts (
  id uuid primary key,
  scope_sha256 text not null references trust_workspace(scope_sha256),
  kind text not null check (kind in ('capture','capture-failed','restore')),
  observed_at timestamptz not null,
  received_at timestamptz not null default clock_timestamp(),
  capture_id uuid references trust_recovery_receipts(id),
  archive_sha256 text check (archive_sha256 ~ '^[0-9a-f]{64}$'),
  archive_bytes bigint check (archive_bytes > 0),
  database_sha256 text check (database_sha256 ~ '^[0-9a-f]{64}$'),
  storage_sha256 text check (storage_sha256 ~ '^[0-9a-f]{64}$'),
  object_count bigint check (object_count >= 0),
  check ((kind='restore') = (capture_id is not null)),
  check ((kind='capture') = (archive_bytes is not null)),
  check ((kind='capture-failed') = (archive_sha256 is null)),
  check (kind<>'capture' or (database_sha256 is not null and storage_sha256 is not null and object_count is not null)),
  check ((storage_sha256 is null) = (object_count is null))
);
create index trust_recovery_latest_idx on trust_recovery_receipts(scope_sha256,kind,observed_at desc);
create unique index trust_capture_archive_idx on trust_recovery_receipts(scope_sha256,archive_sha256)
  where kind='capture';

create table trust_tenant_events (
  seq bigint generated always as identity primary key,
  previous_seq bigint not null unique check (previous_seq >= 0),
  scope_sha256 text not null references trust_workspace(scope_sha256),
  actor_id uuid not null references users(id),
  action text not null check (action in ('export','hold','retention-review','offboard')),
  inventory_sha256 text not null check (inventory_sha256 ~ '^[0-9a-f]{64}$'),
  review_sha256 text not null unique check (review_sha256 ~ '^[0-9a-f]{64}$'),
  export_sha256 text check (export_sha256 ~ '^[0-9a-f]{64}$'),
  blockers text[] not null,
  recorded_at timestamptz not null default clock_timestamp(),
  check ((action='export') = (export_sha256 is not null))
);
-- Owner-only acknowledgement of a separate decision. Never release a hold here.
create table trust_review_resolutions (
  request_seq bigint primary key references trust_tenant_events(seq),
  decision_sha256 text not null check (decision_sha256 ~ '^[0-9a-f]{64}$'),
  recorded_by text not null default current_user,
  recorded_at timestamptz not null default clock_timestamp()
);
revoke all on trust_workspace, trust_recovery_receipts, trust_tenant_events, trust_review_resolutions from public;

-- Serialize the existing expiry sweep against a hold. No sweep is scheduled here.
create function protect_held_outbox() returns trigger language plpgsql
  security definer set search_path = pg_catalog as $$
declare preserve boolean;
begin
  select retention_hold or retain_until > clock_timestamp() into preserve
    from public.trust_workspace where singleton for share;
  if preserve then return null; end if;
  return new;
end $$;
revoke all on function protect_held_outbox() from public;
create trigger protect_held_outbox before update of redacted_at on notification_outbox
  for each row when (old.redacted_at is null and new.redacted_at is not null)
  execute function protect_held_outbox();
INSERT INTO public.schema_migrations(id) VALUES ('0089_tenant_trust.sql');
set local lock_timeout = '5s';
create table portfolio_import_batches (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null references users(id) on delete restrict,
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  row_count integer not null check (row_count between 1 and 500),
  companies_created integer not null check (companies_created >= 0),
  filings_created integer not null check (filings_created >= 0),
  created_at timestamptz not null default clock_timestamp()
);
revoke all on portfolio_import_batches from public;
INSERT INTO public.schema_migrations(id) VALUES ('0090_guided_firm_migration.sql');
set local lock_timeout = '5s';
create table client_response_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  kind text not null check (kind in ('details_confirmation','deadline_acknowledgement')),
  title text not null check (length(btrim(title)) between 1 and 180),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 4096),
  status text not null default 'open' check (status in ('open','submitted','revoked')),
  expires_at timestamptz not null,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  submitted_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete restrict,
  response_name text check (response_name is null or length(btrim(response_name)) between 1 and 120),
  response_choice text check (response_choice is null or response_choice in ('confirmed','correction','acknowledged','delayed')),
  response_note text check (response_note is null or length(btrim(response_note)) <= 1000),
  check (
    (status = 'open' and submitted_at is null and revoked_at is null and revoked_by is null
      and response_name is null and response_choice is null and response_note is null)
    or
    (status = 'submitted' and submitted_at is not null and revoked_at is null and revoked_by is null
      and response_name is not null and response_choice is not null)
    or
    (status = 'revoked' and revoked_at is not null and revoked_by is not null
      and submitted_at is null and response_name is null and response_choice is null and response_note is null)
  ),
  check (response_choice is null or kind = 'details_confirmation' and response_choice in ('confirmed','correction')
    or kind = 'deadline_acknowledgement' and response_choice in ('acknowledged','delayed')),
  check (response_choice is null or response_choice in ('confirmed','acknowledged') or length(btrim(coalesce(response_note,''))) >= 2)
);
create index client_response_requests_company_idx on client_response_requests(company_id,created_at desc);
create index client_response_requests_open_idx on client_response_requests(expires_at) where status='open';
revoke all on client_response_requests from public;
INSERT INTO public.schema_migrations(id) VALUES ('0091_client_response_requests.sql');
set local lock_timeout = '5s';
create table pilot_scorecard (
  singleton boolean primary key default true check (singleton),
  id uuid not null unique default gen_random_uuid(),
  firm_label text not null check (length(btrim(firm_label)) between 1 and 120),
  onboarding_actual_minutes integer check (onboarding_actual_minutes > 0),
  onboarding_target_minutes integer not null default 480 check (onboarding_target_minutes > 0),
  baseline_minutes_per_filing numeric(8,2) check (baseline_minutes_per_filing > 0),
  actual_minutes_per_filing numeric(8,2) check (actual_minutes_per_filing > 0),
  target_reduction_percent integer not null default 30 check (target_reduction_percent between 0 and 100),
  baseline_response_hours numeric(8,2) check (baseline_response_hours > 0),
  target_response_hours numeric(8,2) check (target_response_hours > 0),
  handover_verified boolean not null default false,
  recovery_verified boolean not null default false,
  operator_unauthorized_sends integer not null default 0 check (operator_unauthorized_sends >= 0),
  willingness text not null default 'unknown' check (willingness in ('unknown','positive','negative')),
  willingness_note text,
  revision integer not null default 1 check (revision > 0),
  updated_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  check (
    (willingness = 'unknown' and willingness_note is null)
    or (willingness in ('positive','negative') and length(btrim(coalesce(willingness_note,''))) between 2 and 500)
  )
);
create table pilot_scorecard_audit (
  seq bigint generated always as identity primary key,
  scorecard_id uuid not null references pilot_scorecard(id) on delete cascade,
  revision integer not null check (revision > 0),
  actor_id uuid not null references users(id) on delete restrict,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  recorded_at timestamptz not null default clock_timestamp(),
  unique (scorecard_id, revision)
);
revoke all on pilot_scorecard, pilot_scorecard_audit from public;
INSERT INTO public.schema_migrations(id) VALUES ('0092_pilot_scorecard.sql');
set local lock_timeout = '5s';

-- Operator approval bound to one enrolled workspace, environment, capability and
-- non-secret provider fingerprint. No credential or message body belongs here.
create table pilot_activation_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  scope_sha256 text not null check (scope_sha256 ~ '^[a-f0-9]{64}$'),
  capability text not null check (capability in ('email_delivery')),
  max_stage text not null check (max_stage in ('simulated','isolated_provider','pilot_recipients')),
  environment text not null check (environment = 'preview'),
  provider_fingerprint text not null check (provider_fingerprint ~ '^[a-f0-9]{64}$'),
  allowed_recipients text[] not null default '{}'::text[],
  approved_by uuid not null references users(id) on delete restrict,
  owner_user_id uuid not null references users(id) on delete restrict,
  approver_revision integer not null check (approver_revision > 0),
  owner_revision integer not null check (owner_revision > 0),
  approved_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete restrict,
  revoke_reason text,
  constraint pilot_approval_people_distinct check (approved_by <> owner_user_id),
  constraint pilot_approval_time check (expires_at > approved_at and expires_at <= approved_at + interval '24 hours'),
  constraint pilot_approval_recipient_count check (cardinality(allowed_recipients) between 0 and 5),
  constraint pilot_approval_recipients_not_null check (array_position(allowed_recipients, null) is null),
  constraint pilot_approval_mock_scope check (
    (max_stage = 'simulated') = (cardinality(allowed_recipients) = 0)
  ),
  constraint pilot_approval_revocation_agrees check (
    (revoked_at is null and revoked_by is null and revoke_reason is null)
    or (
      revoked_at is not null
      and revoked_by is not null
      and length(btrim(coalesce(revoke_reason, ''))) between 3 and 500
    )
  )
);
create index pilot_activation_latest_idx
  on pilot_activation_approvals (workspace_id, capability, approved_at desc, id desc);
create unique index pilot_activation_open_idx
  on pilot_activation_approvals (workspace_id, capability) where revoked_at is null;

-- An append-only application history. No recipient address or message body.
create table pilot_email_simulations (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null references pilot_activation_approvals(id) on delete restrict,
  actor_user_id uuid not null references users(id) on delete restrict,
  stage text not null check (stage in ('simulated','isolated_provider','pilot_recipients')),
  simulated_count integer not null check (simulated_count between 1 and 5),
  created_at timestamptz not null default clock_timestamp()
);
create index pilot_simulations_approval_idx on pilot_email_simulations(approval_id, created_at desc);

-- One-time invitation of a test staff identity. Only a SHA-256 token hash is
-- stored. Acceptance binds an already verified Neon Auth identity; this table
-- never stores provider passwords or raw invitation links.
create table staff_identity_invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  scope_sha256 text not null check (scope_sha256 ~ '^[a-f0-9]{64}$'),
  email text not null check (
    char_length(email) <= 254
    and email ~* '^[^[:space:]@]+@[^[:space:]@]+\.invalid$'
  ),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 120),
  role text not null check (role in ('Admin','Manager','Staff')),
  team_id uuid references teams(id) on delete restrict,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  delivery_mode text not null default 'simulated' check (delivery_mode in ('simulated')),
  invited_by uuid not null references users(id) on delete restrict,
  inviter_revision integer not null check (inviter_revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_user_id uuid references users(id) on delete restrict,
  accepted_auth_user_id text,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete restrict,
  constraint staff_invitation_time check (expires_at > created_at and expires_at <= created_at + interval '72 hours'),
  constraint staff_invitation_team check (role = 'Admin' or team_id is not null),
  constraint staff_invitation_acceptance_agrees check (
    (
      accepted_at is null
      and accepted_user_id is null
      and accepted_auth_user_id is null
    )
    or (
      accepted_at is not null
      and accepted_user_id is not null
      and length(btrim(coalesce(accepted_auth_user_id, ''))) > 0
      and revoked_at is null
      and revoked_by is null
    )
  ),
  constraint staff_invitation_revocation_agrees check (
    (revoked_at is null and revoked_by is null)
    or (revoked_at is not null and revoked_by is not null and accepted_at is null)
  )
);
create unique index staff_invitation_open_email_uidx
  on staff_identity_invitations (lower(email))
  where accepted_at is null and revoked_at is null;
create index staff_invitation_created_idx
  on staff_identity_invitations (created_at desc, id desc);

revoke all on pilot_activation_approvals, pilot_email_simulations, staff_identity_invitations from public;
INSERT INTO public.schema_migrations(id) VALUES ('0093_pilot_activation_controls.sql');
set local lock_timeout = '5s';

-- G2: one internal live-email readiness approval. This lane is separate from
-- customer notifications, company reminders, contacts and Neon Auth messages.
create table pilot_live_email_approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  scope_sha256 text not null check (scope_sha256 ~ '^[a-f0-9]{64}$'),
  provider text not null check (provider = 'resend'),
  environment text not null check (environment = 'preview'),
  from_address text not null check (
    char_length(from_address) <= 254
    and from_address ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and from_address !~* '\.invalid$'
  ),
  provider_fingerprint text not null check (provider_fingerprint ~ '^[a-f0-9]{64}$'),
  recipient text not null check (
    char_length(recipient) <= 254
    and recipient ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and recipient !~* '\.invalid$'
  ),
  approved_by uuid not null references users(id) on delete restrict,
  owner_user_id uuid not null references users(id) on delete restrict,
  approver_revision integer not null check (approver_revision > 0),
  owner_revision integer not null check (owner_revision > 0),
  approved_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null,
  consumed_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references users(id) on delete restrict,
  revoke_reason text,
  constraint pilot_live_approval_people_distinct check (approved_by <> owner_user_id),
  constraint pilot_live_approval_time check (
    expires_at > approved_at
    and expires_at <= approved_at + interval '24 hours'
    and (consumed_at is null or consumed_at between approved_at and expires_at)
  ),
  constraint pilot_live_approval_revocation_agrees check (
    (revoked_at is null and revoked_by is null and revoke_reason is null)
    or (
      revoked_at is not null
      and revoked_by is not null
      and length(btrim(coalesce(revoke_reason, ''))) between 3 and 500
    )
  )
);
create index pilot_live_approval_latest_idx
  on pilot_live_email_approvals (workspace_id, approved_at desc, id desc);
create unique index pilot_live_approval_open_idx
  on pilot_live_email_approvals (workspace_id)
  where revoked_at is null and consumed_at is null;

-- One provider attempt at most per approval. `sending` is durable before the
-- network call. An interrupted attempt is never automatically sent again.
create table pilot_live_email_messages (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null unique references pilot_live_email_approvals(id) on delete restrict,
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  scope_sha256 text not null check (scope_sha256 ~ '^[a-f0-9]{64}$'),
  provider text not null check (provider = 'resend'),
  from_address text not null check (
    char_length(from_address) <= 254
    and from_address ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and from_address !~* '\.invalid$'
  ),
  recipient text not null check (
    char_length(recipient) <= 254
    and recipient ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and recipient !~* '\.invalid$'
  ),
  template text not null check (template = 'internal_readiness_v1'),
  idempotency_key text not null unique check (char_length(idempotency_key) between 20 and 200),
  status text not null check (
    status in (
      'sending', 'accepted', 'delivered', 'bounced', 'complained',
      'suppressed', 'failed', 'uncertain', 'cancelled'
    )
  ),
  provider_message_id text unique check (
    provider_message_id is null
    or char_length(provider_message_id) between 1 and 200
  ),
  error_code text check (
    error_code is null or error_code ~ '^[a-z0-9_]{1,80}$'
  ),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  accepted_at timestamptz,
  delivered_at timestamptz,
  terminal_at timestamptz,
  constraint pilot_live_message_accepted_receipt check (
    status in ('sending', 'uncertain', 'cancelled', 'failed')
    or provider_message_id is not null
  )
);
create index pilot_live_messages_latest_idx
  on pilot_live_email_messages (workspace_id, created_at desc, id desc);
create index pilot_live_messages_quota_idx
  on pilot_live_email_messages (workspace_id, created_at desc);

-- Append-only provider status evidence. No recipient, body, headers or raw
-- provider response is stored here.
create table pilot_live_email_events (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references pilot_live_email_messages(id) on delete restrict,
  event_type text not null check (
    event_type in ('accepted', 'delivered', 'bounced', 'complained', 'suppressed', 'failed')
  ),
  provider_event_id text not null unique check (char_length(provider_event_id) between 1 and 200),
  occurred_at timestamptz not null default clock_timestamp()
);
create index pilot_live_events_message_idx
  on pilot_live_email_events (message_id, occurred_at desc, id desc);

-- Bounced, complained or provider-suppressed internal addresses cannot receive
-- another readiness test until an operator reviews retention and removes them.
create table pilot_live_email_suppressions (
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  scope_sha256 text not null check (scope_sha256 ~ '^[a-f0-9]{64}$'),
  email text not null check (
    char_length(email) <= 254
    and email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    and email !~* '\.invalid$'
  ),
  reason text not null check (reason in ('bounce', 'complaint', 'provider_suppressed')),
  provider_event_id text not null check (char_length(provider_event_id) between 1 and 200),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  primary key (workspace_id, email)
);

revoke all on pilot_live_email_approvals, pilot_live_email_messages, pilot_live_email_events, pilot_live_email_suppressions from public;
INSERT INTO public.schema_migrations(id) VALUES ('0094_pilot_live_email_readiness.sql');
set local lock_timeout = '5s';

-- Phase H: per-firm commercial control plane. Observe-only for entitlements;
-- no row in these tables sends email, changes a company, or enforces a limit.
create table commercial_subscriptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references trust_workspace(id) on delete restrict,
  plan_key text not null check (plan_key in ('starter', 'professional', 'business')),
  status text not null check (
    status in ('trial', 'active', 'grace', 'read_only', 'cancelled')
  ),
  currency text not null check (currency = 'HKD'),
  monthly_price_cents bigint check (
    monthly_price_cents is null
    or (monthly_price_cents >= 0 and monthly_price_cents <= 1000000000)
  ),
  trial_ends_at timestamptz,
  grace_ends_at timestamptz,
  active_companies_limit integer,
  staff_seats_limit integer,
  storage_bytes_limit bigint,
  monthly_scans_limit integer,
  monthly_outbound_limit integer,
  revision integer not null default 1 check (revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint commercial_subscription_stage_dates check (
    (status = 'trial' and trial_ends_at is not null and grace_ends_at is null)
    or (status = 'grace' and trial_ends_at is null and grace_ends_at is not null)
    or (
      status in ('active', 'read_only', 'cancelled')
      and trial_ends_at is null
      and grace_ends_at is null
    )
  ),
  constraint commercial_subscription_limits check (
    (active_companies_limit is null or (active_companies_limit > 0 and active_companies_limit <= 1000000))
    and (staff_seats_limit is null or (staff_seats_limit > 0 and staff_seats_limit <= 100000))
    and (storage_bytes_limit is null or (storage_bytes_limit > 0 and storage_bytes_limit <= 1099511627776))
    and (monthly_scans_limit is null or (monthly_scans_limit > 0 and monthly_scans_limit <= 100000000))
    and (monthly_outbound_limit is null or (monthly_outbound_limit > 0 and monthly_outbound_limit <= 100000000))
  )
);

create table commercial_subscription_events (
  seq bigint generated always as identity primary key,
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  subscription_id uuid not null references commercial_subscriptions(id) on delete restrict,
  event_type text not null check (
    event_type in ('initialized', 'plan-changed', 'status-changed', 'limits-overridden', 'price-updated')
  ),
  actor_user_id uuid not null references users(id) on delete restrict,
  reason text not null check (char_length(btrim(reason)) between 3 and 300),
  before_state jsonb not null check (jsonb_typeof(before_state) = 'object'),
  after_state jsonb not null check (jsonb_typeof(after_state) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);
create index commercial_subscription_events_workspace_idx
  on commercial_subscription_events (workspace_id, seq desc);

create table commercial_invoices (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  idempotency_key uuid not null unique,
  invoice_number text not null unique check (invoice_number ~ '^INV-[0-9]{8}-[A-F0-9]{8}$'),
  plan_key text not null check (plan_key in ('starter', 'professional', 'business')),
  currency text not null check (currency = 'HKD'),
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 1000000000000),
  description text not null check (char_length(btrim(description)) between 3 and 240),
  due_date date not null,
  period_start date,
  period_end date,
  voided_at timestamptz,
  voided_by uuid references users(id) on delete restrict,
  void_reason text,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp(),
  constraint commercial_invoice_period check (
    (period_start is null and period_end is null)
    or (period_start is not null and period_end is not null and period_end >= period_start)
  ),
  constraint commercial_invoice_void_agrees check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (
      voided_at is not null
      and voided_by is not null
      and char_length(btrim(coalesce(void_reason, ''))) between 3 and 300
    )
  )
);
create index commercial_invoices_workspace_idx
  on commercial_invoices (workspace_id, created_at desc, id desc);

create table commercial_payment_records (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  invoice_id uuid not null references commercial_invoices(id) on delete restrict,
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 1000000000000),
  currency text not null check (currency = 'HKD'),
  method text not null check (method in ('fps', 'bank_transfer', 'cheque', 'other')),
  reference text not null check (char_length(btrim(reference)) between 3 and 120),
  received_on date not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  submitted_by uuid not null references users(id) on delete restrict,
  submitted_at timestamptz not null default clock_timestamp(),
  reviewed_by uuid references users(id) on delete restrict,
  reviewed_at timestamptz,
  review_reason text,
  constraint commercial_payment_review_agrees check (
    (status = 'pending' and reviewed_by is null and reviewed_at is null and review_reason is null)
    or (
      status in ('approved', 'rejected')
      and reviewed_by is not null
      and reviewed_at is not null
      and char_length(btrim(coalesce(review_reason, ''))) between 3 and 300
      and reviewed_by <> submitted_by
    )
  ),
  constraint commercial_payment_reference_uidx unique (workspace_id, method, reference)
);
create index commercial_payment_records_invoice_idx
  on commercial_payment_records (invoice_id, submitted_at desc, id desc);

create table commercial_credit_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  invoice_id uuid not null references commercial_invoices(id) on delete restrict,
  idempotency_key uuid not null unique,
  amount_cents bigint not null check (amount_cents > 0 and amount_cents <= 1000000000000),
  currency text not null check (currency = 'HKD'),
  reason text not null check (char_length(btrim(reason)) between 3 and 300),
  issued_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default clock_timestamp()
);
create index commercial_credit_notes_invoice_idx
  on commercial_credit_notes (invoice_id, created_at desc, id desc);

create table commercial_collection_events (
  seq bigint generated always as identity primary key,
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  invoice_id uuid not null references commercial_invoices(id) on delete restrict,
  payment_id uuid references commercial_payment_records(id) on delete restrict,
  credit_note_id uuid references commercial_credit_notes(id) on delete restrict,
  event_type text not null check (
    event_type in (
      'invoice-created', 'payment-recorded', 'payment-approved',
      'payment-rejected', 'credit-note-issued', 'invoice-voided'
    )
  ),
  actor_user_id uuid not null references users(id) on delete restrict,
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_at timestamptz not null default clock_timestamp()
);
create index commercial_collection_events_invoice_idx
  on commercial_collection_events (invoice_id, seq desc);
create index commercial_collection_events_workspace_idx
  on commercial_collection_events (workspace_id, seq desc);

create table commercial_usage_snapshots (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  period_start date not null,
  period_end date not null,
  plan_key text not null check (plan_key in ('starter', 'professional', 'business')),
  subscription_status text not null check (
    subscription_status in ('trial', 'active', 'grace', 'read_only', 'cancelled')
  ),
  currency text not null check (currency = 'HKD'),
  active_companies integer not null check (active_companies >= 0),
  active_staff integer not null check (active_staff >= 0),
  storage_bytes bigint not null check (storage_bytes >= 0),
  documents_scanned integer not null check (documents_scanned >= 0),
  outbound_messages integer not null check (outbound_messages >= 0),
  cost_model_version text not null check (char_length(btrim(cost_model_version)) between 3 and 80),
  cost_estimate_cents bigint not null check (cost_estimate_cents >= 0),
  revenue_estimate_cents bigint check (
    revenue_estimate_cents is null
    or (revenue_estimate_cents >= 0 and revenue_estimate_cents <= 1000000000)
  ),
  gross_margin_cents bigint,
  recorded_by uuid not null references users(id) on delete restrict,
  observed_at timestamptz not null default clock_timestamp(),
  unique (workspace_id, period_start),
  constraint commercial_snapshot_period check (period_end > period_start),
  constraint commercial_snapshot_margin check (
    (revenue_estimate_cents is null and gross_margin_cents is null)
    or (
      revenue_estimate_cents is not null
      and gross_margin_cents = revenue_estimate_cents - cost_estimate_cents
    )
  )
);
create index commercial_usage_snapshots_workspace_idx
  on commercial_usage_snapshots (workspace_id, period_start desc);

revoke all on commercial_subscriptions, commercial_subscription_events,
  commercial_invoices, commercial_payment_records, commercial_credit_notes,
  commercial_collection_events, commercial_usage_snapshots from public;
INSERT INTO public.schema_migrations(id) VALUES ('0095_commercial_control_plane.sql');
-- Isolated mock billing. No card data, live provider, outbound work or entitlement changes.
create unique index commercial_invoice_workspace_id_uidx
  on commercial_invoices (workspace_id, id);

create table commercial_checkout_sessions (
  id uuid primary key,
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  invoice_id uuid not null,
  foreign key (workspace_id, invoice_id) references commercial_invoices(workspace_id, id) on delete restrict,
  provider text not null default 'mock' check (provider = 'mock'),
  provider_account text not null check (provider_account ~ '^mock-[a-z0-9-]{2,63}$'),
  idempotency_key uuid not null,
  amount_cents bigint not null check (amount_cents between 1 and 1000000000000),
  currency text not null check (currency = 'HKD'),
  status text not null default 'open' check (status in ('open','settled','failed','expired','superseded')),
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null,
  expires_at timestamptz not null check (expires_at > created_at),
  closed_at timestamptz,
  check ((status = 'open') = (closed_at is null)),
  check (closed_at is null or closed_at >= created_at),
  unique (workspace_id, idempotency_key),
  unique (workspace_id, id)
);
-- Each session covers the entire remaining balance. A settlement is terminal.
create unique index commercial_checkout_active_uidx
  on commercial_checkout_sessions (workspace_id, invoice_id) where status in ('open','settled');
create index commercial_checkout_history_idx
  on commercial_checkout_sessions (workspace_id, invoice_id, created_at desc);

-- Store only a digest and normalized evidence. A mismatched session cannot be linked by FK.
create table commercial_checkout_receipts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  provider text not null default 'mock' check (provider = 'mock'),
  event_id text not null check (char_length(event_id) between 1 and 100),
  event_kind text not null check (event_kind in ('payment.succeeded','payment.failed','refund.succeeded','chargeback')),
  body_sha256 text not null check (body_sha256 ~ '^[0-9a-f]{64}$'),
  session_id uuid,
  foreign key (workspace_id, session_id) references commercial_checkout_sessions(workspace_id, id) on delete restrict,
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  amount_cents bigint not null check (amount_cents between 1 and 1000000000000),
  occurred_at timestamptz not null,
  signed_at timestamptz not null,
  received_at timestamptz not null,
  simulated_by uuid references users(id) on delete restrict,
  disposition text not null check (disposition in ('settled','failed','review','conflict')),
  check (disposition <> 'settled' or (session_id is not null and event_kind = 'payment.succeeded' and currency = 'HKD')),
  unique (workspace_id, provider, event_id, body_sha256),
  unique (workspace_id, id)
);
create unique index commercial_checkout_first_receipt_uidx
  on commercial_checkout_receipts (workspace_id, provider, event_id) where disposition <> 'conflict';
create unique index commercial_checkout_settled_session_uidx
  on commercial_checkout_receipts (workspace_id, session_id) where disposition = 'settled';
create index commercial_checkout_receipt_history_idx
  on commercial_checkout_receipts (workspace_id, received_at desc);

create table commercial_checkout_exceptions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references trust_workspace(id) on delete restrict,
  receipt_id uuid not null unique,
  foreign key (workspace_id, receipt_id) references commercial_checkout_receipts(workspace_id, id) on delete restrict,
  reason text not null check (reason in ('workspace','account','session','invoice','currency',
    'amount','chronology','stale','ordering','balance','failed','refund','chargeback','conflict')),
  acknowledged_by uuid references users(id) on delete restrict,
  acknowledged_at timestamptz,
  check ((acknowledged_by is null) = (acknowledged_at is null))
);
create index commercial_checkout_review_idx
  on commercial_checkout_exceptions (workspace_id, acknowledged_at nulls first);
revoke all on commercial_checkout_sessions, commercial_checkout_receipts,
  commercial_checkout_exceptions from public;
INSERT INTO public.schema_migrations(id) VALUES ('0096_mock_checkout.sql');
-- H4B.1: provider-neutral test-mode checkout foundation.
-- H4A mock rows and receipts keep their defaults. Only Stripe test-mode
-- identities are permitted. No live-mode provider data can satisfy these checks.

alter table commercial_checkout_sessions
  drop constraint commercial_checkout_sessions_provider_check,
  drop constraint commercial_checkout_sessions_provider_account_check,
  drop constraint commercial_checkout_sessions_status_check,
  drop constraint commercial_checkout_sessions_check1;

alter table commercial_checkout_sessions
  add column provider_mode text not null default 'mock',
  add column provider_session_id text,
  add column provider_payment_id text,
  add column provider_synced_at timestamptz;

alter table commercial_checkout_sessions
  add constraint commercial_checkout_sessions_provider_mode_check check (
    (
      provider = 'mock'
      and provider_mode = 'mock'
      and provider_account ~ '^mock-[a-z0-9-]{2,63}$'
    )
    or (
      provider = 'stripe'
      and provider_mode = 'test'
      and provider_account ~ '^acct_[A-Za-z0-9_]{4,}$'
    )
  ),
  add constraint commercial_checkout_sessions_status_check check (
    status in ('creating','open','settled','failed','expired','superseded')
  ),
  add constraint commercial_checkout_sessions_state_check check (
    (status in ('creating','open')) = (closed_at is null)
  ),
  add constraint commercial_checkout_sessions_provider_refs_check check (
    (
      provider = 'mock'
      and provider_session_id is null
      and provider_payment_id is null
    )
    or (
      provider = 'stripe'
      and (provider_session_id is null or provider_session_id ~ '^cs_test_[A-Za-z0-9_]+$')
      and (provider_payment_id is null or provider_payment_id ~ '^pi_[A-Za-z0-9_]+$')
      and (status = 'creating' or provider_session_id is not null)
    )
  );

drop index commercial_checkout_active_uidx;
create unique index commercial_checkout_active_uidx
  on commercial_checkout_sessions (workspace_id, invoice_id)
  where status in ('creating','open','settled');
create unique index commercial_checkout_provider_session_uidx
  on commercial_checkout_sessions (workspace_id, provider, provider_session_id)
  where provider_session_id is not null;
create unique index commercial_checkout_provider_payment_uidx
  on commercial_checkout_sessions (workspace_id, provider, provider_payment_id)
  where provider_payment_id is not null;

alter table commercial_checkout_receipts
  drop constraint commercial_checkout_receipts_provider_check;

alter table commercial_checkout_receipts
  add column provider_mode text not null default 'mock',
  add column verification_method text not null default 'mock_simulation';

alter table commercial_checkout_receipts
  add constraint commercial_checkout_receipts_provider_mode_check check (
    (
      provider = 'mock'
      and provider_mode = 'mock'
      and verification_method = 'mock_simulation'
    )
    or (
      provider = 'stripe'
      and provider_mode = 'test'
      and verification_method in ('provider_signature','provider_status_lookup')
    )
  );
INSERT INTO public.schema_migrations(id) VALUES ('0097_provider_checkout.sql');
DO $post$
DECLARE
  app oid := (SELECT oid FROM pg_roles WHERE rolname::text=current_setting('kossilon.expected_app_role',true) AND rolcanlogin);
  company_owner oid := (SELECT relowner FROM pg_class WHERE oid='public.companies'::regclass);
  table_name text;
  relation_owner oid;
  rows bigint;
  function_acl_count integer;
  provider_columns text;
BEGIN
  IF NOT ((SELECT count(*) FROM public.schema_migrations) = 81
     AND (SELECT encode(sha256(convert_to(string_agg(id, E'\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex') FROM public.schema_migrations) = '598a1bbcfa348d0ea41e1ede6ca7b2ddde8c523c9a1904f662a92789ce36683b')
  THEN RAISE EXCEPTION '0089-0097: final ledger mismatch'; END IF;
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
     )) OR (SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.annual_return_cases) <> 3
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status <> 'cancelled'
          OR dispatch_started_attempt IS NOT NULL OR attempt_count <> 0 OR sent_at IS NOT NULL) OR encode(sha256(convert_to(jsonb_build_array(
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.companies t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.company_contacts t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.notification_outbox t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.annual_return_cases t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.service_subscriptions t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.timeline_events t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.users t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.teams t),
    (SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.schema_release_receipts t)
  )::text, 'UTF8')), 'hex') IS DISTINCT FROM current_setting('kossilon.h4f_before', true)
  THEN RAISE EXCEPTION '0089-0097: protected data or prior safeguards changed'; END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN ('public.trust_workspace'::regclass,'public.trust_recovery_receipts'::regclass,'public.trust_tenant_events'::regclass,'public.trust_review_resolutions'::regclass,'public.portfolio_import_batches'::regclass,'public.client_response_requests'::regclass,'public.pilot_scorecard'::regclass,'public.pilot_scorecard_audit'::regclass,'public.pilot_activation_approvals'::regclass,'public.pilot_email_simulations'::regclass,'public.staff_identity_invitations'::regclass,'public.pilot_live_email_approvals'::regclass,'public.pilot_live_email_messages'::regclass,'public.pilot_live_email_events'::regclass,'public.pilot_live_email_suppressions'::regclass,'public.commercial_subscriptions'::regclass,'public.commercial_subscription_events'::regclass,'public.commercial_invoices'::regclass,'public.commercial_payment_records'::regclass,'public.commercial_credit_notes'::regclass,'public.commercial_collection_events'::regclass,'public.commercial_usage_snapshots'::regclass,'public.commercial_checkout_sessions'::regclass,'public.commercial_checkout_receipts'::regclass,'public.commercial_checkout_exceptions'::regclass) AND relkind='r' AND relpersistence='p') <> 25
  THEN RAISE EXCEPTION '0089-0097: expected new tables missing'; END IF;
  IF (SELECT count(*) FROM pg_index i WHERE i.indrelid = ANY(ARRAY['public.trust_workspace'::regclass,'public.trust_recovery_receipts'::regclass,'public.trust_tenant_events'::regclass,'public.trust_review_resolutions'::regclass,'public.portfolio_import_batches'::regclass,'public.client_response_requests'::regclass,'public.pilot_scorecard'::regclass,'public.pilot_scorecard_audit'::regclass,'public.pilot_activation_approvals'::regclass,'public.pilot_email_simulations'::regclass,'public.staff_identity_invitations'::regclass,'public.pilot_live_email_approvals'::regclass,'public.pilot_live_email_messages'::regclass,'public.pilot_live_email_events'::regclass,'public.pilot_live_email_suppressions'::regclass,'public.commercial_subscriptions'::regclass,'public.commercial_subscription_events'::regclass,'public.commercial_invoices'::regclass,'public.commercial_payment_records'::regclass,'public.commercial_credit_notes'::regclass,'public.commercial_collection_events'::regclass,'public.commercial_usage_snapshots'::regclass,'public.commercial_checkout_sessions'::regclass,'public.commercial_checkout_receipts'::regclass,'public.commercial_checkout_exceptions'::regclass]) AND i.indisvalid AND i.indisready) <> 79
     OR EXISTS (SELECT FROM pg_index i WHERE i.indrelid = ANY(ARRAY['public.trust_workspace'::regclass,'public.trust_recovery_receipts'::regclass,'public.trust_tenant_events'::regclass,'public.trust_review_resolutions'::regclass,'public.portfolio_import_batches'::regclass,'public.client_response_requests'::regclass,'public.pilot_scorecard'::regclass,'public.pilot_scorecard_audit'::regclass,'public.pilot_activation_approvals'::regclass,'public.pilot_email_simulations'::regclass,'public.staff_identity_invitations'::regclass,'public.pilot_live_email_approvals'::regclass,'public.pilot_live_email_messages'::regclass,'public.pilot_live_email_events'::regclass,'public.pilot_live_email_suppressions'::regclass,'public.commercial_subscriptions'::regclass,'public.commercial_subscription_events'::regclass,'public.commercial_invoices'::regclass,'public.commercial_payment_records'::regclass,'public.commercial_credit_notes'::regclass,'public.commercial_collection_events'::regclass,'public.commercial_usage_snapshots'::regclass,'public.commercial_checkout_sessions'::regclass,'public.commercial_checkout_receipts'::regclass,'public.commercial_checkout_exceptions'::regclass]) AND NOT (i.indisvalid AND i.indisready))
  THEN RAISE EXCEPTION '0089-0097: unexpected new index layout'; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.protect_held_outbox()')
        AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog'])
  THEN RAISE EXCEPTION '0089-0097: held-outbox protection function differs'; END IF;
  SELECT count(*) INTO function_acl_count FROM pg_proc p,
    LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid=to_regprocedure('public.protect_held_outbox()') AND a.grantee=0;
  IF function_acl_count <> 0 OR NOT has_function_privilege(app, to_regprocedure('public.protect_held_outbox()'), 'EXECUTE')
  THEN RAISE EXCEPTION '0089-0097: protection function privileges differ'; END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.notification_outbox'::regclass
        AND t.tgname='protect_held_outbox' AND t.tgenabled='O' AND NOT t.tgisinternal
        AND t.tgfoid=to_regprocedure('public.protect_held_outbox()'))
  THEN RAISE EXCEPTION '0089-0097: held-outbox trigger missing'; END IF;
  SELECT string_agg(attname || ':' || format_type(atttypid,atttypmod) || ':' || attnotnull::text || ':' || coalesce(pg_get_expr(adbin,adrelid),'NONE'), '|' ORDER BY attname)
    INTO provider_columns
    FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid=attrelid AND adnum=attnum
    WHERE attrelid='public.commercial_checkout_sessions'::regclass
      AND attname IN ('provider_mode','provider_session_id','provider_payment_id','provider_synced_at');
  IF provider_columns IS DISTINCT FROM 'provider_mode:text:true:''mock''::text|provider_payment_id:text:false:NONE|provider_session_id:text:false:NONE|provider_synced_at:timestamp with time zone:false:NONE'
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid='public.commercial_checkout_receipts'::regclass AND attnum>0 AND NOT attisdropped
         AND attname IN ('provider_mode','verification_method') AND attnotnull
         AND pg_get_expr((SELECT adbin FROM pg_attrdef WHERE adrelid=attrelid AND adnum=attnum),attrelid) IN ('''mock''::text','''mock_simulation''::text')) <> 2
  THEN RAISE EXCEPTION '0089-0097: provider checkout columns differ'; END IF;
  FOREACH table_name IN ARRAY ARRAY['trust_workspace','trust_recovery_receipts','trust_tenant_events','trust_review_resolutions','portfolio_import_batches','client_response_requests','pilot_scorecard','pilot_scorecard_audit','pilot_activation_approvals','pilot_email_simulations','staff_identity_invitations','pilot_live_email_approvals','pilot_live_email_messages','pilot_live_email_events','pilot_live_email_suppressions','commercial_subscriptions','commercial_subscription_events','commercial_invoices','commercial_payment_records','commercial_credit_notes','commercial_collection_events','commercial_usage_snapshots','commercial_checkout_sessions','commercial_checkout_receipts','commercial_checkout_exceptions']
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO rows;
    IF rows <> 0 THEN RAISE EXCEPTION '0089-0097: new table is not empty'; END IF;
    SELECT relowner INTO relation_owner FROM pg_class WHERE oid=('public.' || table_name)::regclass;
    IF relation_owner <> company_owner OR NOT has_table_privilege(app, ('public.' || table_name)::regclass, 'SELECT')
    THEN RAISE EXCEPTION '0089-0097: new table owner or application access differs'; END IF;
    IF EXISTS (SELECT FROM pg_class c,
         LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         WHERE c.oid=('public.' || table_name)::regclass
           AND (a.grantee=0 OR a.is_grantable OR a.grantee NOT IN (c.relowner, app)))
    THEN RAISE EXCEPTION '0089-0097: unexpected new table privileges'; END IF;
  END LOOP;
END
$post$;
COMMIT;
