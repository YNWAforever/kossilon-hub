# Production shadow opening plan

Status: **DEPLOYED AND RESTRICTED**. The approved shadow is live. This document does not authorize a production migration, a client invitation, a channel activation or first-firm use.

Frozen candidate: `pilot-rc-2026-12-18`, runtime commit `941c2d30012ab4298adaad7198e384c4cf08db40`, release-candidate manifest `docs/releases/2026-12-18-h4e-release-candidate.json`.

## Goal

Confirm the reviewed candidate operates safely in production for a named operator while no real firm is invited and every external/client capability remains disabled. H4D already proved candidate and production-source compatibility in protected staging; this plan moves only the reviewed runtime candidate into a production shadow.

## Preconditions

1. The tagged candidate and its docs-only evidence trail are reviewed; no runtime/migration changes occurred after freeze. Re-run exact-head CI if anything other than docs changed.
2. The operator approval packet is complete for candidate acceptance and production shadow deployment. A production shadow approval is not first-firm authorization.
3. Record the current production `/api/version`, deployment ID and rollback target. The H4E release manifest records the expected rollback deployment for `c6066af33729ed5dd2ec880a0cc6c4cae8196ebb`.
4. Confirm operator pausing authority, recovery contacts and the latest H4D evidence remain current. No unresolved unknown provider sends or database schema divergence may exist.
5. Treat a merge commit as the deployed candidate only after `scripts/verify-release-identity.ts` proves its parents, annotated tag, identical trees, docs-only post-freeze changes, merge CI and post-deploy smoke.

## Deploy configuration guardrails

After separate approval to deploy shadow, the production runtime must expose:

- `KOSSILON_OPERATING_PROFILE=email-first-pilot`
- `KOSSILON_EMAIL_STAGE=disabled`
- `KOSSILON_LIVE_EMAIL_STAGE=disabled`
- `KOSSILON_PAUSE_CLIENT_MESSAGING=1`
- `KOSSILON_PAUSE_AUTOMATIC_REMINDERS=1`
- `KOSSILON_PAUSE_CLIENT_LINKS=1`
- `KOSSILON_PAUSE_STAFF_INVITATIONS=1`
- `KOSSILON_PAUSE_DOCUMENT_INTAKE=1`
- `KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE=1`

Do not add `BILLING_CHECKOUT_MODE=stripe_test`, Stripe live/test keys, live provider credentials or automatic reminder activation for shadow. Leave existing secrets scoped as already approved. Do not invite a firm, create a client contact, send a test email from production or upload a real document during this opening.

## Pre-deployment read-only record

Record these in the shadow evidence file before merging/deploying:

- current production `/api/version` SHA, environment and data mode
- current production rollback target deployment ID
- operator named in Decision 2, time window and rollback owner
- existing production active-reminder/outbox/database health facts observable through approved read-only surfaces
- exact candidate commit/tree and CI run

Abort if production already has unexplained reminder/outbox activity, failing health, a stale recovery target or missing rollback deployment.

## Deployment and verification

The actual merge/deploy procedure follows `releases.md` after approval. Record a new evidence file, suggested name `docs/releases/[date]-production-shadow-observation.json`, containing:

1. **Identity**: `/api/version` returns the deployed commit SHA, `environment: production`, `dataMode: production` and a trusted attestation; Vercel deployment target is production.
2. **Safety profile**: `/api/capabilities` reports `email-first-pilot`, valid, no outbound client channels, automatic reminder sweeps false, document scan release false and all approved emergency pauses true.
3. **Infrastructure**: `/api/health` is healthy for the production scheduler or has an approved recovery reason; `database.fingerprint` equals the value computed from the intended production database and branch (command in `releases.md`). Never print credentials.
4. **Data safety**: named operator uses read-only checks to record active company reminders, queued customer reminders, outbox rows, contact changes and provider attempts. All remain zero/unchanged for shadow.
5. **Application smoke**: named operator signs in and checks read-only `/today`, `/annual-returns`, `/clients`, `/operations`, `/pilot`, `/admin` and reporting pages. Record server/browser errors and compare with staging H4D expectations. Do not click send, invite, upload, pay, approval activation or destructive controls.
6. **Isolation**: no real firm is invited; no real contact or outbound message is created. Production test facts stay as existing approved baseline or fictional internal-only records as approved.
7. **External providers**: confirm Stripe checkout is disabled and no unexpected payment/webhook records or client email/WhatsApp attempts appeared. Scanner release remains disabled and uploads remain paused/quarantined.

## Observation and exit criteria

Keep the shadow observation open for the period named in Decision 2. Check after deployment and at least once during the approved observation window:

- version/attestation unchanged
- health and scheduler within approved thresholds
- emergency pauses and operating profile still enforced
- zero reminders, outbound client attempts, contact changes, live charges and document releases
- no unexplained ops alerts or unresolved errors

Only then update the controlled-release evidence fields for deployment/shadow checks and request Decision 6 separately. A passing shadow does not reactivate reminders or authorize client use by itself.

## Rollback and emergency stop

If the candidate fails identity, profile, health, safety counters, login or operator checks:

1. Invoke the documented emergency pauses immediately; do not wait for deployment rollback if safety is uncertain.
2. Record the trigger, time, named observer and evidence; preserve logs and audit rows. Do not replay unknown messages or delete evidence.
3. Use Vercel instant rollback to the recorded READY production rollback deployment for `c6066af`, following `releases.md`. Confirm `/api/version` reports the rollback SHA and run the approved smoke checks.
4. Keep additive schema and audit tables. Do not drop tables, rewrite migration history or disable protections to make the rollback pass.
5. Record the incident/rollback receipt and obtain a new decision before any retry. Rotate any exposed credential only through the approved secret process.

The production rollback target remains the live READY deployment recorded in `2026-12-18-h4e-release-candidate.json`; a manual staging preview is not the production rollback ID.
