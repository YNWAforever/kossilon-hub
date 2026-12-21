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
