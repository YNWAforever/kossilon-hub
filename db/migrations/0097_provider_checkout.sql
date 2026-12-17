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
