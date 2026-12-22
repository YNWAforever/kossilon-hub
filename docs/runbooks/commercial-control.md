# Phase H commercial control plane

The commercial panel in `/admin` shows a firm's plan, limits, current usage, monthly snapshots, internal HKD invoices and payment history. H4A adds a preview-only mock checkout and a reconciliation list. These records have no effect on customer reminders, document release or outbound messaging.

## Safety boundary

- Plan limits are **observe-only**. The commercial tables have no control over companies, cases, contacts, documents, invitations or logins.
- Only active firm Admins with a verified staff identity can view billing, create a checkout or review exceptions. Client portal users have no access. The mock runs in the server process and accepts no card data, payment URL or browser redirect. It has no live provider connection.
- A real deployment still needs the existing release approvals. A local or CI pass is not permission to contact a client or enable reminders.
- Reminder and messaging flags remain as previously approved. Commercial records never change `KOSSILON_PAUSE_*`, company reminder activation or outbox rows.

## Migration 0095

`0095_commercial_control_plane.sql` adds:

1. `commercial_subscriptions` and append-only `commercial_subscription_events`
2. `commercial_invoices`, `commercial_payment_records`, `commercial_credit_notes` and append-only `commercial_collection_events`
3. `commercial_usage_snapshots`

The migration is in the rollout-optional set so an older database can still serve core work until the operator applies it. Rehearse it on an isolated database branch first. It creates seven tables, has no data backfill and revokes `PUBLIC` access.

## Plan catalog and observe-only limits

The initial catalog lives in `src/features/commercial/plans.ts`. Limits are advisory packaging defaults. Active-company limits retain the existing demo values.

| Plan         | Active companies | Staff seats | Storage | Monthly scans | Monthly outbound attempts |
| ------------ | ---------------: | ----------: | ------: | ------------: | ------------------------: |
| Starter      |              100 |           5 |  10 GiB |           500 |                     1,000 |
| Professional |              500 |          20 |  50 GiB |         3,000 |                     5,000 |
| Business     |            1,500 |         100 | 250 GiB |        15,000 |                    25,000 |

Usage at 80% or above shows a warning, at the limit shows `at-limit`, and above the limit shows `exceeded`. Every result carries `enforcement: "observe-only"` and `blocksWrites: false`. Do not describe these warnings as a paywall.

Subscription states are `trial`, `active`, `grace`, `read_only` and `cancelled`. `read_only` and `cancelled` are labels in this phase; they do not change authentication or write access. Trial and grace end timestamps produce attention badges only.

## Administrator actions

Every action requires an active, current `Admin` whose staff profile matches the verified login. Writes use the existing workspace binding and revision checks. Each change appends actor, reason, previous state and next state to the event ledger.

- **Initialize:** explicitly choose a plan and `trial` or `active`. Trial requires 1–90 days. Monthly price is optional; blank means unpriced rather than free.
- **Change plan:** updates the plan baseline; existing explicit overrides keep applying until changed.
- **Change status:** `trial` and `grace` require a 1–90 day term. Other statuses clear term dates.
- **Update monthly price:** enter a nonnegative HKD amount, or clear it. The price is the contracted monthly amount, not an invoice total.
- **Override limits:** leave a field blank to inherit from the plan, or set a positive integer/byte limit. Submitting blanks clears overrides. None of these changes wake a reminder or alter case access.

## Internal invoices and manual collections

The ledger is HKD-only and internal. It is not a tax invoice and does not send anything.

1. An Admin creates an internal invoice from the active subscription. The server assigns `INV-YYYYMMDD-XXXXXXXX`. A per-submission idempotency UUID prevents a retried request from creating a second invoice.
2. An Admin records a manual payment with amount, method (`fps`, `bank_transfer`, `cheque`, `other`), unique provider/bank reference and received date. The payment begins `pending`. Pending payments reserve the remaining invoice balance, so a second pending record cannot exceed the amount due.
3. A **different** active Admin approves or rejects the pending payment with a note. A self-approval attempts fails and the database constraint also refuses it. Only approved payments reduce the outstanding balance. Rejected records remain as audit evidence and do not block voiding.
4. An Admin can issue a credit note, bounded by the remaining unreserved balance. Credits reduce the amount due and stay attached to the invoice. Refunds are not implemented in this phase.
5. An invoice can be voided only when it has no pending/approved payments or credits. Voiding is idempotent and leaves the audit trail intact.

Derived invoice states are `open`, `partial`, `paid` and `void`; past-due open/partial invoices flag `overdue`. Balances are derived from immutable invoice amount, approved payments, pending reservations and credits. Do not edit rows to force a state.

## H4A mock checkout and reconciliation

### Prepare an isolated preview

1. Use a protected preview with a verified test workspace and synthetic invoices only. Deploy the compatible code before applying the migration. An existing 0095 database keeps its manual collection workflow while the new controls remain unavailable.
2. Apply `0096_mock_checkout.sql` through the migration runner on the test database. It adds three private tables for attempts, verified receipts and exceptions, plus a unique workspace and invoice index. It has no backfill. The application role needs select, insert and update on sessions and exceptions, and select and insert on receipts. No grant to `PUBLIC` is needed.
3. The server requires `VERCEL_ENV=preview`, a non-production target, `BILLING_CHECKOUT_MODE=mock` and a dedicated `BILLING_MOCK_SECRET` of at least 32 characters. Generate a random value in the preview secret store. Keep it separate from recovery, identity, storage, cron and messaging keys. Never expose the value through a public build variable or browser request. Production refuses activation.
4. Leave the reminder, scheduler and live-email settings paused. No provider account, payment credentials or outbound request is needed. The mock account is `mock-` followed by the verified firm ID.

### Run the exercise

1. In the Admin commercial panel open an unpaid or partly paid invoice with no manual payments awaiting review. Select **開始模擬付款**. The server rechecks the displayed HKD balance. A session covers the entire remaining balance and expires in 30 minutes. A repeated request with the same key and inputs returns the same session.
2. Choose **模擬付款成功** or **模擬付款失敗**. Success shows **模擬結清** and a separate simulated amount. Only the simulated balance changes. The manual approval total and subscription stay unchanged. A failed session leaves the balance available for another attempt.
3. For a settled attempt, simulate a refund or chargeback. Check **模擬付款對賬** for the reason, amount, event and invoice reference. **標記已查閱** records the reviewer and time. It never reverses settlement or changes the invoice. The panel prioritizes unreviewed items and shows up to 100 exceptions and the latest 100 receipts.
4. Try a manual payment, credit or void while a checkout is open. These actions permanently retire the existing checkout. Rejecting a manual reservation later still requires a new checkout. Both paths lock the same workspace and invoice before changing the available balance.
5. Remove the two mock settings to close initiation, simulation and event ingestion. The Admin can still inspect history. Recorded mock settlements continue to count against their test invoices. Keep the database isolated and discard the test branch when its evidence is no longer needed.

### Automated event checks

`POST /api/billing/mock` accepts at most 8 KiB of JSON. The server verifies a lowercase hexadecimal HMAC-SHA256 in `x-mock-signature` over the decimal `x-mock-time` in Unix milliseconds, a literal dot and the original body bytes. The timestamp must be within the preceding five minutes. The strict event envelope in `src/features/commercial/mock-checkout.ts` binds the provider, event ID, account, workspace, session, invoice number, amount in cents, currency, event kind and occurrence time.

The server persists normalized evidence and a digest without retaining the raw payload or signature. The first receipt for an event ID remains authoritative. The same bytes return `200` on retry. Conflicting reuse returns `409` and creates one exception per distinct payload. A recorded success or failure returns `201`. Signed discrepancies and reversal requests return `202` for review. Invalid signatures, including expired signatures, leave no receipt. A fresh signature cannot make an old or out-of-order settlement eligible.

No live adapter is installed. Any real provider integration requires separate review and a new release decision.

## H4B.1 offline provider checkout foundation

This slice adds a provider-neutral, test-mode-only boundary without configuring any Stripe credentials, contacting Stripe, charging funds, sending messages or deploying to staging. Production remains disabled and refuses the provider even if bindings are accidentally present.

### Schema and activation

- `0097_provider_checkout.sql` is rollout-optional. It generalizes checkout sessions to `mock` or `stripe`, records `provider_mode`, `provider_session_id`, `provider_payment_id` and `provider_synced_at`, and adds `creating` for an uncommitted provider request.
- Receipts record `provider_mode` and `verification_method` (`mock_simulation`, `provider_signature` or `provider_status_lookup`). Existing H4A rows default to mock mode and keep their history.
- The database permits `mock` mode only for the local mock and `test` mode only for Stripe. Live-mode identifiers cannot satisfy the constraints.
- A checkout session for the same workspace and invoice can be `creating`, `open` or `settled` once. Provider session and payment references are unique within the workspace.

### Configuration, when a later sandbox exercise is approved

Stripe remains off unless `BILLING_CHECKOUT_MODE=stripe_test` and all of the following are present in a preview-only environment:

- `BILLING_STRIPE_SECRET_KEY`, a test key only: `sk_test_` or `rk_test_`, or the expiring `rkcs_test_` restricted key issued by Stripe's CLI for an unclaimed sandbox. Live, production, missing or short keys disable checkout. A claimable sandbox key expires with its sandbox and is not a permanent pilot credential.
- `BILLING_STRIPE_WEBHOOK_SECRET`, in `whsec_` form.
- `BILLING_STRIPE_ACCOUNT_ID`, in `acct_` form, and bound into checkout metadata.
- `BILLING_PUBLIC_ORIGIN`, an HTTPS origin other than the production site.

`stripe_test` never falls back to an enabled mock. If any Stripe binding is invalid, the runtime is disabled. No credential belongs in Git, logs, chat or local evidence.

### Checkout and ledger flow

1. Starting a Stripe test checkout first commits a local `creating` reservation under the verified workspace lock. This step does not call the network.
2. After that commit, the server requests a hosted Stripe Checkout Session in `payment` mode with a server-derived idempotency key. The application never receives card details. A create error leaves the reservation retryable with the same idempotency key.
3. A valid `cs_test_` response with `livemode: false`, matching workspace, invoice, internal session, account, amount, HKD currency and hosted Checkout URL moves the reservation to `open`. Redirects and response mismatches are refused.
4. The Admin panel labels this separately as Stripe test mode and offers hosted checkout. It never shows mock simulation controls in Stripe mode. Resume retrieves the authoritative provider session state.
5. A missed webhook can be reconciled from a paid provider lookup. It records `payment.succeeded` with verification method `provider_status_lookup`. Only verified signatures or authoritative lookup can settle the invoice.
6. `providerTestCents` is reported separately from `simulatedCents` and manual approved payments. All three consume the same available invoice balance. The manual collection transaction remains the competing path.

### Webhook contract

`POST /api/billing/providers/stripe/webhook` exists only for active preview `stripe_test`. The raw request body is capped at 256 KiB. `Stripe-Signature` is verified over the exact bytes with the timestamp tolerance and rejects invalid, stale or future signatures before persistence. Signed `livemode: true` events are refused.

Supported financial events normalize to payment succeeded or failed, refund, chargeback and won dispute. Subscribe the endpoint to `charge.refunded`, `charge.dispute.created` and `charge.dispute.closed` as well as the payment events. Checkout expiry, duplicate events and conflicting event IDs do not consume a second balance.

A refund or a dispute subtracts its amount from what the invoice counts as received (migration 0100) and opens a review exception. `charge.dispute.closed` with status `won` adds that dispute's amount back (migration 0102) and opens an exception for a person to check, because the client may have paid again in the meantime. It works in either arrival order and never changes the checkout status or a refund. `lost`, `warning_closed` and other outcomes are acknowledged and change nothing. Until 0102 is applied a win is answered 503, so Stripe resends it.

The balance a refund or dispute reopens can be collected with a new checkout (migration 0103). The settled session stays as history and both payments count. Before 0103 the start is refused by the database.

Non-financial events such as `payment_intent.succeeded` are acknowledged and ignored to avoid double settlement with the canonical Checkout Session event.

Stripe keeps a hosted Checkout open when a card attempt is declined. A valid `payment_intent.payment_failed` event for an open Checkout is therefore recorded as a failed receipt without closing the local session or opening an exception. The customer can retry the same Checkout, and a later `checkout.session.completed` can settle it. Only a terminal `checkout.session.async_payment_failed` (or a failed authoritative lookup) closes the local session as failed.

The mock route `/api/billing/mock` remains disabled whenever checkout mode is not `mock`.

### Verification

The unit suite injects a fake HTTP transport and signed test fixtures. The PostgreSQL suite runs only against a disposable database with `TEST_DATABASE_URL` and a fake Stripe transport. It proves the provider call can see the committed `creating` row, a failed provider call can be retried once, exact signed events settle once, conflicting or forged events never settle, refunds and disputes reduce the received amount and open a review exception, a won dispute restores it in either arrival order, authoritative retrieval reconciles a missed webhook, and contacts, outbox rows and active reminders remain untouched.

```powershell
npm.cmd run test -- --project unit src/features/commercial
npm.cmd run test -- --project db src/features/commercial/repository.integration.test.ts src/features/commercial/provider-checkout.integration.test.ts
```

Hosted Stripe sandbox testing remains H4B.2 and requires a separate decision on a dedicated sandbox, restricted test credentials and the controlled protected staging relay.

## Actual usage and cost estimation

Live usage is read from the database for the current Hong Kong calendar month:

- active companies with `companies.status = 'active'`
- active `Admin`/`Manager`/`Staff` profiles whose `users` and `staff_profiles` are both active
- current document versions using verified bytes, or declared bytes when verification is absent
- upload intents with `scanned_at` in the month
- `notification_outbox` rows marked `sent` plus non-cancelled `pilot_live_email_messages` rows created in the month

The cost estimate is clearly labelled as a planning model. Version `planning-2026-12-hkd-v1` uses HKD cents: HKD 25 fixed per workspace-month, HKD 0.20 per billable GiB-month (partial GiB rounds up), HKD 0.15 per scan and HKD 0.02 per outbound attempt. It is not a supplier bill.

Gross margin is available only when the subscription has a recorded monthly price. The monthly snapshot stores the raw counters, model version, cost, optional revenue and margin. One snapshot per workspace per Hong Kong month is immutable; repeating the record action returns the existing snapshot without duplicating it.

## Verification

```powershell
npm.cmd run test -- --project unit src/features/commercial
npm.cmd run test -- --project db src/features/commercial/repository.integration.test.ts
```

The unit suites use no network. The PostgreSQL suite uses fictional fixtures, tests authorization, revisions, entitlement counts, cost estimates, invoice/payment/credit/void rules and asserts contacts, reminders and unrelated outbox rows are unchanged. No test contacts a payment provider or email service.
