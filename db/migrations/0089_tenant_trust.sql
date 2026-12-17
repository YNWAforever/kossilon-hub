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
