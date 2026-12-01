-- 0086: renewal-period reminder history for service subscriptions.
--
-- 0018 recorded one `service_subscription_reminder_events` row per
-- (subscription, milestone), with no renewal period in the key. The code that
-- shipped with it leaned on that key in two places, and both were wrong: after
-- a renewal the same milestone could never fire again (year one's unique row
-- suppressed year two), and a milestone skipped for a missing contact was
-- marked fired before the contact check, so it was never retried.
--
-- The table below keys history by the renewal period a reminder belongs to.
-- `queued` means "this milestone for this period has been queued or sent, or is
-- still in the dispatcher's retry budget"; `legacy_hold` means "a send for this
-- period probably went out, but the evidence cannot pin it to a period, so do
-- not send another one".
--
-- Rollout compatibility is carried by the two triggers, not by either build
-- knowing about the other:
--
--   * record_service_subscription_reminder_period fills the new table from an
--     outbox insert, so the OLD build keeps leaving the history the NEW build
--     needs while it is still the one running (it only knows how to insert
--     outbox rows).
--   * mirror_service_subscription_reminder_event keeps the legacy
--     (subscription, milestone) table populated, so a ROLLBACK to the old build
--     still sees a fired milestone instead of replaying the reminder.
--
-- Backfill classification, in order of what the evidence proves:
--
--   * cancelled outbox rows are provable skips: never held, never counted.
--   * sent / pending / processing rows, and failed rows that still have
--     attempts left with no dispatch marker, are live: the dispatcher can still
--     deliver them, so they are recorded as `queued` (the old reminder is still
--     in flight; the new build must not queue a second one).
--   * a terminal failure is ambiguous whenever the outcome could be "already
--     delivered": last_error_code = 'dispatch_outcome_unknown', or a dispatch
--     marker is still set, or the row has been redacted so its error code is
--     gone. A marker is NOT required for the first case -- the dispatcher also
--     records that code after clearing the marker. Ambiguous rows are held
--     against the subscription's CURRENT period only; pinning an unprovable
--     send to a historical date would be inventing evidence.
--   * a recorded provider error is NOT proof of non-delivery either: when the
--     provider accepted a message and the failure happened afterwards, the
--     dispatcher settles the row as terminal with that error code, and the
--     client already has the message. Only 'dispatch_stranded' proves nothing
--     was sent -- failStranded writes it only when no dispatch marker exists
--     and no attempts remain, i.e. no transport call ever began. Every other
--     terminal failure keeps the period held for a human to resolve.
--   * a legacy event row with no outbox row left to explain it (aged,
--     redacted, unmatched key) is treated as a probable send and held against
--     the current period -- unless a skipped-contact timeline event for that
--     subscription and milestone exists and no send evidence contradicts it, in
--     which case it is released for the new build to retry.
--
-- Deterministic idempotency keys are only trusted when they bind to the row's
-- own company and notification_type and carry a strictly valid calendar date.
-- Malformed or mismatched keys are never parsed for identity; the row falls
-- back to explicit payload evidence, or is left alone.
--
-- Replay-safe by construction: every object is created idempotently, every
-- backfill is ON CONFLICT DO NOTHING, and this migration deletes or rewrites
-- nothing. Re-running it after a manual drop rebuilds the same rows from the
-- outbox instead of adding new ones.
--
-- Rollback note: the DDL is forward-only (db-migrate.ts never reverses it). If
-- an operator ever has to remove this table by hand, drop the two triggers
-- first -- an outbox insert would otherwise fail against a missing table.
set local lock_timeout = '5s';

lock table notification_outbox in share row exclusive mode;
lock table service_subscription_reminder_events in share row exclusive mode;

create table if not exists service_subscription_reminder_periods (
  subscription_id uuid not null references service_subscriptions(id) on delete cascade,
  renewal_date date not null,
  milestone text not null check (milestone in ('1_month', '2_week', '1_week')),
  outcome text not null check (outcome in ('queued', 'legacy_hold')),
  created_at timestamptz not null default now(),
  primary key (subscription_id, renewal_date, milestone)
);

-- Tolerant date parse for the backfill below: a malformed or impossible date in
-- a hand-written outbox row must not abort a migration that other rows need.
-- TEMPORARY-schema only; the triggers below do their own bounded cast.
create or replace function pg_temp.strict_subscription_reminder_date(value text)
returns date
language plpgsql
as $date$
begin
  return value::date;
exception when others then
  return null;
end;
$date$;

-- Fills the period table from an outbox insert. Keyed by behavior, not by build:
-- any write that queues a subscription reminder is recorded, whether it came
-- from the old build (which knows nothing about this table) or the new one
-- (which also inserts the row itself, and wins or loses the race harmlessly
-- because both writes are ON CONFLICT DO NOTHING).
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

-- Keeps the pre-0086 event table populated from period history. The old build
-- reads only that table; without this, a rollback would replay every milestone
-- the new build had queued.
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

drop trigger if exists service_subscription_reminder_period_mirror
  on service_subscription_reminder_periods;
create trigger service_subscription_reminder_period_mirror
  after insert on service_subscription_reminder_periods
  for each row execute function mirror_service_subscription_reminder_event();

drop trigger if exists notification_outbox_service_subscription_period
  on notification_outbox;
create trigger notification_outbox_service_subscription_period
  after insert on notification_outbox
  for each row execute function record_service_subscription_reminder_period();

-- One classified row per subscription-reminder outbox row that can be tied to a
-- subscription. Keyed rows carry the period from the key; legacy-key rows carry
-- no period and are held against the current one.
create temporary table reminder_outbox_evidence on commit drop as
with trusted_key as (
  select
    o.id as outbox_id,
    s.id as subscription_id,
    s.renewal_date as current_renewal_date,
    pg_temp.strict_subscription_reminder_date(split_part(o.idempotency_key, ':', 3))
      as key_renewal_date,
    split_part(o.idempotency_key, ':', 4) as milestone,
    o.status,
    o.attempt_count,
    o.max_attempts,
    o.dispatch_started_attempt,
    o.last_error_code,
    o.redacted_at,
    'keyed'::text as evidence_source
  from notification_outbox o
  join service_subscriptions s
    on s.id::text = split_part(o.idempotency_key, ':', 2)
   and s.company_id = o.company_id
   and o.notification_type = 'service_subscription_reminder_' || split_part(o.idempotency_key, ':', 4)
  where o.idempotency_key ~ '^service-subscription-reminder:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:[0-9]{4}-[0-9]{2}-[0-9]{2}:(1_month|2_week|1_week):'
    and o.notification_type like 'service_subscription_reminder_%'
)
select
  evidence.outbox_id,
  evidence.subscription_id,
  evidence.current_renewal_date,
  evidence.key_renewal_date,
  evidence.milestone,
  evidence.evidence_source,
  case
    when evidence.status = 'cancelled' then 'released'
    when evidence.status in ('sent', 'pending', 'processing') then 'queued'
    when evidence.status = 'failed'
      and evidence.attempt_count < evidence.max_attempts
      and evidence.dispatch_started_attempt is null then 'queued'
    when evidence.status = 'failed' and evidence.redacted_at is not null then 'ambiguous'
    when evidence.status = 'failed'
      and (
        evidence.last_error_code = 'dispatch_outcome_unknown'
        or evidence.dispatch_started_attempt is not null
      ) then 'ambiguous'
    when evidence.status = 'failed'
      and evidence.last_error_code = 'dispatch_stranded'
      and evidence.redacted_at is null then 'released'
    -- Terminal failures with any other recorded code are still ambiguous: the
    -- dispatcher records a failure after the provider accepted the message when
    -- only the bookkeeping broke, so the client may already have it.
    when evidence.status = 'failed' then 'ambiguous'
    else 'ambiguous'
  end as classification
from (
  select * from trusted_key
  union all
  select
    o.id,
    s.id,
    s.renewal_date,
    null::date,
    substring(o.notification_type from '^service_subscription_reminder_(1_month|2_week|1_week)$'),
    o.status,
    o.attempt_count,
    o.max_attempts,
    o.dispatch_started_attempt,
    o.last_error_code,
    o.redacted_at,
    'legacy'::text
  from notification_outbox o
  join service_subscriptions s
    on s.id::text = o.payload->>'subscriptionId'
   and s.company_id = o.company_id
  where o.notification_type ~ '^service_subscription_reminder_(1_month|2_week|1_week)$'
    and o.payload is not null
    and o.payload->>'subscriptionId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and (
      o.payload->>'milestone' is null
      or o.payload->>'milestone' = substring(o.notification_type from '^service_subscription_reminder_(1_month|2_week|1_week)$')
    )
    and not exists (select 1 from trusted_key t where t.outbox_id = o.id)
) evidence;

-- Backfill 1: proven periods. pending/processing, sent, and still-retryable
-- failures are all "handled": the old reminder is in flight or delivered.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select subscription_id, key_renewal_date, milestone, 'queued'
from reminder_outbox_evidence
where classification = 'queued'
  and key_renewal_date is not null
on conflict (subscription_id, renewal_date, milestone) do nothing;

-- Backfill 2: legacy keys with live evidence. The period is unknown, so hold
-- the current period; the old row itself may still be delivered. Keyed rows with
-- an invalid period are NOT included: an unparsable date is not evidence, and
-- holding it would be inventing a period from a malformed key.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select subscription_id, current_renewal_date, milestone, 'legacy_hold'
from reminder_outbox_evidence
where classification in ('queued', 'ambiguous')
  and key_renewal_date is null
  and evidence_source = 'legacy'
on conflict (subscription_id, renewal_date, milestone) do nothing;

-- Backfill 3: a keyed row whose outcome is ambiguous is held only when its
-- period IS the current one. A historical ambiguity cannot be replayed by the
-- new build, so it is released rather than invented into the current period.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select subscription_id, current_renewal_date, milestone, 'legacy_hold'
from reminder_outbox_evidence
where classification = 'ambiguous'
  and key_renewal_date is not null
  and key_renewal_date = current_renewal_date
on conflict (subscription_id, renewal_date, milestone) do nothing;

-- Backfill 4: legacy event-only history. The old build recorded the milestone
-- as fired BEFORE deciding whether it could send, so an event with no outbox
-- row left (aged, redacted, unmatched key) is probable-send evidence: hold the
-- current period. It is released only when a skipped-contact event proves the
-- milestone was never sent and nothing contradicts it, or when a period row /
-- outbox row already explains this milestone.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select s.id, s.renewal_date, e.milestone, 'legacy_hold'
from service_subscription_reminder_events e
join service_subscriptions s on s.id = e.subscription_id
where e.milestone in ('1_month', '2_week', '1_week')
  and not exists (
    select 1 from service_subscription_reminder_periods p
    where p.subscription_id = e.subscription_id and p.milestone = e.milestone
  )
  and not exists (
    select 1 from notification_outbox o
    where o.company_id = s.company_id
      and o.notification_type = 'service_subscription_reminder_' || e.milestone
      and (
        (
          o.idempotency_key ~ '^service-subscription-reminder:'
          and split_part(o.idempotency_key, ':', 2) = e.subscription_id::text
        )
        or o.payload->>'subscriptionId' = e.subscription_id::text
      )
  )
  and not (
    exists (
      select 1 from timeline_events t
      where t.company_id = s.company_id
        and t.event_type = 'service_subscription_reminder_skipped'
        and t.metadata->>'subscriptionId' = e.subscription_id::text
        and t.metadata->>'milestone' = e.milestone
    )
    and not exists (
      select 1 from timeline_events t
      where t.company_id = s.company_id
        and t.event_type in (
          'service_subscription_reminder_sent',
          'service_subscription_reminder_queued'
        )
        and t.metadata->>'subscriptionId' = e.subscription_id::text
        and t.metadata->>'milestone' = e.milestone
    )
  )
on conflict (subscription_id, renewal_date, milestone) do nothing;

drop function if exists pg_temp.strict_subscription_reminder_date(text);
