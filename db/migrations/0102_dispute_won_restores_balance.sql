set local lock_timeout = '5s';

-- A dispute the firm wins gives the money back. 0100 subtracts a chargeback from
-- the invoice when `charge.dispute.created` arrives, and nothing ever added it
-- back, so a won dispute left a paid invoice reading as unpaid.
--
-- `restored_at` marks the chargeback as undone. The row is kept as the record
-- that the dispute happened, and every balance ignores it from then on. It is
-- set once and never cleared. Refunds are never restored.
alter table commercial_checkout_reversals add column restored_at timestamptz;

alter table commercial_checkout_reversals
  add constraint commercial_checkout_reversals_restored_check check (
    restored_at is null or kind = 'chargeback'
  );

alter table commercial_checkout_receipts
  drop constraint commercial_checkout_receipts_event_kind_check;
alter table commercial_checkout_receipts
  add constraint commercial_checkout_receipts_event_kind_check check (
    event_kind in (
      'payment.succeeded','payment.failed','refund.succeeded','chargeback','chargeback.won'
    )
  );

alter table commercial_checkout_exceptions
  drop constraint commercial_checkout_exceptions_reason_check;
alter table commercial_checkout_exceptions
  add constraint commercial_checkout_exceptions_reason_check check (
    reason in (
      'workspace','account','session','invoice','currency','amount','chronology','stale',
      'ordering','balance','failed','refund','chargeback','conflict','chargeback_won'
    )
  );
