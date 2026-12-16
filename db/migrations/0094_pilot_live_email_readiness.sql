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
