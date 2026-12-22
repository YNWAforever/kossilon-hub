set local lock_timeout = '5s';

-- A refund or chargeback makes part of a paid invoice payable again, but the
-- settled session kept the invoice's only checkout slot, so that balance could
-- never be collected through checkout.
--
-- Only an unfinished session holds the slot now. A paid invoice still cannot
-- start another one: the start command locks the invoice and refuses a zero
-- balance. Settled sessions stay as they are, as the payment history.
drop index commercial_checkout_active_uidx;
create unique index commercial_checkout_active_uidx
  on commercial_checkout_sessions (workspace_id, invoice_id)
  where status in ('creating','open');
