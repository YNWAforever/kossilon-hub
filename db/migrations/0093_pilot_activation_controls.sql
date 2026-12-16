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
