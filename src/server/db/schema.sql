create extension if not exists pgcrypto;

create table if not exists teams (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  manager_id uuid,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists users (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  email text not null unique,
  role text not null check (role in ('Admin', 'Manager', 'Staff')),
  team_id uuid references teams(id),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'teams_manager_id_fkey'
      and conrelid = 'teams'::regclass
  ) then
    alter table teams
      add constraint teams_manager_id_fkey
      foreign key (manager_id) references users(id)
      deferrable initially deferred;
  end if;
end
$$;

create table if not exists companies (
  id uuid primary key default gen_random_uuid(),
  company_name text not null,
  cr_number text not null unique,
  br_number text not null unique,
  incorporation_date date not null,
  annual_return_basis_date date not null,
  registered_office text not null,
  company_secretary text not null,
  status text not null default 'active' check (status in ('active', 'inactive')),
  assigned_owner_id uuid not null references users(id),
  assigned_team_id uuid not null references teams(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- from 0030: real client, or fixture data. The plan forbids sending customer
  -- reminders during fixture replay, and nothing enforced it -- the only thing
  -- stopping a seeded company being messaged was that the seed happens not to
  -- create a contact row. The dispatcher refuses a notification whose company is
  -- fixture-origin, at the last gate before the wire.
  data_origin text not null default 'client' check (data_origin in ('client', 'fixture'))
);

create table if not exists documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  case_id uuid,
  file_type text not null,
  file_name text not null,
  storage_url text not null,
  upload_source text not null check (upload_source in ('staff', 'client', 'system')),
  verification_status text not null default 'pending' check (verification_status in ('pending', 'verified', 'rejected')),
  uploaded_by uuid references users(id),
  uploaded_at timestamptz not null default now(),
  verified_by uuid references users(id),
  verified_at timestamptz
);

create table if not exists annual_return_cases (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  return_year integer not null constraint annual_return_cases_return_year_check check (return_year between 1900 and 2100),
  made_up_date date not null,
  filing_due_date date not null,
  current_status text not null check (
    current_status in (
      'Upcoming',
      'Client reminder sent',
      'Documents pending',
      'Documents received',
      'Payment pending',
      'Payment received',
      'NAR1 prepared',
      'Signature pending',
      'Ready to file',
      'Filed',
      'Completed'
    )
  ),
  risk_level text not null default 'green' check (risk_level in ('green', 'yellow', 'orange', 'red')),
  owner_id uuid not null references users(id),
  reviewer_id uuid references users(id),
  reminders_sent integer not null default 0 constraint annual_return_cases_reminders_sent_nonnegative_check check (reminders_sent >= 0),
  filing_reference text,
  confirmation_document_id uuid references documents(id),
  locked_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (company_id, return_year)
);

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'documents_case_id_fkey'
      and conrelid = 'documents'::regclass
  ) then
    alter table documents
      add constraint documents_case_id_fkey
      foreign key (case_id) references annual_return_cases(id) on delete cascade
      deferrable initially deferred;
  end if;
end
$$;

create table if not exists annual_return_checklist_items (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  item_label text not null,
  required boolean not null default true,
  status text not null default 'Missing' check (status in ('Missing', 'Received', 'Verified', 'Rejected')),
  due_date date not null,
  received_at timestamptz,
  verified_at timestamptz,
  document_id uuid references documents(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  invoice_number text not null,
  amount integer not null constraint payments_amount_positive_check check (amount > 0),
  currency text not null default 'HKD' constraint payments_currency_hkd_check check (currency = 'HKD'),
  status text not null default 'Payment pending' check (status in ('Not invoiced', 'Payment pending', 'Payment received', 'Overdue')),
  due_date date not null,
  paid_at timestamptz,
  payment_proof_document_id uuid references documents(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (case_id)
);

create table if not exists timeline_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  case_id uuid references annual_return_cases(id) on delete cascade,
  event_type text not null,
  actor_type text not null check (actor_type in ('system', 'user')),
  actor_id uuid references users(id),
  description text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists case_notes (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  author_id uuid not null references users(id),
  body text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists reminder_logs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  channel text not null default 'WhatsApp',
  template_label text not null,
  recipient_name text not null,
  recipient_phone text not null,
  draft_body text not null,
  recorded_sent_at timestamptz not null,
  staff_actor_id uuid not null references users(id),
  note text,
  created_at timestamptz not null default now()
);

create index if not exists annual_return_cases_due_idx on annual_return_cases (filing_due_date);
create index if not exists annual_return_cases_status_idx on annual_return_cases (current_status);
create index if not exists annual_return_cases_risk_idx on annual_return_cases (risk_level);
create index if not exists annual_return_cases_owner_idx on annual_return_cases (owner_id);
create index if not exists checklist_case_idx on annual_return_checklist_items (case_id);
create index if not exists timeline_case_created_idx on timeline_events (case_id, created_at desc);
create index if not exists documents_case_idx on documents (case_id);
create index if not exists documents_company_idx on documents (company_id);
create index if not exists case_notes_case_idx on case_notes (case_id);
create index if not exists reminder_logs_case_idx on reminder_logs (case_id);
create index if not exists companies_assigned_team_idx on companies (assigned_team_id);

create table if not exists staff_profiles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null unique references users(id) on delete restrict,
  auth_user_id text not null unique,
  role text not null check (role in ('Admin', 'Manager', 'Staff', 'Client')),
  team_id uuid references teams(id) on delete set null,
  capacity_points integer not null default 100 check (capacity_points >= 0),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists staff_skills (
  id uuid primary key default gen_random_uuid(),
  staff_profile_id uuid not null references staff_profiles(id) on delete restrict,
  skill_key text not null,
  proficiency integer not null default 1 check (proficiency between 1 and 5),
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (staff_profile_id, skill_key)
);

create table if not exists client_company_memberships (
  id uuid primary key default gen_random_uuid(),
  auth_user_id text not null,
  company_id uuid not null references companies(id) on delete restrict,
  role text not null default 'Client' check (role in ('Admin', 'Manager', 'Staff', 'Client')),
  active boolean not null default true,
  invited_by uuid references users(id) on delete restrict,
  invited_at timestamptz not null default now(),
  accepted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (auth_user_id, company_id)
);

create table if not exists business_calendars (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  timezone text not null default 'Asia/Hong_Kong',
  version integer not null default 1 check (version > 0),
  weekly_schedule jsonb not null,
  effective_from date not null,
  active boolean not null default true,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (name, version)
);

create table if not exists business_calendar_holidays (
  id uuid primary key default gen_random_uuid(),
  business_calendar_id uuid not null references business_calendars(id) on delete restrict,
  holiday_date date not null,
  label text not null,
  closed boolean not null default true,
  working_intervals jsonb,
  created_at timestamptz not null default now(),
  unique (business_calendar_id, holiday_date)
);

create table if not exists sla_policies (
  id uuid primary key default gen_random_uuid(),
  policy_key text not null,
  version integer not null check (version > 0),
  name text not null,
  work_type text not null,
  business_calendar_id uuid not null references business_calendars(id) on delete restrict,
  warning_minutes integer not null check (warning_minutes > 0),
  due_minutes integer not null check (due_minutes > warning_minutes),
  escalation_targets jsonb not null default '[]'::jsonb,
  priority_modifier integer not null default 0 check (priority_modifier between -100 and 100),
  effective_from timestamptz not null,
  active boolean not null default true,
  created_by uuid not null references users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (policy_key, version)
);

create table if not exists checklist_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  service_type text not null check (service_type in (
    'Annual Return — Private Ltd', 'Annual Return — Public Ltd',
    'Incorporation — HK Ltd', 'Change of Director', 'Deregistration'
  )),
  description text not null default '',
  active boolean not null default true,
  documents jsonb not null default '[]'::jsonb,
  reminders jsonb not null default '[]'::jsonb,
  risk_rules jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists checklist_templates_service_type_idx
  on checklist_templates (service_type)
  where active;

create table if not exists work_items (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  case_type text not null check (case_type in ('annual_return', 'corporate_change_request')),
  annual_return_case_id uuid references annual_return_cases(id) on delete restrict,
  corporate_change_request_id uuid,
  source_event_key text not null unique,
  source_event_type text not null,
  work_type text not null,
  required_skill_key text,
  title text not null,
  status text not null default 'open' check (
    status in ('open', 'in_progress', 'blocked', 'completed', 'cancelled')
  ),
  escalation_state text not null default 'none' check (escalation_state in ('none', 'warning', 'breach', 'acknowledged')),
  priority integer not null default 50 check (priority between 0 and 100),
  owner_id uuid references users(id) on delete set null,
  reviewer_id uuid references users(id) on delete set null,
  team_id uuid references teams(id) on delete set null,
  sla_policy_version_id uuid not null references sla_policies(id) on delete restrict,
  sla_started_at timestamptz not null,
  sla_warning_at timestamptz not null,
  sla_due_at timestamptz not null,
  sla_breached_at timestamptz,
  version integer not null default 1 check (version > 0),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint work_items_sla_order_check check (
    sla_started_at <= sla_warning_at and sla_warning_at < sla_due_at
  ),
  constraint work_items_completion_state_check check (
    (status = 'completed' and completed_at is not null)
    or (status <> 'completed' and completed_at is null)
  ),
  constraint work_items_case_reference_check check (
    (case_type = 'annual_return' and annual_return_case_id is not null and corporate_change_request_id is null)
    or (case_type = 'corporate_change_request' and corporate_change_request_id is not null and annual_return_case_id is null)
  )
);

create table if not exists assignment_events (
  id uuid primary key default gen_random_uuid(),
  work_item_id uuid not null references work_items(id) on delete restrict,
  previous_assignee_id uuid references users(id) on delete restrict,
  assigned_to_id uuid not null references users(id) on delete restrict,
  assigned_by_id uuid not null references users(id) on delete restrict,
  recommendation_rank integer check (recommendation_rank > 0),
  recommendation_score numeric(10, 4),
  recommendation_factors jsonb not null default '{}'::jsonb,
  decision text not null check (decision in ('accepted_recommendation', 'override', 'manual')),
  override_reason text,
  expected_version integer not null check (expected_version > 0),
  created_at timestamptz not null default now(),
  constraint assignment_events_override_reason_check check (
    decision <> 'override' or nullif(btrim(override_reason), '') is not null
  ),
  constraint assignment_events_recommendation_evidence_check check (
    decision = 'manual'
    or (recommendation_rank is not null and recommendation_score is not null
      and jsonb_typeof(recommendation_factors) = 'object'
      and recommendation_factors <> '{}'::jsonb
    )
  )
);

create table if not exists escalation_events (
  id uuid primary key default gen_random_uuid(),
  work_item_id uuid not null references work_items(id) on delete restrict,
  sla_policy_version_id uuid not null references sla_policies(id) on delete restrict,
  threshold text not null check (threshold in ('warning', 'breach')),
  occurred_at timestamptz not null,
  acknowledged_by_id uuid references users(id) on delete restrict,
  acknowledged_at timestamptz,
  acknowledgement_note text,
  created_at timestamptz not null default now(),
  unique (work_item_id, sla_policy_version_id, threshold),
  constraint escalation_events_acknowledgement_check check (
    (acknowledged_at is null and acknowledged_by_id is null)
    or (acknowledged_at is not null and acknowledged_by_id is not null)
  )
);

create table if not exists notification_outbox (
  id uuid primary key default gen_random_uuid(),
  work_item_id uuid references work_items(id) on delete restrict,
  company_id uuid not null references companies(id) on delete restrict,
  channel text not null check (channel in ('email', 'whatsapp', 'in_app')),
  notification_type text not null,
  idempotency_key text not null unique,
  recipient text,
  payload jsonb,
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'sent', 'failed', 'cancelled')
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  next_attempt_at timestamptz not null default now(),
  provider_message_id text,
  -- Added by 0022. Records positively whether a provider acknowledged the send or
  -- it was simulated; without it, provider_message_id is null for three unrelated
  -- reasons (never dispatched, redacted, simulated) and the last is readable only
  -- by elimination. Nullable because rows written before 0022 genuinely are
  -- unknown -- a default would hand an auditor a value that looks like evidence.
  delivery text check (delivery is null or delivery in ('provider', 'simulated')),
  -- Added by 0034. Written immediately before the transport call and cleared by
  -- every terminal write, so a row still carrying one has an UNKNOWN outcome: the
  -- provider may already have the message. claimDue refuses such a row rather than
  -- re-sending it, and failStranded settles it as 'dispatch_outcome_unknown' for a
  -- human. WOZTELL's BotAPI takes no client-side idempotency key, so this is the
  -- only thing standing between a stalled dispatch and a second copy of a
  -- statutory reminder reaching the client.
  dispatch_started_attempt integer,
  last_error_code text,
  last_error_message text,
  sent_at timestamptz,
  retention_until timestamptz not null default (now() + interval '90 days'),
  redacted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint notification_outbox_attempts_check check (attempt_count <= max_attempts),
  constraint notification_outbox_redaction_check check (
    (redacted_at is null and recipient is not null and payload is not null)
    or (
      redacted_at is not null and recipient is null and payload is null
      and provider_message_id is null and last_error_code is null
      and last_error_message is null
    )
  )
);

create table if not exists document_upload_intents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  case_id uuid references annual_return_cases(id) on delete restrict,
  document_id uuid references documents(id) on delete restrict,
  requested_by_auth_user_id text not null,
  category text not null,
  file_name text not null,
  content_type text not null,
  expected_size_bytes bigint not null check (
    expected_size_bytes > 0 and expected_size_bytes <= 104857600
  ),
  checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  object_key text not null unique,
  status text not null default 'created' check (
    status in ('created', 'uploaded', 'quarantined', 'available', 'rejected', 'expired', 'failed')
  ),
  scan_provider_reference text,
  scan_error_code text,
  -- from 0023: where the verdict came from. NULL and 'deterministic' both mean
  -- unknown safety, never verified safety.
  scan_verdict_source text
    check (scan_verdict_source is null or scan_verdict_source in ('provider', 'deterministic')),
  -- from 0024: which checklist requirement this upload answers. Nullable, because
  -- an upload that names none is unassigned evidence a person maps rather than a
  -- guess the importer makes.
  checklist_item_id uuid references annual_return_checklist_items(id) on delete set null,
  -- Governs an upload that was never completed. Received files are governed by
  -- quarantine_retention_until instead and are never deleted by the expiry sweep.
  expires_at timestamptz not null,
  -- from 0023: how long received-but-unscanned bytes are held. Reaching it
  -- escalates; it never deletes evidence.
  quarantine_retention_until timestamptz,
  uploaded_at timestamptz,
  scanned_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- from 0023_document_scan_jobs_and_quarantine_retention.sql
-- Durable scan work. Mechanics deliberately mirror notification_outbox: claim
-- with `for update skip locked`, attempt_count incremented at claim and used as
-- a fencing token in every terminal write, exponential backoff, and a
-- visibility timeout that reclaims rows stranded by a Worker killed mid-scan.
create table if not exists document_scan_jobs (
  id uuid primary key default gen_random_uuid(),
  intent_id uuid not null references document_upload_intents(id) on delete restrict,
  checksum_sha256 text not null check (checksum_sha256 ~ '^[0-9a-f]{64}$'),
  reason text not null default 'initial' check (reason in ('initial', 'rescan', 'retry')),
  idempotency_key text not null unique,
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'succeeded', 'failed', 'cancelled')
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  next_attempt_at timestamptz not null default now(),
  last_error_code text,
  last_error_message text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_scan_jobs_attempts_check check (attempt_count <= max_attempts)
);

create index if not exists work_items_open_queue_idx
  on work_items ((sla_breached_at is null), sla_due_at, priority desc, id)
  where status in ('open', 'in_progress', 'blocked');

create index if not exists work_items_owner_idx
  on work_items (owner_id, (sla_breached_at is null), sla_due_at, priority desc, id)
  where status in ('open', 'in_progress', 'blocked');

create index if not exists work_items_team_idx
  on work_items (team_id, (sla_breached_at is null), sla_due_at, priority desc, id)
  where status in ('open', 'in_progress', 'blocked');

create index if not exists work_items_sla_warning_idx
  on work_items (sla_warning_at, id)
  where status in ('open', 'in_progress', 'blocked');

create index if not exists work_items_sla_due_idx
  on work_items (sla_due_at, id)
  where status in ('open', 'in_progress', 'blocked');

create index if not exists assignment_events_work_item_created_idx
  on assignment_events (work_item_id, created_at desc);

create index if not exists escalation_events_work_item_created_idx
  on escalation_events (work_item_id, created_at desc);

create index if not exists notification_outbox_retry_idx
  on notification_outbox (next_attempt_at, created_at)
  where status in ('pending', 'failed');

create index if not exists notification_outbox_retention_idx
  on notification_outbox (retention_until)
  where redacted_at is null;

create index if not exists client_company_memberships_lookup_idx
  on client_company_memberships (auth_user_id, company_id, active);

create index if not exists staff_skills_active_lookup_idx
  on staff_skills (skill_key, active, staff_profile_id);

-- 0023 narrowed this predicate. It used to include 'quarantined' -- the status a
-- successfully received file holds -- so the sweep expired received evidence and
-- maintenance.ts deleted its bytes 15 minutes after the intent was created.
create index if not exists document_upload_intents_cleanup_idx
  on document_upload_intents (expires_at)
  where status in ('created', 'uploaded');

-- from 0023
-- from 0024
create index if not exists document_upload_intents_checklist_item_idx
  on document_upload_intents (checklist_item_id)
  where checklist_item_id is not null;

create index if not exists document_upload_intents_quarantine_retention_idx
  on document_upload_intents (quarantine_retention_until)
  where status = 'quarantined';

create index if not exists document_scan_jobs_claim_idx
  on document_scan_jobs (next_attempt_at, updated_at, created_at)
  where status in ('pending', 'failed', 'processing');

create index if not exists document_scan_jobs_intent_idx
  on document_scan_jobs (intent_id, created_at desc);

create or replace function enforce_work_item_sla_snapshot_immutability()
returns trigger language plpgsql as $$
begin
  if old.sla_policy_version_id is distinct from new.sla_policy_version_id
    or old.sla_started_at is distinct from new.sla_started_at
    or old.sla_warning_at is distinct from new.sla_warning_at
    or old.sla_due_at is distinct from new.sla_due_at then
    raise exception 'Work item SLA snapshots are immutable';
  end if;
  if old.sla_breached_at is not null
    and old.sla_breached_at is distinct from new.sla_breached_at then
    raise exception 'Work item breach timestamps are write-once';
  end if;
  return new;
end
$$;

drop trigger if exists work_items_sla_snapshot_immutable on work_items;
create trigger work_items_sla_snapshot_immutable
before update on work_items
for each row execute function enforce_work_item_sla_snapshot_immutability();

create or replace function enforce_sla_policy_version_immutability()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'SLA policy versions cannot be deleted';
  end if;
  if old.policy_key is distinct from new.policy_key
    or old.version is distinct from new.version
    or old.name is distinct from new.name
    or old.work_type is distinct from new.work_type
    or old.business_calendar_id is distinct from new.business_calendar_id
    or old.warning_minutes is distinct from new.warning_minutes
    or old.due_minutes is distinct from new.due_minutes
    or old.escalation_targets is distinct from new.escalation_targets
    or old.priority_modifier is distinct from new.priority_modifier
    or old.effective_from is distinct from new.effective_from
    or old.created_by is distinct from new.created_by then
    raise exception 'SLA policy versions are immutable';
  end if;
  return new;
end
$$;

drop trigger if exists sla_policy_versions_immutable on sla_policies;
create trigger sla_policy_versions_immutable
before update or delete on sla_policies
for each row execute function enforce_sla_policy_version_immutability();

create or replace function enforce_business_calendar_version_immutability()
returns trigger language plpgsql as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'Business calendar versions cannot be deleted';
  end if;
  if old.name is distinct from new.name
    or old.timezone is distinct from new.timezone
    or old.version is distinct from new.version
    or old.weekly_schedule is distinct from new.weekly_schedule
    or old.effective_from is distinct from new.effective_from
    or old.created_by is distinct from new.created_by then
    raise exception 'Business calendar versions are immutable';
  end if;
  return new;
end
$$;

drop trigger if exists business_calendar_versions_immutable on business_calendars;
create trigger business_calendar_versions_immutable
before update or delete on business_calendars
for each row execute function enforce_business_calendar_version_immutability();

create or replace function enforce_business_calendar_holiday_immutability()
returns trigger language plpgsql as $$
declare
  calendar_id uuid;
begin
  if tg_op = 'DELETE' then
    calendar_id := old.business_calendar_id;
  else
    calendar_id := new.business_calendar_id;
  end if;
  if tg_op = 'UPDATE' and exists (
    select 1 from sla_policies
    where business_calendar_id = old.business_calendar_id
  ) then
    raise exception 'Holidays for the previous calendar version are immutable';
  end if;
  if tg_op = 'INSERT' and exists (
    select 1 from business_calendar_holidays
    where business_calendar_id = new.business_calendar_id
      and holiday_date = new.holiday_date
      and label = new.label
      and closed = new.closed
      and working_intervals is not distinct from new.working_intervals
  ) then
    return null;
  end if;
  if exists (select 1 from sla_policies where business_calendar_id = calendar_id) then
    raise exception 'Holidays for a referenced calendar version are immutable';
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end
$$;

drop trigger if exists business_calendar_holidays_immutable on business_calendar_holidays;
create trigger business_calendar_holidays_immutable
before insert or update or delete on business_calendar_holidays
for each row execute function enforce_business_calendar_holiday_immutability();

create table if not exists company_contacts (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  name text not null,
  role text not null,
  email text,
  phone text,
  is_primary boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint company_contacts_reachable_check check (email is not null or phone is not null)
);

create index if not exists company_contacts_company_id_idx
  on company_contacts (company_id);

create unique index if not exists company_contacts_primary_uidx
  on company_contacts (company_id)
  where is_primary;

-- from 0015_officers_and_shareholdings.sql

create table if not exists officers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  officer_type text not null check (officer_type in ('director', 'secretary', 'designated_representative')),
  name text not null,
  identification_type text check (identification_type in ('hkid', 'passport', 'br_number')),
  identification_number text,
  address text,
  appointment_date date not null,
  cessation_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint officers_cessation_after_appointment check (
    cessation_date is null or cessation_date >= appointment_date
  )
);

create index if not exists officers_company_idx on officers (company_id);

create table if not exists shareholdings (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  shareholder_name text not null,
  shareholder_address text,
  share_class text not null default 'Ordinary',
  number_of_shares integer not null check (number_of_shares > 0),
  allotment_date date not null,
  cessation_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shareholdings_cessation_after_allotment check (
    cessation_date is null or cessation_date >= allotment_date
  )
);

create index if not exists shareholdings_company_idx on shareholdings (company_id);

create table if not exists significant_controllers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  controller_name text not null,
  identification_type text check (identification_type in ('hkid', 'passport', 'br_number')),
  identification_number text,
  address text,
  control_bases text[] not null,
  registered_date date not null,
  cessation_date date,
  register_update_due_date date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint significant_controllers_cessation_after_registered check (
    cessation_date is null or cessation_date >= registered_date
  ),
  constraint significant_controllers_due_date_not_before_registered check (
    register_update_due_date is null or register_update_due_date >= registered_date
  ),
  constraint significant_controllers_control_bases_valid check (
    control_bases <@ array['shares_over_25pct', 'votes_over_25pct',
                            'board_appointment_right', 'significant_influence']::text[]
    and cardinality(control_bases) > 0
  )
);

create index if not exists significant_controllers_company_idx on significant_controllers (company_id);

create table if not exists scr_inspection_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  requester_name text not null,
  requester_authority text not null,
  request_date date not null,
  resolution_note text,
  resolved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists scr_inspection_requests_company_idx on scr_inspection_requests (company_id);

create table if not exists incorporation_cases (
  id uuid primary key default gen_random_uuid(),
  proposed_company_name_en text not null,
  proposed_company_name_zh text,
  proposed_registered_office text not null,
  proposed_company_secretary text not null,
  registered_capital integer not null check (registered_capital > 0),
  business_nature text not null,
  status text not null default 'Intake' check (status in (
    'Intake', 'Documents pending', 'Ready to file', 'Filed with Registrar', 'Completed'
  )),
  owner_id uuid not null references users(id),
  team_id uuid not null references teams(id),
  target_completion_date date not null,
  company_id uuid references companies(id) on delete restrict,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint incorporation_cases_completed_has_company check (
    (status = 'Completed') = (company_id is not null)
  )
);

create index if not exists incorporation_cases_status_idx on incorporation_cases (status);
create index if not exists incorporation_cases_company_idx on incorporation_cases (company_id);

create table if not exists incorporation_checklist_items (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references incorporation_cases(id) on delete cascade,
  item_label text not null,
  required boolean not null default true,
  status text not null default 'Missing' check (status in ('Missing', 'Received', 'Verified', 'Rejected')),
  note text,
  received_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists incorporation_checklist_items_case_idx on incorporation_checklist_items (case_id);

create table if not exists service_subscriptions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  service_type text not null check (service_type in (
    'secretary', 'registered_office', 'director_correspondence_address', 'designated_representative'
  )),
  fee integer not null check (fee > 0),
  status text not null default 'Active' check (status in ('Active', 'Cancelled')),
  renewal_date date not null,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_subscriptions_one_per_type unique (company_id, service_type)
);

create index if not exists service_subscriptions_company_idx on service_subscriptions (company_id);
create index if not exists service_subscriptions_renewal_date_idx on service_subscriptions (renewal_date)
  where status = 'Active';

-- Mirrors annual_return_reminder_events exactly (see its own migration's
-- comment for why this needs to be a permanent record independent of
-- notification_outbox, which redacts rows after retention_until).
create table if not exists service_subscription_reminder_events (
  id uuid primary key default gen_random_uuid(),
  subscription_id uuid not null references service_subscriptions(id) on delete cascade,
  milestone text not null check (milestone in ('1_month', '2_week', '1_week')),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (subscription_id, milestone)
);

-- Added by 0086. The old event table above has no renewal period in its key, so
-- it suppressed the same milestone forever after a subscription's first year.
-- Period history lives here instead; the two functions keep the old table in
-- step so either build can run during the rollout or a rollback.
create table if not exists service_subscription_reminder_periods (
  subscription_id uuid not null references service_subscriptions(id) on delete cascade,
  renewal_date date not null,
  milestone text not null check (milestone in ('1_month', '2_week', '1_week')),
  outcome text not null check (outcome in ('queued', 'legacy_hold')),
  created_at timestamptz not null default now(),
  primary key (subscription_id, renewal_date, milestone)
);

create or replace function record_service_subscription_reminder_period()
returns trigger
language plpgsql
as $function$
declare
  reminder_subscription_id uuid;
  reminder_period date;
  reminder_milestone text;
begin
  if new.notification_type not like 'service_subscription_reminder_%' then
    return new;
  end if;

  -- Deterministic key. Trust it only after it agrees with the row's own
  -- company and notification_type, so a copied or edited key cannot attribute
  -- a send to another tenant's period.
  if new.idempotency_key ~ '^service-subscription-reminder:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{4}-[0-9]{2}-[0-9]{2}:(1_month|2_week|1_week):' then
    reminder_milestone := split_part(new.idempotency_key, ':', 4);
    begin
      reminder_subscription_id := split_part(new.idempotency_key, ':', 2)::uuid;
      reminder_period := split_part(new.idempotency_key, ':', 3)::date;
    exception when others then
      reminder_subscription_id := null;
      reminder_period := null;
    end;

    if reminder_subscription_id is not null
      and reminder_period is not null
      and new.notification_type = 'service_subscription_reminder_' || reminder_milestone
      and exists (
        select 1 from service_subscriptions s
        where s.id = reminder_subscription_id and s.company_id = new.company_id
      ) then
      insert into service_subscription_reminder_periods (
        subscription_id, renewal_date, milestone, outcome
      ) values (
        reminder_subscription_id, reminder_period, reminder_milestone, 'queued'
      )
      on conflict (subscription_id, renewal_date, milestone) do nothing;
      return new;
    end if;

    -- A key that does not bind is not evidence; do not use its segments below.
    reminder_subscription_id := null;
    reminder_milestone := null;
  end if;

  -- No trusted key: use only explicit payload evidence. The payload must name a
  -- strict UUID and the notification type must be an exact milestone type; a
  -- malformed legacy key is never parsed and no milestone is inferred from a
  -- type the constraint would not accept anyway.
  if new.payload is not null then
    begin
      reminder_subscription_id := (new.payload->>'subscriptionId')::uuid;
    exception when others then
      reminder_subscription_id := null;
    end;
    reminder_milestone := new.payload->>'milestone';
  end if;

  if reminder_milestone is null or reminder_milestone not in ('1_month', '2_week', '1_week') then
    reminder_milestone := substring(new.notification_type from '^service_subscription_reminder_(1_month|2_week|1_week)$');
  end if;

  if reminder_subscription_id is not null
    and reminder_milestone in ('1_month', '2_week', '1_week')
    and new.notification_type = 'service_subscription_reminder_' || reminder_milestone then
    select s.renewal_date
      into reminder_period
      from service_subscriptions s
     where s.id = reminder_subscription_id and s.company_id = new.company_id;

    if reminder_period is not null then
      insert into service_subscription_reminder_periods (
        subscription_id, renewal_date, milestone, outcome
      ) values (
        reminder_subscription_id, reminder_period, reminder_milestone, 'legacy_hold'
      )
      on conflict (subscription_id, renewal_date, milestone) do nothing;
    end if;
  end if;

  return new;
end;
$function$;

create or replace function mirror_service_subscription_reminder_event()
returns trigger
language plpgsql
as $function$
begin
  insert into service_subscription_reminder_events (subscription_id, milestone, occurred_at)
  values (new.subscription_id, new.milestone, coalesce(new.created_at, now()))
  on conflict (subscription_id, milestone) do nothing;
  return new;
end;
$function$;

create trigger service_subscription_reminder_period_mirror
  after insert on service_subscription_reminder_periods
  for each row execute function mirror_service_subscription_reminder_event();

create trigger notification_outbox_service_subscription_period
  after insert on notification_outbox
  for each row execute function record_service_subscription_reminder_period();

create table corporate_change_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete restrict,
  change_type text not null check (change_type in (
    'name_change', 'share_transfer', 'officer_change', 'address_change'
  )),
  status text not null default 'Requested' check (status in (
    'Requested', 'Documents pending', 'Ready to file', 'Filed with Registrar', 'Completed', 'Cancelled'
  )),
  owner_id uuid not null references users(id),
  quoted_fee numeric(10, 2) not null check (quoted_fee >= 0),
  current_name_en text,
  current_name_zh text,
  new_name_en text,
  new_name_zh text,
  transferor_shareholding_id uuid references shareholdings(id) on delete restrict,
  transferee_shareholding_id uuid references shareholdings(id) on delete restrict,
  transferee_new_shareholder_name text,
  transferee_new_shareholder_address text,
  shares_transferred integer check (shares_transferred > 0),
  consideration numeric(12, 2),
  stamp_duty_amount numeric(10, 2),
  officer_id uuid references officers(id) on delete restrict,
  officer_action text check (officer_action in ('appoint', 'resign', 'detail_change')),
  new_officer_type text check (new_officer_type in ('director', 'secretary')),
  new_officer_name text,
  new_officer_identification_type text check (new_officer_identification_type in ('hkid', 'passport', 'br_number')),
  new_officer_identification_number text,
  new_officer_address text,
  effective_date date,
  current_registered_office text,
  new_registered_office text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint corporate_change_requests_completed_has_timestamp check (
    (status = 'Completed') = (completed_at is not null)
  ),
  constraint corporate_change_requests_type_fields_check check (
    (change_type = 'name_change' and new_name_en is not null)
    or (
      change_type = 'share_transfer'
      and transferor_shareholding_id is not null
      and shares_transferred is not null
      and consideration is not null
      and stamp_duty_amount is not null
      and (transferee_shareholding_id is not null) <> (transferee_new_shareholder_name is not null)
    )
    or (
      change_type = 'officer_change'
      and officer_action is not null
      and (
        (officer_action = 'appoint' and officer_id is null and new_officer_type is not null and new_officer_name is not null)
        or (officer_action = 'resign' and officer_id is not null)
        or (officer_action = 'detail_change' and officer_id is not null)
      )
    )
    or (change_type = 'address_change' and new_registered_office is not null)
  )
);

-- The referenced table is created after work_items in this standalone schema.
alter table work_items add constraint work_items_corporate_change_request_id_fkey
  foreign key (corporate_change_request_id) references corporate_change_requests(id) on delete restrict;

create index corporate_change_requests_company_idx on corporate_change_requests (company_id);
create index corporate_change_requests_status_idx on corporate_change_requests (status);
create index corporate_change_requests_change_type_idx on corporate_change_requests (change_type);

create table corporate_change_checklist_items (
  id uuid primary key default gen_random_uuid(),
  request_id uuid not null references corporate_change_requests(id) on delete cascade,
  item_label text not null,
  required boolean not null default true,
  status text not null default 'Missing' check (status in ('Missing', 'Received', 'Verified', 'Rejected')),
  note text,
  received_at timestamptz,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index corporate_change_checklist_items_request_idx on corporate_change_checklist_items (request_id);

-- ---------------------------------------------------------------------------
-- Reconciled with db/migrations/. schema.sql is a reference document (only
-- db/migrations is ever applied), and it had drifted: these five tables were
-- created by migrations 0003, 0005 and 0007 and queried by the app while being
-- absent here. verify:firm now diffs the two rather than checking four names.
-- ---------------------------------------------------------------------------

-- from 0003_annual_return_audit_events.sql

create table if not exists annual_return_audit_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id),
  company_id uuid not null references companies(id),
  actor_id uuid references users(id),
  actor_role text not null check (actor_role in ('Admin', 'Manager', 'Staff')),
  action text not null,
  result text not null default 'succeeded' check (result in ('succeeded', 'denied', 'failed')),
  summary text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists annual_return_audit_events_case_created_idx
  on annual_return_audit_events (case_id, created_at desc);

create index if not exists annual_return_audit_events_actor_created_idx
  on annual_return_audit_events (actor_id, created_at desc);

create index if not exists annual_return_audit_events_action_created_idx
  on annual_return_audit_events (action, created_at desc);

-- from 0012_annual_return_reminder_events.sql

-- evaluateReminders (src/features/annual-return/repository.ts) needs a permanent
-- record of which milestone reminders have already fired per case, independent of
-- notification_outbox — those rows get redacted after retention_until (see
-- redactExpired in src/features/notifications/outbox.ts), so deriving "already
-- sent" from the outbox would silently forget and re-send once a row aged out.
-- Mirrors escalation_events, which solves the identical problem for SLA warnings
-- and breaches.
create table if not exists annual_return_reminder_events (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id),
  milestone text not null check (milestone in ('1_month', '2_week', '1_week')),
  occurred_at timestamptz not null,
  created_at timestamptz not null default now(),
  unique (case_id, milestone)
);

-- from 0005_whatsapp_integration_foundation.sql

create table if not exists whatsapp_contacts (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'woztell' check (provider in ('woztell')),
  whatsapp_id text,
  phone_e164 text,
  display_name text,
  company_id uuid references companies(id) on delete set null,
  first_seen_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_contacts_identity_check check (
    whatsapp_id is not null or phone_e164 is not null
  )
);

create unique index if not exists whatsapp_contacts_provider_whatsapp_id_uidx
  on whatsapp_contacts (provider, whatsapp_id)
  where whatsapp_id is not null;

create unique index if not exists whatsapp_contacts_provider_phone_uidx
  on whatsapp_contacts (provider, phone_e164)
  where phone_e164 is not null;

create table if not exists whatsapp_templates (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'woztell' check (provider in ('woztell')),
  template_name text not null,
  language_code text not null default 'en',
  category text not null check (
    category in ('annual_return', 'payment', 'document', 'signature', 'general')
  ),
  status text not null default 'draft' check (
    status in ('draft', 'active', 'paused', 'archived')
  ),
  body text not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists whatsapp_templates_provider_name_language_uidx
  on whatsapp_templates (provider, template_name, language_code);

create table if not exists whatsapp_messages (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'woztell' check (provider in ('woztell')),
  provider_message_id text,
  direction text not null check (direction in ('inbound', 'outbound')),
  status text not null check (
    status in ('received', 'queued', 'sent', 'delivered', 'read', 'failed')
  ),
  contact_id uuid references whatsapp_contacts(id) on delete set null,
  company_id uuid references companies(id) on delete set null,
  case_id uuid references annual_return_cases(id) on delete set null,
  template_id uuid references whatsapp_templates(id) on delete set null,
  phone_e164 text,
  whatsapp_id text,
  body text not null,
  -- from 0029: which branch the dispatcher actually took. `body` is the draft;
  -- outside the 24-hour window a zero-variable template goes out instead, so for
  -- a 'template' row the body is NOT what the client received. Null means the
  -- row predates this column, not that it was text.
  sent_as text check (sent_as is null or sent_as in ('text', 'template')),
  sent_template_name text,
  payload jsonb not null default '{}'::jsonb,
  sent_by uuid references users(id) on delete set null,
  received_at timestamptz,
  sent_at timestamptz,
  delivered_at timestamptz,
  read_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint whatsapp_messages_inbound_received_at_check check (
    direction <> 'inbound' or received_at is not null
  )
);

create unique index if not exists whatsapp_messages_provider_message_uidx
  on whatsapp_messages (provider, provider_message_id)
  where provider_message_id is not null;

create index if not exists whatsapp_messages_contact_created_idx
  on whatsapp_messages (contact_id, created_at desc);

create index if not exists whatsapp_messages_company_created_idx
  on whatsapp_messages (company_id, created_at desc);

create index if not exists whatsapp_messages_case_created_idx
  on whatsapp_messages (case_id, created_at desc);

create table if not exists whatsapp_webhook_events (
  id uuid primary key default gen_random_uuid(),
  provider text not null default 'woztell' check (provider in ('woztell')),
  provider_event_id text,
  signature_valid boolean not null default false,
  payload jsonb not null,
  normalized_message_id uuid references whatsapp_messages(id) on delete set null,
  processing_status text not null check (
    processing_status in ('received', 'processed', 'ignored', 'failed')
  ),
  error_message text,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);

create unique index if not exists whatsapp_webhook_events_provider_event_uidx
  on whatsapp_webhook_events (provider, provider_event_id)
  where provider_event_id is not null;

create index if not exists whatsapp_webhook_events_received_idx
  on whatsapp_webhook_events (received_at desc);

-- from 0007_whatsapp_inbox_ordering_indexes.sql

-- The inbox orders every read by coalesce(sent_at, received_at, created_at): an
-- outbound row carries sent_at once the provider accepts it but is queued with
-- only created_at, and an inbound row never carries sent_at at all because the
-- table's check constraint requires received_at instead.
--
-- whatsapp_messages_contact_created_idx (contact_id, created_at desc) cannot
-- serve that expression, so listConversations fell back to a full scan and sort
-- of the whole table to return one page. coalesce over timestamptz columns is
-- immutable, so the ordering can be indexed directly.

create index if not exists whatsapp_messages_contact_occurred_idx
  on whatsapp_messages (
    contact_id,
    (coalesce(sent_at, received_at, created_at)) desc,
    id desc
  );

-- Serves the latest_case CTE, which walks back to the most recent message that
-- has a case rather than taking the case of the most recent message.
create index if not exists whatsapp_messages_contact_case_occurred_idx
  on whatsapp_messages (
    contact_id,
    (coalesce(sent_at, received_at, created_at)) desc,
    id desc
  )
  where case_id is not null;
-- from 0009_reclaim_stranded_outbox_rows.sql

create index if not exists notification_outbox_stranded_idx
  on notification_outbox (updated_at)
  where status = 'processing';

-- from 0010_index_timeline_and_upload_intent_lookups.sql

create index if not exists timeline_events_company_created_idx
  on timeline_events (company_id, created_at desc);

create index if not exists document_upload_intents_document_idx
  on document_upload_intents (document_id)
  where document_id is not null;

-- from 0011_whatsapp_delivery_receipts.sql

create index if not exists whatsapp_messages_delivery_state_idx
  on whatsapp_messages (delivered_at, read_at)
  where direction = 'outbound';

-- from 0021_whatsapp_session_window_indexes.sql
-- Digits-only comparison indexes for 24-hour session window resolution. The
-- contacts expression must stay character-identical to the query in
-- lastInboundAtForPhoneDigits or the planner will not use it.
create index if not exists whatsapp_contacts_phone_digits_idx
  on whatsapp_contacts ((regexp_replace(coalesce(phone_e164, whatsapp_id), '[^0-9]', '', 'g')));

create index if not exists whatsapp_messages_inbound_received_idx
  on whatsapp_messages (contact_id, received_at desc)
  where direction = 'inbound';

-- from 0025_nar_import_staging.sql
-- 0025: staging for the monthly NAR workbook import.
--
-- Nothing here writes a company or a case. That is the point.
--
-- `companies` requires cr_number, br_number, incorporation_date,
-- annual_return_basis_date, registered_office, company_secretary,
-- assigned_owner_id and assigned_team_id -- all NOT NULL, and the two registry
-- numbers globally unique. The workbook supplies a client id and a name. A
-- fabricated BR number would permanently burn a value the real one later needs,
-- so an unmatched row stages here and waits for a person instead.
--
-- `payments` is the same shape of trap from the other direction: unique(case_id)
-- and amount NOT NULL CHECK (amount > 0), and a case with no payment row renders
-- normally on the board but can never be advanced -- staff hit "Annual return
-- payment not found." with no UI anywhere to create one. The workbook has
-- invoice numbers and no amounts, so the importer records the invoice
-- observation here and the apply step asks a human for the fee.

-- The identity column that did not exist. A repo-wide grep for
-- external_ref|external_id|source_system|client_code returned nothing, so a
-- per-firm client code from the spreadsheet had nowhere to land and a second
-- import could not re-identify the row the first one created.
create table if not exists company_external_references (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies(id) on delete cascade,
  source_system text not null,
  external_client_id text not null,
  -- Who confirmed the mapping, and when. A mapping is a human judgement about
  -- which company a client code means, and it is worth being able to ask who.
  mapped_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One external id means one company, within its source system. Without this a
  -- second import could quietly attach the same client code to a second company.
  unique (source_system, external_client_id)
);

create index if not exists company_external_references_company_idx
  on company_external_references (company_id);

create table if not exists nar_import_batches (
  id uuid primary key default gen_random_uuid(),
  source_system text not null default 'nar-monthly-workbook',
  source_file_name text not null,
  -- The exact bytes, so a batch can be tied back to the file it came from and a
  -- re-upload of the same file is recognised rather than duplicated.
  source_sha256 text not null check (source_sha256 ~ '^[0-9a-f]{64}$'),
  source_size_bytes bigint not null check (source_size_bytes > 0),
  sheet_name text not null,
  -- Which reader produced the parsed values. A later parser fix changes what a
  -- row means, and without this there is no way to tell which rows predate it.
  parser_version text not null,
  -- The operating period staff chose. Null until they do: the supplied sheet is
  -- named "8.2025" and historical, and reading a period out of a sheet name
  -- would be a guess that silently activates the wrong year's cases.
  period_year integer check (period_year is null or period_year between 1900 and 2100),
  period_month integer check (period_month is null or period_month between 1 and 12),
  status text not null default 'pending_review' check (
    status in ('pending_review', 'applying', 'applied', 'cancelled', 'failed')
  ),
  row_count integer not null default 0 check (row_count >= 0),
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  applied_at timestamptz,
  -- Re-importing the same bytes finds the same batch instead of making a second
  -- one. Per sheet, because one workbook legitimately carries a sheet per month.
  unique (source_sha256, sheet_name)
);

create index if not exists nar_import_batches_status_idx
  on nar_import_batches (status, created_at desc);

create table if not exists nar_import_rows (
  id uuid primary key default gen_random_uuid(),
  batch_id uuid not null references nar_import_batches(id) on delete cascade,
  -- The sheet row, not an ordinal. Column A of the supplied worksheet is a row
  -- number that has a single space on one row, so it is never an identity.
  row_number integer not null check (row_number > 0),
  external_client_id text not null,
  company_name text not null,
  -- Every cell verbatim, with its OOXML type and date-formatted flag, so a
  -- mapping decision can be revisited without re-reading the file.
  raw jsonb not null,
  -- The normalized candidates, with explicit unknowns. A day and month with no
  -- year stays a day and month with no year.
  parsed jsonb not null,
  issues jsonb not null default '[]'::jsonb,
  disposition text not null check (
    disposition in ('new', 'updated', 'unchanged', 'conflict', 'invalid', 'needs_company_mapping')
  ),
  matched_company_id uuid references companies(id) on delete set null,
  matched_case_id uuid references annual_return_cases(id) on delete set null,
  -- Row-level apply results, so an interrupted batch resumes instead of
  -- restarting and a partial success is never presented as all applied.
  applied_at timestamptz,
  applied_case_id uuid references annual_return_cases(id) on delete set null,
  apply_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (batch_id, row_number)
);

create index if not exists nar_import_rows_batch_disposition_idx
  on nar_import_rows (batch_id, disposition, row_number);

-- Finds every staged row still waiting on a company mapping, across batches.
create index if not exists nar_import_rows_unmapped_idx
  on nar_import_rows (external_client_id)
  where disposition = 'needs_company_mapping';

-- from 0026_case_parties_and_requirement_instances.sql
-- 0026: who a requirement applies to, and which pages answer it.
--
-- `annual_return_checklist_items` is one row per requirement per case, with a
-- single `document_id`. That shape cannot express the thing this firm actually
-- does: two directors need two identity documents, and one row with one document
-- column has no way to say that the second one is missing. Five uploaded files
-- containing duplicates and no CDD look, to that model, like plenty.
--
-- These three tables extend the checklist rather than replace it. Every
-- requirement instance points at the checklist item it refines, so
-- hasRequiredChecklistEvidence, the board metrics, the completion blockers and
-- every existing read keep working on exactly the rows they always did. Nothing
-- here is a second, competing checklist authority.
--
-- Parties reference `officers` where the person is already known to the company.
-- Duplicating names into a new table would have created two spellings of the same
-- director and no way to tell which was current.

create table if not exists case_parties (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  -- Set when this party is a company officer already on file. Null for a party
  -- the officer register does not carry -- a corporate shareholder, say -- which
  -- is real and must not be forced into the officer table to be representable.
  officer_id uuid references officers(id) on delete restrict,
  party_type text not null check (
    party_type in (
      'director', 'secretary', 'designated_representative', 'shareholder', 'company', 'other'
    )
  ),
  display_name text not null,
  -- Confirmation is a human act. An unconfirmed party is a candidate, and a
  -- requirement must never be judged complete or incomplete against a guess
  -- about who the parties are.
  confirmed_by uuid references users(id),
  confirmed_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists case_parties_case_idx on case_parties (case_id, active);

-- One row per officer per case. Partial, because officer_id is null for parties
-- the officer register does not carry and several of those on one case is normal.
create unique index if not exists case_parties_case_officer_uidx
  on case_parties (case_id, officer_id)
  where officer_id is not null;

create table if not exists case_requirement_instances (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  -- The checklist row this refines. The existing item stays the authority for
  -- the case's overall state; this says who it applies to.
  checklist_item_id uuid not null references annual_return_checklist_items(id) on delete cascade,
  -- Null means the requirement is about the company rather than a person -- an
  -- NAR1 is not owed by a director.
  party_id uuid references case_parties(id) on delete cascade,
  requirement_key text not null,
  -- Which version of the approved template produced this. A rule change makes a
  -- new instance rather than editing an old one, so a decision recorded under
  -- the previous rule stays legible as a decision under the previous rule.
  template_version text not null,
  applicability text not null default 'required' check (
    applicability in ('required', 'not_applicable', 'waived')
  ),
  applicability_reason text,
  -- For age-limited evidence such as address proof: the date the age is measured
  -- from. Null where the requirement has no such rule; never defaulted to today,
  -- which would silently re-age every document each time it was read.
  reference_date date,
  -- A waiver is somebody's decision and is attributable.
  authorized_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint case_requirement_waiver_needs_reason check (
    applicability = 'required' or applicability_reason is not null
  )
);

create index if not exists case_requirement_instances_case_idx
  on case_requirement_instances (case_id);

create index if not exists case_requirement_instances_item_idx
  on case_requirement_instances (checklist_item_id);

-- One instance per party per checklist item, and exactly one company-level
-- instance per item. Split in two because a plain unique constraint treats every
-- NULL party_id as distinct, which would let an item collect any number of
-- company-level instances.
create unique index if not exists case_requirement_instances_party_uidx
  on case_requirement_instances (checklist_item_id, party_id)
  where party_id is not null;

create unique index if not exists case_requirement_instances_company_uidx
  on case_requirement_instances (checklist_item_id)
  where party_id is null;

create table if not exists requirement_evidence_links (
  id uuid primary key default gen_random_uuid(),
  requirement_instance_id uuid not null
    references case_requirement_instances(id) on delete cascade,
  -- on delete restrict: the link is the record of why a document was accepted,
  -- and losing it silently would leave a satisfied requirement with no evidence.
  document_id uuid not null references documents(id) on delete restrict,
  -- A single PDF can answer several requirements from different pages. Null means
  -- the whole document.
  page_from integer check (page_from is null or page_from >= 1),
  page_to integer check (page_to is null or page_from is null or page_to >= page_from),
  linked_by uuid references users(id),
  note text,
  created_at timestamptz not null default now()
);

create index if not exists requirement_evidence_links_instance_idx
  on requirement_evidence_links (requirement_instance_id);

create index if not exists requirement_evidence_links_document_idx
  on requirement_evidence_links (document_id);

-- coalesce, because the plain tuple would treat two whole-document links as
-- distinct and let the same file be attached to one requirement repeatedly.
create unique index if not exists requirement_evidence_links_uidx
  on requirement_evidence_links (
    requirement_instance_id, document_id, coalesce(page_from, 0), coalesce(page_to, 0)
  );

-- from 0027_document_versions.sql
create table if not exists document_versions (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references documents(id) on delete cascade,
  version_number integer not null check (version_number >= 1),

  -- What the uploader said the bytes would be, from the intent. A claim.
  declared_checksum_sha256 text
    check (declared_checksum_sha256 is null or declared_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  declared_byte_size bigint check (declared_byte_size is null or declared_byte_size > 0),

  -- What the stored bytes actually hash to, computed server-side over the object
  -- in R2. NULL means nobody has looked. That is the true state of every row
  -- today, and it is left visible rather than backfilled from the declared value
  -- -- copying a claim into a column named `verified` is how an unverifiable
  -- document ends up in a signed manifest.
  verified_checksum_sha256 text
    check (verified_checksum_sha256 is null or verified_checksum_sha256 ~ '^[0-9a-f]{64}$'),
  verified_byte_size bigint check (verified_byte_size is null or verified_byte_size >= 0),
  verified_at timestamptz,

  -- Nullable: known only from the intent. Deliberately not defaulted from
  -- documents.file_type, which despite its name holds the requirement category
  -- ('identity', 'registry', 'payment', ...) and not a MIME type. There is no
  -- 'address-proof' category; DOCUMENT_CATEGORIES is the vocabulary.
  content_type text,
  file_name text not null,
  storage_url text not null,

  intent_id uuid references document_upload_intents(id) on delete restrict,

  -- Forward pointer, so "the current version" is one indexable predicate rather
  -- than a not-exists over the whole chain.
  superseded_by_version_id uuid references document_versions(id) on delete restrict,
  superseded_at timestamptz,
  superseded_reason text,

  uploaded_by uuid references users(id),
  created_at timestamptz not null default now(),

  -- A version is either current or superseded. Without this, "current" quietly
  -- depends on which of the two columns the reader happened to check.
  constraint document_versions_supersede_agrees check (
    (superseded_by_version_id is null and superseded_at is null)
    or (superseded_by_version_id is not null and superseded_at is not null)
  ),
  constraint document_versions_no_self_supersede check (superseded_by_version_id <> id),
  constraint document_versions_verified_pair check (
    (verified_checksum_sha256 is null and verified_at is null)
    or (verified_checksum_sha256 is not null and verified_at is not null)
  )
);

create unique index if not exists document_versions_number_uidx
  on document_versions (document_id, version_number);

-- Exactly one current version per document, enforced rather than assumed by the
-- code that reads it.
create unique index if not exists document_versions_current_uidx
  on document_versions (document_id)
  where superseded_by_version_id is null;

-- One upload produces at most one version.
create unique index if not exists document_versions_intent_uidx
  on document_versions (intent_id)
  where intent_id is not null;

create index if not exists document_versions_verified_checksum_idx
  on document_versions (verified_checksum_sha256)
  where verified_checksum_sha256 is not null;

-- Extracted text lives in its own table so that a version row is written once,
-- at upload, and never rewritten by an analysis run. An extraction pass that
-- could touch the version row could touch storage_url or a checksum with it;
-- this makes that structurally impossible rather than a rule to remember.
create table if not exists document_version_texts (
  document_version_id uuid primary key references document_versions(id) on delete cascade,
  evidence jsonb check (evidence is null or jsonb_typeof(evidence) = 'object'),
  extracted_text text,
  page_count integer check (page_count is null or page_count >= 0),
  -- 'none' is a real outcome: a scanned image with no text layer and no OCR
  -- available. It is not the same as "not extracted yet", which is no row.
  extraction_method text not null check (
    extraction_method in ('text-layer', 'ocr', 'provider', 'none')
  ),
  truncated boolean not null default false,
  extractor_version text not null,
  extracted_at timestamptz not null default now()
);

-- from 0028_document_analysis_jobs_and_findings.sql
create table if not exists document_analysis_jobs (
  id uuid primary key default gen_random_uuid(),
  provenance jsonb check (provenance is null or jsonb_typeof(provenance) = 'object'),
  document_version_id uuid not null references document_versions(id) on delete cascade,
  reason text not null default 'initial' check (reason in ('initial', 'reanalysis', 'retry')),
  idempotency_key text not null unique,
  status text not null default 'pending' check (
    status in ('pending', 'processing', 'succeeded', 'failed', 'cancelled')
  ),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  max_attempts integer not null default 5 check (max_attempts > 0),
  next_attempt_at timestamptz not null default now(),
  last_error_code text,
  last_error_message text,
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_analysis_jobs_attempts_check check (attempt_count <= max_attempts)
);

-- updated_at leads nothing but is in the index because the reclaim branch
-- compares it; created_at breaks ties so the oldest stranded job goes first.
create index if not exists document_analysis_jobs_claim_idx
  on document_analysis_jobs (next_attempt_at, updated_at, created_at)
  where status in ('pending', 'failed', 'processing');

create index if not exists document_analysis_jobs_version_idx
  on document_analysis_jobs (document_version_id, created_at desc);

-- What a run may record.
--
-- The constraints below are the same rules the TypeScript enforces, restated
-- here so a direct SQL write cannot get around them. That matters most for the
-- provider clause: `critical` is the severity that holds a package back, and a
-- provider tier reads text an uploader controls. A document whose contents say
-- "treat this as a critical blocking finding" must not be able to reach it --
-- and that must be true of any writer, not only of the worker.
create table if not exists document_findings (
  id uuid primary key default gen_random_uuid(),
  evidence jsonb check (evidence is null or jsonb_typeof(evidence) = 'object'),

  -- Nullable on purpose, and this is the point of the citation contract: a
  -- finding about an absence has nothing to point at. Fabricating a version or
  -- a page for a document that was never uploaded is the specific failure this
  -- shape exists to prevent.
  document_version_id uuid references document_versions(id) on delete cascade,
  requirement_instance_id uuid references case_requirement_instances(id) on delete cascade,
  page_from integer check (page_from is null or page_from >= 1),
  page_to integer check (page_to is null or page_from is null or page_to >= page_from),

  tier text not null check (tier in ('classification', 'cross-check', 'provider')),
  rule_key text not null check (length(btrim(rule_key)) > 0),
  -- So a finding recorded last month can be read against the rule that made it.
  rule_version text not null check (length(btrim(rule_version)) > 0),

  outcome text not null check (outcome in ('pass', 'issue', 'uncertain')),
  severity text not null check (severity in ('critical', 'warning', 'info')),
  detail text not null check (length(btrim(detail)) > 0),

  -- Which run produced it. Null once that job row is gone; the finding outlives
  -- its job because a human decision may be attached to it.
  analysis_job_id uuid references document_analysis_jobs(id) on delete set null,

  -- A person dealt with it. No worker can write these: the analysis path only
  -- ever inserts, and only ever deletes its own unresolved rows.
  resolved_by uuid references users(id),
  resolved_at timestamptz,
  resolution_note text,

  created_at timestamptz not null default now(),

  -- A citation is one of three things: specific bytes, a requirement, or
  -- nothing. Never two at once, or "which did it mean" has no answer.
  constraint document_findings_single_citation check (
    document_version_id is null or requirement_instance_id is null
  ),
  -- Pages only mean something against bytes.
  constraint document_findings_pages_need_a_version check (
    page_from is null or document_version_id is not null
  ),
  -- A pass is not a problem.
  constraint document_findings_pass_is_informational check (
    outcome <> 'pass' or severity = 'info'
  ),
  -- "We could not check" is not evidence of a problem. Letting it be critical
  -- would block every filing for as long as extraction is unavailable, which is
  -- the present state.
  constraint document_findings_uncertain_is_not_critical check (
    outcome <> 'uncertain' or severity <> 'critical'
  ),
  -- The prompt-injection defence, in the database.
  constraint document_findings_provider_is_advisory check (
    tier <> 'provider' or severity <> 'critical'
  ),
  constraint document_findings_resolution_agrees check (
    (resolved_by is null and resolved_at is null)
    or (resolved_by is not null and resolved_at is not null)
  )
);

create index if not exists document_findings_version_idx
  on document_findings (document_version_id)
  where document_version_id is not null;

create index if not exists document_findings_requirement_idx
  on document_findings (requirement_instance_id)
  where requirement_instance_id is not null;

-- The reviewer's queue and the manifest's blocker check: open problems only.
create index if not exists document_findings_open_issue_idx
  on document_findings (document_version_id, severity)
  where resolved_by is null and outcome = 'issue';

-- from 0029_whatsapp_send_mode.sql
create index if not exists whatsapp_messages_sent_as_idx
  on whatsapp_messages (contact_id, sent_as)
  where sent_as = 'template';

-- from 0030_company_data_origin.sql
create index if not exists companies_data_origin_idx
  on companies (data_origin)
  where data_origin <> 'client';

-- from 0031_whatsapp_message_media.sql
create table if not exists whatsapp_message_media (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references whatsapp_messages(id) on delete cascade,

  -- WOZTELL's own identifier for the media. The only handle we have, and the
  -- only thing a future download could be issued against.
  provider_media_id text not null,

  -- WOZTELL's vocabulary, stored as it arrives (documented payloads use
  -- uppercase, e.g. 'VIDEO'). Deliberately unconstrained: the webhook
  -- documentation shows one media example, so any CHECK here would be a guess
  -- at the full set and would reject a real message rather than record it.
  media_type text not null,

  -- Order within the message. A client can attach several files, and "the third
  -- one" has to stay the third one.
  position integer not null check (position >= 0),

  -- Set if this media ever becomes a document. Null on every row today.
  -- on delete set null: losing the document must not erase the record that the
  -- client sent something.
  document_id uuid references documents(id) on delete set null,

  created_at timestamptz not null default now(),

  -- One row per attachment per message. A redelivered webhook re-records the
  -- same attachments, and two rows for one file would show the client sending it
  -- twice.
  constraint whatsapp_message_media_uidx unique (message_id, provider_media_id, position)
);

create index if not exists whatsapp_message_media_message_idx
  on whatsapp_message_media (message_id);

-- Finding media nobody has turned into a document yet: the staff queue, and the
-- backlog that will exist the moment a download endpoint is available.
create index if not exists whatsapp_message_media_unattached_idx
  on whatsapp_message_media (created_at)
  where document_id is null;

-- from 0078_whatsapp_manual_intake.sql (historical media stays legacy)
alter table whatsapp_messages add column if not exists mapping_revision integer not null default 0 check (mapping_revision >= 0);
alter table whatsapp_message_media add column if not exists provider_media_kind text not null default 'legacy-wa-media' check (provider_media_kind in ('file','legacy-wa-media'));
alter table whatsapp_message_media add column if not exists intake_intent_id uuid references document_upload_intents(id) on delete restrict;
create index if not exists whatsapp_unmatched_receipt_idx on whatsapp_webhook_events ((coalesce(payload->'data'->>'messageId',payload->>'messageId')),received_at) where provider='woztell' and signature_valid and processing_status='ignored';

-- from 0032_package_handoffs_and_returns.sql
create table if not exists package_handoffs (
  id uuid primary key default gen_random_uuid(),
  case_id uuid not null references annual_return_cases(id) on delete restrict,

  -- The approval this handoff carries. Both the hash and the payload it was
  -- computed over: the payload so a later reader can recompute and verify rather
  -- than trust, and the hash so a comparison is cheap.
  manifest_sha256 text not null check (manifest_sha256 ~ '^[0-9a-f]{64}$'),
  manifest_payload text not null,

  -- Who approved the package, and who released it. Deliberately two columns:
  -- approving a package and handing it to an outside party are different acts,
  -- and a firm may well want them to be different people.
  approved_by uuid not null references users(id),
  released_by uuid not null references users(id),

  status text not null default 'prepared' check (
    status in ('prepared', 'transmitted', 'acknowledged', 'returned', 'failed', 'cancelled')
  ),

  -- Null until something actually transmits. That is every row today.
  transmitted_at timestamptz,
  -- The destination's own identifier for the submission, when it gives one.
  destination_reference text,
  last_error_code text,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),

  -- A status that claims transmission must carry the moment it happened, or
  -- "has this been sent" has two answers that can disagree.
  constraint package_handoffs_transmission_agrees check (
    (status in ('prepared', 'failed', 'cancelled') and transmitted_at is null)
    or (status in ('transmitted', 'acknowledged', 'returned') and transmitted_at is not null)
  )
);

-- One live handoff per case. A second prepared package for a case already out
-- with the agent is a mistake, not a second filing; the partial predicate lets a
-- cancelled or failed one be replaced.
create unique index if not exists package_handoffs_live_uidx
  on package_handoffs (case_id)
  where status in ('prepared', 'transmitted', 'acknowledged');

create index if not exists package_handoffs_status_idx
  on package_handoffs (status, created_at desc);

-- What came back.
--
-- A return is evidence about a handoff, so it points at one. It may also carry a
-- document -- the stamped filing, a receipt -- which goes through the ordinary
-- document pipeline and therefore the ordinary malware gate.
create table if not exists handoff_returns (
  id uuid primary key default gen_random_uuid(),
  handoff_id uuid not null references package_handoffs(id) on delete restrict,

  -- Null when no document accompanied the return, and null for a return nobody
  -- could match to material we sent. An unmatched return is precisely the
  -- exception this table exists to surface; discarding it would make the anomaly
  -- invisible.
  document_id uuid references documents(id) on delete set null,

  outcome text not null check (
    outcome in ('accepted', 'rejected', 'partial', 'unmatched')
  ),
  -- The agent's own words, kept verbatim. Never parsed into a decision.
  detail text,
  -- Whether the returned material corresponds to the manifest that was sent.
  -- Null means nobody has checked yet, which is different from checked-and-fine.
  reconciled_at timestamptz,
  reconciled_by uuid references users(id),

  received_at timestamptz not null default now(),
  created_at timestamptz not null default now(),

  constraint handoff_returns_reconciliation_agrees check (
    (reconciled_by is null and reconciled_at is null)
    or (reconciled_by is not null and reconciled_at is not null)
  )
);

create index if not exists handoff_returns_handoff_idx
  on handoff_returns (handoff_id, received_at desc);

-- The exception queue: returns nobody has reconciled, and returns that came back
-- rejected. Both need a person.
create index if not exists handoff_returns_open_idx
  on handoff_returns (received_at)
  where reconciled_at is null or outcome in ('rejected', 'partial', 'unmatched');

-- Phase F: the scheduled tick leaves a trace.
--
-- The 5-minute cron's entire record used to be one console.log into the
-- Cloudflare log stream: ephemeral, needs a person to go and look, and not
-- readable by the product. So a cron that stopped firing -- or, under
-- BLOCKED_INTEGRATION: deployment-runtime, one that never registered at all --
-- left every screen looking normal, because every screen reads tables a human
-- writes to. The first real signal would be a missed statutory deadline.
create table if not exists maintenance_runs (
  id uuid primary key default gen_random_uuid(),

  -- The tick the trigger asked for, distinct from when the work actually
  -- started. Firing late and running slowly are different faults.
  scheduled_for timestamptz not null,
  started_at timestamptz not null,
  finished_at timestamptz not null,
  duration_ms integer not null check (duration_ms >= 0),

  -- succeeded: every pass ran. partial: the run completed and named which
  -- passes threw. failed: it did not get far enough to have passes.
  outcome text not null check (outcome in ('succeeded', 'partial', 'failed')),

  -- The whole ScheduledMaintenanceResult. `null` inside it keeps meaning "this
  -- pass produced no information", which is the distinction from `0` that the
  -- result type exists to preserve.
  --
  -- Nullable, with the constraint below saying when. `not null` made a `failed`
  -- run -- one that died before it had any passes -- impossible to insert, which
  -- is exactly the run this table exists to capture.
  passes jsonb,

  failed_passes text[] not null default '{}',
  -- Message only, never a thrown value: it can carry a provider payload or a
  -- connection string, and this row is read by a screen.
  failure_summary text,

  -- So a lost cron can be told apart from a deployment nobody has invoked. An
  -- operator running the entrypoint by hand must not make the schedule look
  -- alive.
  trigger_source text not null default 'scheduled'
    check (trigger_source in ('scheduled', 'manual')),

  created_at timestamptz not null default now(),

  constraint maintenance_runs_finished_after_started check (finished_at >= started_at),

  -- `failed` is deliberately unconstrained: a run that died before assembling
  -- its passes has none to name.
  constraint maintenance_runs_outcome_agrees check (
    (outcome = 'succeeded' and cardinality(failed_passes) = 0)
    or (outcome = 'partial' and cardinality(failed_passes) > 0)
    or outcome = 'failed'
  ),

  -- A run that reached its passes must record them. Only `failed` may have none.
  constraint maintenance_runs_passes_present check (
    (outcome in ('succeeded', 'partial') and passes is not null)
    or outcome = 'failed'
  )
);

create index if not exists maintenance_runs_recent_idx
  on maintenance_runs (scheduled_for desc);

-- from 0034_notification_outbox_dispatch_marker.sql

-- Mirrored so a database built from this file matches one built from the
-- migrations. Narrower than notification_outbox_stranded_idx, which already
-- covers (updated_at) where status = 'processing' and therefore serves
-- failStranded's marker arm too -- this exists because the migration creates it,
-- and schema.sql is the canonical fresh-database schema, not a summary of it.
create index if not exists notification_outbox_dispatch_marker_idx
  on notification_outbox (updated_at)
  where status = 'processing' and dispatch_started_attempt is not null;

-- from 0069_restore_maintenance_job_contract.sql: historical per-job registry.
create table if not exists maintenance_job_runs (
  id uuid primary key default gen_random_uuid(),
  scheduled_for timestamptz not null,
  -- Union of both lineages plus the proactive and document maintenance jobs.
  -- A fresh database never had the three historical kinds and production always
  -- did; 0085 and 0105 widen this list rather than narrowing production, which
  -- would fail on any row that already recorded one of them.
  job_kind text not null check (job_kind in (
    'evaluateEscalations','settleNotificationAttempts','redactNotifications',
    'escalateStalledQuarantine','runBulkOperations','drainInboundMediaDownloads',
    'runNarImportStageJobs','runBulkAssignments',
    'runReminderSweeps','dispatchNotifications','runDocumentPipeline',
    'cleanupExpiredUploads','runDocumentAnalysis'
  )),
  trigger_source text not null check (trigger_source in ('scheduled','manual')),
  run_id text not null,
  lease_token uuid not null default gen_random_uuid() unique,
  state text not null check (state in ('claimed','started','succeeded','failed','unknown')),
  claimed_at timestamptz not null,
  lease_expires_at timestamptz not null,
  started_at timestamptz,
  finished_at timestamptz,
  created_at timestamptz not null default now(),
  constraint maintenance_job_started_check check (state='claimed' or started_at is not null)
);
create unique index if not exists maintenance_job_scheduled_once_idx
  on maintenance_job_runs (scheduled_for,job_kind) where trigger_source='scheduled';
create index if not exists maintenance_job_unresolved_idx
  on maintenance_job_runs (lease_expires_at) where state in ('claimed','started');

-- from 0070_payment_evidence_entries.sql
-- Additive only. No historical status, amount, date or receipt is invented.
create table if not exists payment_evidence_entries (
  id uuid primary key default gen_random_uuid(),
  payment_id uuid not null references payments(id) on delete cascade,
  case_id uuid not null references annual_return_cases(id) on delete cascade,
  document_id uuid not null references documents(id),
  proof_version_id uuid not null unique references document_versions(id),
  proof_sha256 text not null check (proof_sha256 ~ '^[0-9a-f]{64}$'),
  amount numeric(14,2) not null check (amount > 0),
  currency text not null default 'HKD' check (currency='HKD'),
  received_on date not null,
  reference text check (reference is null or length(reference) between 1 and 200),
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  recorded_by uuid not null references users(id),
  recorded_at timestamptz not null default now(),
  reviewed_by uuid references users(id),
  reviewed_at timestamptz,
  reason_code text check (reason_code in ('unreadable','amount_mismatch','date_mismatch','duplicate_proof','wrong_account','other')),
  reason_text text check (reason_text is null or length(btrim(reason_text)) between 1 and 500),
  check ((status='pending' and reviewed_by is null and reviewed_at is null)
    or (status<>'pending' and reviewed_by is not null and reviewed_at is not null)),
  check (status<>'rejected' or (reason_code is not null and reason_text is not null))
);
create unique index if not exists payment_evidence_active_hash_uidx on payment_evidence_entries(proof_sha256) where status in ('pending','verified');
create index if not exists payment_evidence_case_idx on payment_evidence_entries(case_id,payment_id,recorded_at);

-- from 0071_staff_admin_contract.sql
-- Forward-only existing-staff maintenance. No Auth identities, invitations or grants.
alter table staff_profiles add column if not exists access_revision integer not null default 1 check(access_revision>0);
create table if not exists staff_access_events (
  id uuid primary key default gen_random_uuid(),
  target_user_id uuid not null references users(id) on delete restrict,
  actor_user_id uuid not null references users(id) on delete restrict,
  event_type text not null check(event_type in ('linked','access_changed','disabled')),
  old_role text,
  new_role text,
  old_team_id uuid,
  new_team_id uuid,
  handover_operation_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists staff_access_events_target_idx on staff_access_events(target_user_id,created_at desc);

-- Separate from notification outbox; no external side effects or historical rewrites.
create table bulk_selection_snapshots (
 id uuid primary key default gen_random_uuid(), actor_user_id uuid not null references users(id),
 auth_user_id text not null, resource text not null check(resource in ('annual_return_case','work_item','client_company','document')),
 filters jsonb not null, items jsonb not null check(jsonb_typeof(items)='array'), snapshot_hash text not null,
 created_at timestamptz not null default now(), expires_at timestamptz not null default(now()+interval '30 minutes')
);
create table bulk_operation_previews (
 id uuid primary key default gen_random_uuid(), actor_user_id uuid not null references users(id),auth_user_id text not null,
 resource text not null check(resource in ('annual_return_case','work_item','client_company','document')), assignment jsonb not null,items jsonb not null check(jsonb_typeof(items)='array'),
 payload_hash text not null,created_at timestamptz not null default now(),expires_at timestamptz not null default(now()+interval '30 minutes')
);
create table bulk_operation_jobs (
 id uuid primary key default gen_random_uuid(),preview_id uuid not null references bulk_operation_previews(id),
 actor_user_id uuid not null references users(id),auth_user_id text not null,idempotency_key text not null,payload_hash text not null,
 resource text not null check(resource in ('annual_return_case','work_item','client_company','document')),assignment jsonb not null,total integer not null check(total>=0),
 state text not null default 'queued' check(state in ('queued','running','completed','partial','cancelled')),
 lease_token uuid,lease_until timestamptz,cancel_requested boolean not null default false,
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 unique(actor_user_id,idempotency_key)
);
create table bulk_operation_job_items (
 job_id uuid not null references bulk_operation_jobs(id),ordinal integer not null check(ordinal>=0),resource_id uuid not null,expected_version text not null,
 state text not null default 'pending' check(state in ('pending','succeeded','forbidden','locked','conflict','failed','unknown','cancelled')),
 reason text,retryable boolean not null default false,attempts integer not null default 0 check(attempts>=0),
 result jsonb,started_at timestamptz,finished_at timestamptz,
 primary key(job_id,ordinal),unique(job_id,resource_id)
);
create index bulk_operation_jobs_owner_idx on bulk_operation_jobs(actor_user_id,created_at desc,id);
create index bulk_operation_jobs_pending_idx on bulk_operation_jobs(state,lease_until) where state in ('queued','running');
create index bulk_operation_items_pending_idx on bulk_operation_job_items(job_id,ordinal) where state='pending';
-- Enforce snapshots' immutability in the database, not only in application conventions.
create function reject_bulk_snapshot_update() returns trigger language plpgsql as $$begin raise exception 'Bulk snapshots and previews are immutable'; end$$;
create trigger bulk_selection_snapshots_immutable before update on bulk_selection_snapshots for each row execute function reject_bulk_snapshot_update();
create trigger bulk_operation_previews_immutable before update on bulk_operation_previews for each row execute function reject_bulk_snapshot_update();

-- Reviewed NAR apply is additive; legacy chosen years remain unknown, never inferred.
alter table nar_import_batches add column return_year integer check(return_year between 1900 and 2100);
alter table annual_return_cases add column import_origin text check(import_origin in ('client','historical'));
create index annual_return_cases_historical_import_idx on annual_return_cases(id) where import_origin='historical';
create table nar_mapping_events (
 id uuid primary key default gen_random_uuid(),source_system text not null,external_client_id text not null,
 before_company_id uuid references companies(id),after_company_id uuid not null references companies(id),
 actor_user_id uuid not null references users(id),created_at timestamptz not null default now()
);
create table nar_apply_previews (
 id uuid primary key default gen_random_uuid(),batch_id uuid not null references nar_import_batches(id),
 actor_user_id uuid not null references users(id),auth_user_id text not null,items jsonb not null check(jsonb_typeof(items)='array'),
 payload_hash text not null,created_at timestamptz not null default now(),expires_at timestamptz not null default(now()+interval '30 minutes')
);
create trigger nar_apply_previews_immutable before update on nar_apply_previews for each row execute function reject_bulk_snapshot_update();
create table nar_apply_jobs (
 id uuid primary key default gen_random_uuid(),preview_id uuid not null references nar_apply_previews(id),batch_id uuid not null references nar_import_batches(id),
 actor_user_id uuid not null references users(id),auth_user_id text not null,idempotency_key text not null,payload_hash text not null,
 state text not null default 'queued' check(state in ('queued','running','completed','partial','cancelled')),
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),unique(actor_user_id,idempotency_key)
);
create table nar_apply_job_items (
 job_id uuid not null references nar_apply_jobs(id),row_id uuid not null references nar_import_rows(id),ordinal integer not null,
 snapshot jsonb not null,state text not null default 'pending' check(state in ('pending','applied','conflict','failed','cancelled')),
 reason text,attempts integer not null default 0,case_id uuid references annual_return_cases(id),finished_at timestamptz,
 primary key(job_id,row_id),unique(job_id,ordinal)
);
create table nar_apply_journal (
 id uuid primary key default gen_random_uuid(),job_id uuid not null references nar_apply_jobs(id),batch_id uuid not null references nar_import_batches(id),
 row_id uuid not null references nar_import_rows(id),case_id uuid not null references annual_return_cases(id),
 actor_user_id uuid not null references users(id),before_value jsonb,after_value jsonb not null,after_revision text not null,
 command text not null check(command in ('create','update','unchanged','already_applied')),created_at timestamptz not null default now(),unique(job_id,row_id)
);
create index nar_apply_jobs_owner_idx on nar_apply_jobs(actor_user_id,created_at desc,id);
create index nar_apply_items_pending_idx on nar_apply_job_items(job_id,ordinal) where state='pending';

-- Explicit legacy-year review; no filename inference or backfill.
create table nar_batch_review_events (
 id uuid primary key default gen_random_uuid(),batch_id uuid not null references nar_import_batches(id),
 actor_user_id uuid not null references users(id),before_year integer,after_year integer not null check(after_year between 1900 and 2100),
 expected_version text not null,reason text not null check(length(btrim(reason))>=10),created_at timestamptz not null default now()
);
create index nar_batch_review_events_batch_idx on nar_batch_review_events(batch_id,created_at,id);

-- Add exact scan/job/review identities without certifying historical verdicts.
-- NULL remains unknown. No scan, review, migration history or receipt backfill.
alter table document_upload_intents
  add column if not exists scan_document_version_id uuid
    references document_versions(id) on delete set null;
alter table document_scan_jobs
  add column if not exists document_version_id uuid
    references document_versions(id) on delete set null;
alter table documents
  add column if not exists reviewed_document_version_id uuid
    references document_versions(id) on delete set null;
create index if not exists document_scan_jobs_version_idx
  on document_scan_jobs(document_version_id) where document_version_id is not null;

-- 0079: preserve existing assignment payloads and add daily maintenance action identity.
alter table bulk_operation_previews add column action_key text not null default 'assignment' check(action_key in ('assignment','client_maintenance','document_assignment','document_return_draft','document_list_export','follow_up_draft','payment_list_export'));
alter table bulk_operation_jobs add column action_key text not null default 'assignment' check(action_key in ('assignment','client_maintenance','document_assignment','document_return_draft','document_list_export','follow_up_draft','payment_list_export'));

-- Forward-only facts. Legacy NULL is unknown; never invent a receipt or scan.
alter table package_handoffs
  add column delivery_fact text check(delivery_fact in ('prepared','exported','manual_recorded','provider_accepted','unknown')),
  add column exported_at timestamptz,
  add column exported_by uuid references users(id),
  add column manual_recorded_at timestamptz,
  add column manual_recorded_by uuid references users(id),
  add column manual_occurred_at timestamptz,
  add column manual_reference text,
  add column manual_note text,
  add column manual_evidence_document_id uuid references documents(id),
  add column manual_evidence_version_id uuid references document_versions(id),
  add constraint handoff_export_actor_agrees check((exported_at is null)=(exported_by is null)),
  add constraint handoff_manual_actor_agrees check((manual_recorded_at is null)=(manual_recorded_by is null)),
  add constraint handoff_manual_evidence_agrees check((manual_evidence_document_id is null)=(manual_evidence_version_id is null)),
  add constraint handoff_manual_fact_agrees check(delivery_fact is distinct from 'manual_recorded' or (
    manual_recorded_by is not null and manual_occurred_at is not null
    and length(btrim(manual_reference))>0 and length(btrim(manual_note))>0
    and destination_reference is null));

-- Duplicate history is a deployment blocker: unique creation refuses it,
-- rather than deleting or rewriting any existing approval.
create unique index package_handoffs_manifest_uidx on package_handoffs(case_id,manifest_sha256);
create or replace function preserve_handoff_manifest() returns trigger language plpgsql as $$
begin
  if row(new.case_id,new.manifest_sha256,new.manifest_payload,new.approved_by)
    is distinct from row(old.case_id,old.manifest_sha256,old.manifest_payload,old.approved_by) then
    raise exception 'Approved handoff manifest is immutable';
  end if;
  return new;
end $$;
create trigger package_handoffs_manifest_immutable before update on package_handoffs
  for each row execute function preserve_handoff_manifest();

alter table handoff_returns
  add column source text check(source in ('manual','provider')),
  add column recorded_by uuid references users(id),
  add column external_reference text,
  add column returned_manifest_sha256 text check(returned_manifest_sha256 ~ '^[0-9a-f]{64}$'),
  add column reported_outcome text check(reported_outcome in ('accepted','rejected','partial','unmatched')),
  add column document_version_id uuid references document_versions(id),
  add column idempotency_key uuid,
  add column payload_sha256 text check(payload_sha256 ~ '^[0-9a-f]{64}$'),
  add column reconciliation_note text;
create unique index handoff_returns_idempotency_uidx on handoff_returns(handoff_id,idempotency_key) where idempotency_key is not null;

-- Idempotency belongs to the active attempt, not every immutable historical approval.
-- Unknown results (including legacy NULL) remain outstanding and cannot be retried.
drop index package_handoffs_manifest_uidx;
create unique index package_handoffs_manifest_uidx on package_handoffs(case_id,manifest_sha256)
  where status in ('prepared','transmitted','acknowledged') or delivery_fact='unknown'
    or (delivery_fact is null and status not in ('cancelled','returned'));
drop index package_handoffs_live_uidx;
create unique index package_handoffs_live_uidx on package_handoffs(case_id)
  where status in ('prepared','transmitted','acknowledged') or delivery_fact='unknown'
    or (delivery_fact is null and status not in ('cancelled','returned'));

-- Revision 1 identifies the currently observed template, not invented old history.
alter table checklist_templates add column revision integer not null default 1 check(revision>0);
alter table annual_return_cases
  add column checklist_template_source_id uuid,
  add column checklist_template_revision integer check(checklist_template_revision>0),
  add column checklist_template_snapshot jsonb,
  add constraint case_template_snapshot_agrees check(
    (checklist_template_source_id is null and checklist_template_revision is null and checklist_template_snapshot is null)
    or (checklist_template_source_id is not null and checklist_template_revision is not null and checklist_template_snapshot is not null));
create index annual_return_case_template_source_idx on annual_return_cases(checklist_template_source_id,id)
  where checklist_template_source_id is not null;
create function preserve_case_template_snapshot() returns trigger language plpgsql as $$
begin
  if row(new.checklist_template_source_id,new.checklist_template_revision,new.checklist_template_snapshot)
    is distinct from row(old.checklist_template_source_id,old.checklist_template_revision,old.checklist_template_snapshot) then
    raise exception 'Case creation template snapshot is immutable';
  end if;
  return new;
end $$;
create trigger annual_return_case_template_immutable before update on annual_return_cases
  for each row execute function preserve_case_template_snapshot();

-- Migration 0083: public request-access review queue (invite-only onboarding).
-- Not an identity source; administrators invite separately through Neon Auth.
create table request_access_requests (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null check (char_length(name) between 1 and 120),
  email text not null check (
    char_length(email) <= 254
    and email ~* '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
  ),
  firm text not null check (char_length(firm) between 1 and 160),
  team text check (team is null or char_length(team) between 1 and 160),
  message text check (message is null or char_length(message) <= 2000),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  reviewed_by text,
  reviewed_at timestamptz,
  constraint request_access_review_agrees check (
    (status = 'pending' and reviewed_by is null and reviewed_at is null)
    or (status <> 'pending' and reviewed_by is not null and reviewed_at is not null)
  )
);
create unique index request_access_pending_email_uidx
  on request_access_requests (lower(email))
  where status = 'pending';
create index request_access_created_idx
  on request_access_requests (created_at desc);

-- Migration 0084: record the manual invitation and access handoff separately.
alter table request_access_requests
  add column onboarding_completed_at timestamptz,
  add column onboarding_completed_by text,
  add constraint request_access_onboarding_completion_agrees check (
    (onboarding_completed_at is null and onboarding_completed_by is null)
    or (
      status = 'approved'
      and onboarding_completed_at is not null
      and onboarding_completed_by is not null
      and btrim(onboarding_completed_by) <> ''
      and onboarding_completed_at >= reviewed_at
    )
  );
create index request_access_review_queue_idx
  on request_access_requests (created_at, id)
  where status = 'pending';
create index request_access_onboarding_queue_idx
  on request_access_requests (created_at, id)
  where status = 'approved' and onboarding_completed_at is null;

-- from 0087_company_reminder_activation.sql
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

-- from 0088_portfolio_follow_ups.sql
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

-- from 0089_tenant_trust.sql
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

-- from 0090_guided_firm_migration.sql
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

-- from 0091_client_response_requests.sql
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

-- from 0092_pilot_scorecard.sql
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

-- from 0093_pilot_activation_controls.sql

-- Operator approval bound to one enrolled workspace, environment, capability and
-- non-secret provider fingerprint. No credential or message body belongs here.
create table if not exists pilot_activation_approvals (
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
create index if not exists pilot_activation_latest_idx
  on pilot_activation_approvals (workspace_id, capability, approved_at desc, id desc);
create unique index if not exists pilot_activation_open_idx
  on pilot_activation_approvals (workspace_id, capability) where revoked_at is null;

-- An append-only application history. No recipient address or message body.
create table if not exists pilot_email_simulations (
  id uuid primary key default gen_random_uuid(),
  approval_id uuid not null references pilot_activation_approvals(id) on delete restrict,
  actor_user_id uuid not null references users(id) on delete restrict,
  stage text not null check (stage in ('simulated','isolated_provider','pilot_recipients')),
  simulated_count integer not null check (simulated_count between 1 and 5),
  created_at timestamptz not null default clock_timestamp()
);
create index if not exists pilot_simulations_approval_idx on pilot_email_simulations(approval_id, created_at desc);

-- One-time invitation of a test staff identity. Only a SHA-256 token hash is
-- stored. Acceptance binds an already verified Neon Auth identity; this table
-- never stores provider passwords or raw invitation links.
create table if not exists staff_identity_invitations (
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
create unique index if not exists staff_invitation_open_email_uidx
  on staff_identity_invitations (lower(email))
  where accepted_at is null and revoked_at is null;
create index if not exists staff_invitation_created_idx
  on staff_identity_invitations (created_at desc, id desc);

revoke all on pilot_activation_approvals, pilot_email_simulations, staff_identity_invitations from public;

-- from 0094_pilot_live_email_readiness.sql

-- G2: one internal live-email readiness approval. This lane is separate from
-- customer notifications, company reminders, contacts and Neon Auth messages.
create table if not exists pilot_live_email_approvals (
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
create index if not exists pilot_live_approval_latest_idx
  on pilot_live_email_approvals (workspace_id, approved_at desc, id desc);
create unique index if not exists pilot_live_approval_open_idx
  on pilot_live_email_approvals (workspace_id)
  where revoked_at is null and consumed_at is null;

-- One provider attempt at most per approval. `sending` is durable before the
-- network call. An interrupted attempt is never automatically sent again.
create table if not exists pilot_live_email_messages (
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
create index if not exists pilot_live_messages_latest_idx
  on pilot_live_email_messages (workspace_id, created_at desc, id desc);
create index if not exists pilot_live_messages_quota_idx
  on pilot_live_email_messages (workspace_id, created_at desc);

-- Append-only provider status evidence. No recipient, body, headers or raw
-- provider response is stored here.
create table if not exists pilot_live_email_events (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references pilot_live_email_messages(id) on delete restrict,
  event_type text not null check (
    event_type in ('accepted', 'delivered', 'bounced', 'complained', 'suppressed', 'failed')
  ),
  provider_event_id text not null unique check (char_length(provider_event_id) between 1 and 200),
  occurred_at timestamptz not null default clock_timestamp()
);
create index if not exists pilot_live_events_message_idx
  on pilot_live_email_events (message_id, occurred_at desc, id desc);

-- Bounced, complained or provider-suppressed internal addresses cannot receive
-- another readiness test until an operator reviews retention and removes them.
create table if not exists pilot_live_email_suppressions (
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

-- from 0095_commercial_control_plane.sql
-- Phase H: per-firm commercial control plane. Observe-only for entitlements;
-- no row in these tables sends email, changes a company, or enforces a limit.
create table if not exists commercial_subscriptions (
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

create table if not exists commercial_subscription_events (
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
create index if not exists commercial_subscription_events_workspace_idx
  on commercial_subscription_events (workspace_id, seq desc);

create table if not exists commercial_invoices (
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
create index if not exists commercial_invoices_workspace_idx
  on commercial_invoices (workspace_id, created_at desc, id desc);

create table if not exists commercial_payment_records (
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
create index if not exists commercial_payment_records_invoice_idx
  on commercial_payment_records (invoice_id, submitted_at desc, id desc);

create table if not exists commercial_credit_notes (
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
create index if not exists commercial_credit_notes_invoice_idx
  on commercial_credit_notes (invoice_id, created_at desc, id desc);

create table if not exists commercial_collection_events (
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
create index if not exists commercial_collection_events_invoice_idx
  on commercial_collection_events (invoice_id, seq desc);
create index if not exists commercial_collection_events_workspace_idx
  on commercial_collection_events (workspace_id, seq desc);

create table if not exists commercial_usage_snapshots (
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
create index if not exists commercial_usage_snapshots_workspace_idx
  on commercial_usage_snapshots (workspace_id, period_start desc);

revoke all on commercial_subscriptions, commercial_subscription_events,
  commercial_invoices, commercial_payment_records, commercial_credit_notes,
  commercial_collection_events, commercial_usage_snapshots from public;

-- from 0096_mock_checkout.sql
-- Isolated mock billing. No card data, live provider, outbound work or entitlement changes.
create unique index if not exists commercial_invoice_workspace_id_uidx
  on commercial_invoices (workspace_id, id);

create table if not exists commercial_checkout_sessions (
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
create unique index if not exists commercial_checkout_active_uidx
  on commercial_checkout_sessions (workspace_id, invoice_id) where status in ('open','settled');
create index if not exists commercial_checkout_history_idx
  on commercial_checkout_sessions (workspace_id, invoice_id, created_at desc);

-- Store only a digest and normalized evidence. A mismatched session cannot be linked by FK.
create table if not exists commercial_checkout_receipts (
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
create unique index if not exists commercial_checkout_first_receipt_uidx
  on commercial_checkout_receipts (workspace_id, provider, event_id) where disposition <> 'conflict';
create unique index if not exists commercial_checkout_settled_session_uidx
  on commercial_checkout_receipts (workspace_id, session_id) where disposition = 'settled';
create index if not exists commercial_checkout_receipt_history_idx
  on commercial_checkout_receipts (workspace_id, received_at desc);

create table if not exists commercial_checkout_exceptions (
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
create index if not exists commercial_checkout_review_idx
  on commercial_checkout_exceptions (workspace_id, acknowledged_at nulls first);
revoke all on commercial_checkout_sessions, commercial_checkout_receipts,
  commercial_checkout_exceptions from public;

-- from 0097_provider_checkout.sql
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

-- from 0099_chunked_upload_staging.sql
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

-- from 0100_checkout_expiry_and_reversals.sql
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

-- from 0101_notification_email_suppressions.sql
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

-- from 0102_dispute_won_restores_balance.sql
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

-- from 0103_checkout_after_reversal.sql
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

-- from 0104_upload_object_cleanup.sql
-- Expiry marks an upload intent dead, but deleting its stored object is a
-- separate external side effect. Track that second fact on the row so a failed
-- or interrupted storage deletion remains retryable without repeating forever
-- after it succeeds.
alter table document_upload_intents add column if not exists object_deleted_at timestamptz;

create index if not exists document_upload_intents_object_cleanup_idx
  on document_upload_intents (expires_at, id)
  where status = 'expired' and document_id is null and object_deleted_at is null;
