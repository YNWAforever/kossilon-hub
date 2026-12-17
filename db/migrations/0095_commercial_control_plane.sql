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
