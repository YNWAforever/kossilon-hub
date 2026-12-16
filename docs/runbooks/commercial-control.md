# Phase H commercial control plane

This runbook covers the per-firm commercial records exposed on `/admin`: plan packaging, observe-only entitlement checks, internal HKD invoices, manual payment approval, and monthly usage/cost snapshots. It is deliberately separate from customer reminders, document release and outbound messaging.

## Safety boundary

- The phase is **observe-only**. No table in migration `0095_commercial_control_plane.sql` can block companies, cases, contacts, documents, invitations or logins.
- There is no payment-provider connection, card charge, automatic renewal, tax calculation, FX conversion, invoice PDF, email or customer portal. The operator records agreed terms and manual evidence; no message leaves the application.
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

The provider-neutral event contract in `src/features/commercial/collections.ts` normalizes bounded `mock`, `stripe` and `airwallex` events and separates identical replays, conflicting key reuse and invalid payloads. It is not connected to a route or webhook in H. Any future adapter must persist an idempotency receipt and reconcile against the ledger before changing payment state.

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
