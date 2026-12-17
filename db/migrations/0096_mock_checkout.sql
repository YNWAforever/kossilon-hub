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
