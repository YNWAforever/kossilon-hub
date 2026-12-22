set local lock_timeout = '5s';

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
