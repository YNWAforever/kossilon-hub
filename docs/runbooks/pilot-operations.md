# Pilot Operations Runbook

Status: **runtime signed off; owner-gated items remain** (2026-11-09).

Progress 2026-11-25: `FIRM_ID` and `EMAIL_FROM` are provisioned, `0084` is applied with the completion step verified live, WhatsApp is excluded from the pilot, and the object-storage scanner remains out of scope until configured. Still open: one real email delivery receipt, the invited-account exercise, the file-level restore drill, and the commercial terms and support commitments.

This runbook is the checklist for the staff pilot. Re-check it with the read-only sign-off command before the
pilot starts and after any risky deploy:

```bash
npm run pilot:signoff          # prints JSON; add -- --write to refresh the receipt
npm run rehearse:rollback      # verifies the rollback candidate + capability pause
```

Latest machine receipts: [`pilot-signoff-latest.json`](../releases/pilot-signoff-latest.json),
[`rollback-rehearsal-latest.json`](../releases/rollback-rehearsal-latest.json).

## Earlier verification receipts

| Fact                 | Value                                                                                                                                                                                                                                                                                           |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Production identity  | `kossilon-hub.vercel.app`, `environment=production`, `dataMode=production`, sha matches the deployment                                                                                                                                                                                          |
| Demo identity        | `kossilon-hub-demo.vercel.app`, `dataMode=demo` (fixture, read-only)                                                                                                                                                                                                                            |
| Scheduler            | `/api/health` 200 · `running=true` · `evidence=platform-verified` · `maintenance=healthy`                                                                                                                                                                                                       |
| Security headers     | **CSP enforced** (`SECURITY_HEADERS=enforce`, set 2026-11-10): nosniff, HSTS, and the same CSP now enforced. The 39 zod `eval` reports were eliminated by the browser-only jitless bootstrap; post-fix production browser check saw 0 violations. Smoke/sign-off accept enforce or report-only. |
| Request-access state | persisted form live after migration 0083; E2E proves save + duplicate handling and the admin queue records decisions                                                                                                                                                                            |
| Capabilities         | `/api/capabilities` lists firm/database/auth/documents/email/whatsapp/document-scanner/scheduler                                                                                                                                                                                                |
| Alerting             | scheduled smoke failure opens/updates an `ops-alert` GitHub issue (email to watchers)                                                                                                                                                                                                           |
| Rollback             | previous READY deployment verified by read-only rehearsal (no traffic switch)                                                                                                                                                                                                                   |

## Sign-off checklist

Use the exact candidate SHA in each evidence record. Refresh hosted evidence before signing off.

| Requirement                  | Evidence at sign-off                                                                                                                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CI and deployment            | Green Node 22 and 24 CI, both Vercel hosts serving the intended revision and data mode, and a successful scheduled smoke.                                                                                                                                           |
| Scheduler and alert delivery | A fresh platform-verified tick and an approved alert rehearsal received by the named operator.                                                                                                                                                                      |
| Compatible rollback          | A Vercel deployment ID that serves the login and accepts the schema in use. For 0084, follow the [onboarding migration steps](pilot-integrations.md#onboarding-completion-migration).                                                                               |
| Intake and access            | A synthetic intake, review, invitation and role or company assignment. The second operator can locate the approved request after reload.                                                                                                                            |
| Filing and client view       | A completed synthetic filing and a successful portal journey for two separately provisioned clients.                                                                                                                                                                |
| Providers and recovery       | Verify each enabled channel with a test recipient. If files are in scope, verify the scanner and rehearse recovery of an object and its matching database record. Keep the [database restore receipt](../releases/backup-drill-latest.json) alongside new evidence. |

Before starting a paid pilot, confirm the scope with the owner and complete the first-firm exercise. Record a passing test for each capability included in the pilot.

## First annual-return reminder and review

Record the following evidence for one nominated company in the operator's restricted pilot record. Use the same case and requirement throughout. Keep mailbox addresses, login links and file contents out of release notes.

| Step                | Action and evidence                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before the reminder | Verify the production revision and that migration `0086` is recorded. Open the staff reminder preview in Operations. Record the case, due milestone, email channel and outstanding requirement. Check for other eligible recipients before enabling delivery. A truncated preview needs a complete scoped check.                                |
| Scheduled email     | Record the platform maintenance run, outbox ID and provider message reference. Ask the nominated recipient to confirm arrival and record the time separately. For an unknown outcome, check the provider and mailbox before attempting another send.                                                                                            |
| Client filing       | Have the invited client open the email link from a signed-out browser. Confirm the filing after sign-in and submit the agreed harmless file against that requirement. Record the document and current version IDs.                                                                                                                              |
| Scan and review     | Record the scheduled scan run, checksum and scanner reference for that version. Have the reviewer open the same filing and record the decision. For approval, check that the client sees `Verified` and the next tick leaves the satisfied requirement alone. For rejection, check the reason, submit a replacement and record its new version. |
| Recovery            | Restore the matching row and object into isolated database and storage targets. Read the restored object under the intended access scope and compare its SHA-256 with the reviewed version. Record the observation time and target identifiers.                                                                                                 |

The historical migration procedure and the local paired-restore receipt cover the two rehearsals. [Migration procedure](migration-0086-historical-transaction.md) · [Local recovery receipt](../releases/2026-12-01-pilot-paired-restore.md)

## The one thing to check every morning

`/operations` scheduler state (or `GET /api/health`):

| State     | Meaning                                                                                                          | Action                                                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| never run | No scheduled run has **ever** been recorded                                                                      | Cron not registered or wrong deployment. Do not trust reminder/chase lists.                           |
| stale     | Two consecutive ticks missed (tolerance follows the declared schedule; currently 2 hours for hourly maintenance) | Nothing has been re-evaluated since the last run. Treat every chase list and deadline as unrefreshed. |
| failing   | The tick did not complete                                                                                        | Read the structured runtime logs; `/api/health` returns 503.                                          |
| partial   | Some passes threw; the rest ran                                                                                  | The named pass did nothing this tick.                                                                 |
| healthy   | Clean run inside tolerance                                                                                       | Nothing.                                                                                              |

Also confirm `/api/version` shows the latest `main` SHA. The scheduled smoke now checks freshness before the health
checks and opens an `ops-alert` issue if production is running an older commit.

Only platform-verified cron invocations count as evidence. A manual `curl` cannot make a dead cron look alive.
A failing smoke or health check opens/updates the `ops-alert` GitHub issue; close it only after the next two ticks are
healthy.

## When the database refuses queries

Observed 27 November 2026: `/api/health` returned 503, every data screen failed, and the database itself answered
`53000 insufficient_resources` — _"Your account or project has exceeded the quota."_

This is a billing-period exhaustion, not a fault. It took production down until the plan allowance resets.

**How to tell it apart.** After the health-reason change lands, the 503 carries `"reason": "database-quota-exceeded"`.
Before that, check the provider directly: Neon returns **HTTP 402** with `code: "GENERIC_QUOTA_EXCEEDED"`, and the auth
proxy passes both through, so the browser console shows 402 while users see a sign-in failure.

**Why it happens here.** Neon's Free allowance is per project. On 19 December 2026 production had used `396,204`
compute seconds against the `396,000` allowance, so the project was archived until its 1 January reset. The project now
runs on the Launch plan at a fixed `0.25 CU`, the minimum Neon allows.

Neon's Launch plan keeps compute active for five minutes after the last query before suspending. A five-minute
maintenance cron plus a fifteen-minute health monitor therefore prevents scale-to-zero. While reminders remain paused,
maintenance runs hourly (`0 * * * *`) and the scheduled smoke checks every two hours (`30 */2 * * *`). Before resuming
automated reminders or SLA dispatch, restore the five-minute cadence and confirm the revised compute budget first.

**The hourly cadence is pilot-only, and `/api/health` enforces it.** Only `KOSSILON_OPERATING_PROFILE=email-first-pilot`
(and the locked profile) may run on the hourly tick. Under `standard` (including an unset profile) the tick queues and
sends reminders, dispatches the outbox, escalates SLA work and releases scanned documents, so `/api/health` returns
`503` with `cadence.state: "too-slow-for-profile"` whenever the declared schedule is slower than five minutes
(`LIVE_AUTOMATION_MAX_INTERVAL_SECONDS`). The scheduled smoke then opens the `ops-alert` issue. Switch the profile and the
cron in the same release: change the cron first (step 4 below), deploy, then set the profile. The document-scan batch
and the trust "due work" threshold both derive from the declared interval, so they follow the cron automatically.

**Accepted risk: slow dead-scheduler detection while paused.** With an hourly tick, staleness tolerance is two
intervals (2 hours, because Vercel may fire an hourly cron late within its hour) and the scheduled smoke runs every two
hours, so a dead scheduler can take up to about 4 hours to raise `ops-alert` (it was about 25 minutes on the five-minute
cadence). There is no cheap fix that keeps Neon compute suspended: a more frequent health probe wakes compute, which is
the cost the hourly cadence exists to avoid. This is acceptable only because the pilot sends no automatic reminders and
dispatches nothing on a schedule; it ends when the five-minute cadence is restored for `standard`. While paused, check
`/operations` at the start of each working day.

**Actions, fastest first.**

1. Move the project to a Launch organisation or upgrade its organisation out of the free tier. Service resumes without
   a deploy once the allowance exists.
2. Or wait for `quota_reset_at`, which Neon reports per project.
3. Keep compute fixed at `0.25 CU` and reduce background wake cadence while automatic work is paused. The schedule and
   health tolerance must change together so a healthy slow schedule is not reported as stale.
4. If the tick cadence is changed, update `SCHEDULED_MAINTENANCE_CRON`, `vercel.json`, `wrangler.template.jsonc`, the
   maintenance slot and the scheduled smoke workflow together.

**Monitoring gap to know about.** A 503 is what opens the `ops-alert` issue, and that alert runs in GitHub Actions. If
Actions is refusing to start jobs for billing reasons, no alert fires for a database outage. Check `/api/health` by hand
whenever Actions has been failing, and do not read silence as health.

## Outbound send window and suppressions

- **Send window.** Client-facing outbox messages leave only between 09:00 and 20:00 Asia/Hong*Kong
  (`src/features/notifications/send-window.ts`). A row due outside the window is not claimed, keeps its attempt
  budget, and goes out on the first tick at or after the next 09:00 HKT. Staff-internal SLA alerts
  (`work_item_sla*\*`, sent to staff email only) are exempt. A run that held rows reports `deferredForSendWindow`.
- **Suppressions.** Before each claim, queued email rows to a suppressed address are cancelled with
  `recipient_suppressed` and counted as `suppressedRecipient`. Two lists count: `notification_email_suppressions`
  (migration 0101, fed by the Resend webhook below) and `pilot_live_email_suppressions` (the internal readiness lane).
  Without the webhook, a bounce on a production reminder is not learned.

### Resend webhook setup

Optional. Email sends without it; the endpoint answers 404 until its secret is set. Setting a production binding needs
the usual approval.

1. Apply migration 0101. Until then the endpoint answers 503 and Resend retries, so no event is lost, only delayed.
2. In Resend, add a webhook for `https://<production host>/api/webhooks/resend` and subscribe it to exactly three
   event types: `email.bounced`, `email.complained`, `email.suppressed`.
3. Store the signing secret Resend shows (it starts with `whsec_`) as `RESEND_WEBHOOK_SECRET`, marked Sensitive, and
   redeploy. Never paste the value into a ticket, log or this repository.
4. Send Resend's test event and expect 200. A 401 means the secret does not match; the log line
   `resend webhook rejected` says whether the configured secret is usable, without printing it.

What it records:

- Only mail this application sent. The event is matched to our outbox by message ID and the address is taken from our
  own row. Events for other products on the same Resend account are acknowledged and nothing is stored.
- `Transient` bounces (full mailbox, temporary failure) do not suppress. A complaint outranks a bounce.

**Releasing an address.** Correct the email on the client's contact. The new address is not on the list, so the next
message goes out normally. Messages already cancelled are not sent again. There is no screen to remove an address that
was right after all (for example a mailbox that has been repaired); that is an approved, recorded database operation.
Do not remove an address that complained.

## Pausing a capability

Pause provider capabilities through their bindings. Preserve application records and migration history during a pause.

| To pause              | Remove                                                | What happens                                                                                                                                             |
| --------------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Document scanning     | `DOCUMENT_SCANNER_URL`, `DOCUMENT_SCANNER_API_KEY`    | Scan pass reports not-configured; documents stay quarantined and visible; nothing is marked clean.                                                       |
| AI analysis tier      | AI provider binding                                   | Tier 3 skipped; tiers 1–2 still run; no finding disappears.                                                                                              |
| WhatsApp sending      | `WOZTELL_ACCESS_TOKEN`                                | Dispatch fails loudly; outbox retains rows; no loss, no double send.                                                                                     |
| Email sending         | `RESEND_API_KEY`                                      | Same shape as WhatsApp.                                                                                                                                  |
| Onboarding completion | Use the compatible rollback build documented for 0084 | Open approvals and intake records remain in the database. Track unfinished invitations in the operator checklist while the completion UI is unavailable. |

`/api/capabilities` and `/operations` are the source of truth for what is paused/configured. Never fake a capability
as enabled.

## First-firm acceptance exercise

Name the firm operator, release owner and support contact. Record the deployment, commit SHA, role and observed result for every step. Use synthetic company, document and contact data in the approved pilot environment.

| Owner                       | Exercise                                                                                                                                                                                                                         | Expected result                                                                                                                                                                                                    |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Intake operator and Admin   | Follow the demo link to the matching production intake in both languages. Submit a synthetic request, approve it and reload as a second Admin. Send the invitation, assign the intended role or companies and record completion. | The approved request survives reload. Completion records the first Admin and time. The invited staff and client accounts reach their permitted landing pages. The help link reaches the monitored support contact. |
| Manager, staff and reviewer | Create a filing, confirm its deadline, assign the work, receive required evidence and payment proof, then record the filing reference and complete it.                                                                           | Every step shows the expected owner and status. Missing evidence blocks completion. The case history records the handoffs.                                                                                         |
| Client and operator         | Open a later-page filing, return through its link after sign-out and view a valid second company. Repeat with a separate Client account. Exercise a temporary read failure, an empty list and an unavailable case.               | Each client sees their own filings. Loading more preserves prior rows, retry recovers the failed request, and the missing state stays generic. Staff details remain private.                                       |
| Operations                  | Observe a real Vercel maintenance tick and scheduled smoke. Verify alert receipt through the approved alert rehearsal.                                                                                                           | The named operator can identify the candidate, follow the failure to its run and restore the compatible deployment if needed.                                                                                      |
| Document owner              | If files are in scope, upload, quarantine, scan, review and download a harmless sample. Restore its database row and bytes to an isolated target. Measure elapsed time and compare the checksum.                                 | A genuine provider verdict releases the file. The restored record resolves to matching bytes. A metadata-only trial leaves file-backed acceptance open.                                                            |

Record which reminders the operator sends manually and which channels were tested with authorized test recipients. Before widening the launch, repeat onboarding for another firm using the intended isolation model and agree on support response, pricing, retention and export terms.

## Rollback

Roll back the **deployment**, not the data: this schema is forward-only and additive.

1. Run `npm run rehearse:rollback` to confirm the previous READY deployment still serves version/health/login and
   to record the candidate sha.
2. Use Vercel instant rollback to that candidate; re-run the rehearsal; `/api/version` must show the candidate sha.
3. Do not rewrite `main` history (Lovable constraint). Data restore is a separate operation — see
   [`backup-restore.md`](backup-restore.md), including its open requirement to verify database and R2 together.

## Incident lesson (2026-11-09)

Adding an unapplied migration to `EXPECTED_MIGRATIONS` stopped the maintenance tick with 503 for ~65 minutes: the
schema guard refuses to run when the expected ledger is ahead of the database. Forward migrations must stay in
`db/pending-migrations/` until the apply operation moves them into `db/migrations/` together with `schema.sql` and the
expected ledger. Release #250 makes `0086` optional in the schema gate. Before applying `0086` to the historical database, verify the deployed revision also contains #252, which supports its dated legacy reminder events. Follow the [historical migration procedure](migration-0086-historical-transaction.md).

## Outstanding hosted acceptance evidence

- Recover a document and its matching database version from a hosted backup into isolated targets. The Postgres restore-branch drill passed on 10 November 2026.
- Confirm receipt of the scheduled email with the nominated pilot recipient. Obtain a verdict from the approved scanner on the uploaded version. The last audited production tick resolved the email configuration and claimed zero messages.
- Authenticated UAT outcomes and role/session isolation — needs invited accounts.
- Representative performance past 200 cases / 10k work items on production data.

## Invite-only enforcement

Public Better Auth sign-up paths (`/api/auth/sign-up*`) are rejected at the auth proxy with 403 `SIGNUP_DISABLED`; accounts exist only through the admin/Neon Auth invitation path. PR #213.
