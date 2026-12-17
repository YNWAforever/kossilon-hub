# Controlled design-partner pilot release

Status at 18 December 2026: **NO-GO for any real firm**. Draft PR #260 is at `b0bafa303edf5545abfb45dc6c4cf7283e12cd45`. Production still serves `c6066af33729ed5dd2ec880a0cc6c4cae8196ebb`. This runbook prepares a controlled release; it does not authorize a merge, production deploy, migration, provider connection or client communication.

## Release rule

The first pilot is one nominated firm using a manual workflow, approved recipients only, and the `email-first-pilot` operating profile. Keep system client messaging, automatic reminder sweeps, live card payments and document scan release disabled. New uploads stay quarantined. Never activate reminders through the release process.

Run the release train plan or assess recorded evidence:

```powershell
npm.cmd run assess:controlled-release
npm.cmd run assess:controlled-release -- docs/releases/2026-12-18-controlled-pilot-readiness.json
```

The evidence command exits `1` while any gate is blocked. Updating the evidence file records an operator observation; it is not itself an approval. Do not write `true` without fresh evidence for the named commit.

## Release slices in draft PR #260

The branch is 387 files ahead of production. Publish and review it as coherent slices rather than one unreviewed release:

| Slice                                             | Migrations             | Pilot use                                                                         |
| ------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| Trust, recovery evidence and emergency controls   | `0089`, `0093`         | Required. Pauses and evidence remain authoritative.                               |
| Guided onboarding, client responses and scorecard | `0090`, `0091`, `0092` | Required for one nominated firm and manual workflows.                             |
| Internal approved-recipient email lane            | `0094`                 | Code may deploy; live sending stays disabled for the first firm.                  |
| Commercial observe-only controls                  | `0095`                 | Usage, internal invoices, manual collection and reporting only. No paywall.       |
| Provider checkout foundation                      | `0096`, `0097`         | Deferred from first production activation. No live Stripe credentials or charges. |

The manifest in `src/features/pilot/controlled-release.ts` is authoritative for slice mappings and rollback guidance. Its automated tests require all nine new migrations to be accounted for and keep provider checkout deferred from the first pilot.

## Ordered gates

### 1. Candidate frozen

- Stop adding features to the release candidate. Record its full SHA, green exact-head CI and production baseline.
- Capture production's version, database identity and migration ledger read-only. Store no secrets or client rows in release evidence.
- Review the slice boundaries and rollback approach. Splitting a large draft into separate branches or PRs is a release-owner task; do not force-push or rewrite shared history.

### 2. Migration and rollback rehearsed

- Rehearse the production-shaped upgrade on an isolated target: begin with the production migration set through `0088`, apply `0089` through `0097`, then confirm every existing table and row count is preserved.
- Verify additive features remain disabled until their UI is available and that the chosen rollback build can serve the upgraded schema. Keep migration history and audit evidence.
- Do not drop evidence tables or weaken reminder, quarantine or activation constraints to make rollback easier.
- Closure of this gate requires the recorded production-shaped rehearsal result and a reviewed compatible rollback target. A local migration run alone is insufficient.

### 3. Compatible shadow deployment

- Obtain separate release approval before merging or deploying. Then deploy the reviewed candidate with the `email-first-pilot` operating profile and pause overrides for client messaging, automatic reminders, links, invitations, document intake and scan release as appropriate.
- The deployed SHA and trusted runtime attestation must match the frozen candidate.
- Automatic reminders, client messaging and live card payments must remain disabled. New documents remain quarantined. Production receives no live Stripe secret.
- Confirm `/api/version`, `/api/capabilities`, `/api/health`, schema health and the rollback deployment ID. Record the deployment only after those checks pass.

### 4. Shadow opening

Use approved internal or fictional records only. No real firm or client should be invited during this gate.

- Sign in as the named operator accounts and verify firm/team boundaries, navigation, reports and exports.
- Confirm zero active company reminders, zero queued customer messages and no unintended outbox inserts.
- Verify the operations/trust panels show the real scheduler, recovery and release status. A green local test is not production scheduler evidence.
- Exercise a rollback or emergency-pause tabletop using the named operator and stop conditions. Record who can pause, who can roll back and how clients are protected if a screen fails.

### 5. First firm authorized

One narrow exercise may begin only after a separate, explicit owner approval names:

- exactly one nominated firm and its authorized staff accounts
- the manual workflow and data in scope
- whether any external message is permitted, its sender and approved recipients
- named primary operator, reviewer and incident owner
- rollback/stop owner and the observation period

The existing F1 release evidence must also pass. It covers trusted commit attestation, migrations, fresh capture/database/storage recovery, provider approvals, retention/recovery/data-processing policy, incident owner, zero reminders and the operating profile. Missing or conflicting evidence blocks release.

## Stop conditions

Pause the exercise, preserve audit evidence and escalate to the named operator if any of the following occurs:

- unexpected active company reminder, automatic queued message or outbound provider attempt
- unapproved recipient, sender or firm visibility
- stale/failed scheduler or database health
- untrusted or mismatched runtime version attestation
- document release outside quarantine or access by an unintended identity
- live payment credential or charge appearing when only manual/internal collection was approved
- failed rollback candidate, stale recovery evidence or unresolved unknown delivery result

Use existing revocation and emergency pause controls immediately. Do not replay an unknown send or delete evidence as a first response.

## After the first-firm observation

The F3 scorecard is advisory and records onboarding time, staff minutes, client-response baseline, safety counters and the buying decision. Continue, revise or stop with the firm owner. Live provider onboarding, live card payments, broad invitations and automatic reminders each require a new explicit decision. A passing controlled release does not silently expand the pilot.

## Current no-go record

`docs/releases/2026-12-18-controlled-pilot-readiness.json` records the honest current position. An isolated PostgreSQL 18 upgrade from production's exact `origin/main` migration baseline applied only `0089`–`0097`, preserved all 70 existing tables and added 25 new tables; repeating the upgrade skipped all 65 migrations. H4D then proved the exact production source commit `c6066af` can serve the upgraded staging schema with zero rollback compatibility errors. On protected staging, candidate `941c2d3` passed the shadow-opening checks with all emergency pauses active, and remained healthy after the rollback build ran alongside it. Those proofs are recorded in `docs/releases/2026-12-18-h4d-protected-rehearsal.json`. The candidate is still not frozen for release, no production shadow deployment is approved and no first firm is authorized. Keep the no-go record until those later gates are completed; PR #260 remains draft, reminders stay paused and production stays untouched.
