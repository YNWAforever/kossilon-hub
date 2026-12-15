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
