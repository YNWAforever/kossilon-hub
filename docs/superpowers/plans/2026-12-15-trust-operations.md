# Phase E8A Trust and Operations Implementation Plan

> **For agentic workers:** Use test-driven development and verify each task before continuing. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the existing Operations readings into prioritised, actionable trust controls and add an audited global emergency pause for company reminders.

**Architecture:** Pure rules in `src/features/trust/controls.ts` classify current schema, scheduler, maintenance-lease and queue evidence into controls and alerts. `buildOperationsHealth` includes those rules in the existing staff-gated read. A new `src/features/trust/repository.ts` reads aggregate reminder safety and, for a current verified Admin only, atomically pauses every active company through the 0087 trigger that cancels unstarted company reminders. The UI adds a Trust controls panel with explicit confirmation for that action. No new migration, outbound notification, or provider call is introduced.

**Tech Stack:** TypeScript, Zod, TanStack Start server functions, TanStack Query, React Testing Library, PostgreSQL integration tests with Vitest.

**Spec:** The user's approved E8A recommendation in the conversation, particularly production scanner governance, operational alerts, release safety and the emergency pause control. This first implementation slice covers live operational alerts, emergency reminder pause and the associated operator runbook. Retention/offboarding automation, external alert delivery and production backup evidence ingestion remain future approved work.

## Global Constraints

- Fictional fixtures and automated tests only.
- Keep all reminders paused in every existing environment. Never invoke the emergency pause against a non-test target.
- No real client emails, contact changes, production deployment or production configuration changes.
- Keep draft PR #260 in draft. No merge.
- Missing or failed evidence is unknown or an alert, never a healthy zero.
- Staff may read trust status. Only a current verified Admin may execute the emergency pause.
- An action failure returns a generic message and never raw SQL, tokens or contact details.
- The emergency pause cancels only unstarted scheduled customer reminders. It does not claim to recall an already-started delivery.

## Review Focus

- A partial outage: one failed read must remain unknown while independent controls still show what they know.
- A queue with only retrying work is a warning, while a terminal failed row is critical.
- The auto-pause action must double-check the current Admin identity inside the write transaction.
- An already in-flight reminder must be reported as not recalled, not counted as cancelled.
- Repeated pause requests must be idempotent and must not create duplicate audit rows.

### Task 1: Pure trust assessment

**Files:**

- Create: `src/features/trust/controls.ts`
- Create: `src/features/trust/controls.test.ts`

**Interfaces:**

- `assessTrustOperations({schema, maintenance, queues, schedulerLeases, now})` returns `TrustAssessment` with per-control status and prioritized alerts.

- [ ] Write failing tests for schema drift, unavailable evidence, scheduler states, lease anomalies, failed/retrying/due/old work, healthy thresholds and alert ordering.
- [ ] Implement pure rules with named thresholds and Chinese summaries/actions.
- [ ] Run the focused test and verify pass.

### Task 2: Reminder safety and audited emergency pause

**Files:**

- Create: `src/features/trust/reminders.ts`
- Create: `src/features/trust/repository.ts`
- Create: `src/features/trust/repository.integration.test.ts`
- Create: `src/features/trust/server-fns.ts`

**Interfaces:**

- `createTrustRepository(sql)` returns `reminderSafety()` and `pauseAllCompanyReminders(actor)`.
- `pauseAllCompanyReminders` server function requires `.validator(z.strictObject({confirm:z.literal("pause-all")}))`, `requireStaffActor`, current data/provider mode and an Admin actor.

- [ ] Write a failing database test with fictional companies and reminder rows proving Staff/Manager/revoked Admin denial, exact unstarted-row cancellation, in-flight-row preservation and report, manual correspondence preservation, timeline audit per company, revision increments and idempotence.
- [ ] Implement the aggregate read and atomic Admin-only pause using existing 0087 trigger. Do not duplicate or replace its cancellation SQL.
- [ ] Implement the guarded server function.
- [ ] Run the disposable PostgreSQL integration test and verify pass.

### Task 3: Integrate into Operations

**Files:**

- Modify: `src/features/operations/repository.ts`
- Modify: `src/features/operations/server-fns.ts`
- Modify: `src/features/operations/server-fns.test.ts`
- Add: `src/features/trust/trust-centre-panel.tsx`
- Add: `src/features/trust/trust-centre-panel.test.tsx`
- Modify: `src/routes/operations.tsx`
- Modify: `src/routes/-operations.interaction.test.tsx`

**Interfaces:**

- `MaintenanceRunRepository.reminderSafety?()` returns aggregate counts or throws (shown unknown).
- `OperationsHealthView` includes `trust` and `reminderSafety`.
- `TrustCentrePanel` receives `trust`, `reminderSafety`, `actor`, `onChanged`; displays overall status, alerts/controls, aggregate reminder state and Admin-only confirm/cancel/execute emergency pause.

- [ ] Write failing unit/UI tests for prioritised alerts, unknown evidence, Admin-only action, two-step confirmation, cancellation without mutation, success feedback/refetch and generic failure.
- [ ] Integrate repository aggregate read and pure trust assessment into `buildOperationsHealth`; keep partial read failures unknown without leaking raw errors.
- [ ] Render panel in protected production Operations view; wire success to refresh both operations data and trust panel props.
- [ ] Run focused Vitest/type/lint checks.

### Task 4: Operator runbook and verification

**Files:**

- Add: `docs/runbooks/trust-operations.md`
- Add: operator report outside branch under `Phase-E8A-2026-12-15/`

- [ ] Document alert meanings/thresholds, emergency pause exact scope and in-flight limitation, scheduler evidence, release/rollback and backup/restore links, evidence table and unautomated future work.
- [ ] Run focused unit/UI tests, local disposable PostgreSQL integration, root lint/typecheck and relevant existing operations tests.
- [ ] Commit on draft branch, push draft PR #260 and verify GitHub CI.
- [ ] Keep all real environments unchanged and report evidence honestly.

### Task 5: Machine-readable alert probe for external paging

**Files:**

- Create: `src/features/trust/probe-http.ts`
- Create: `src/features/trust/probe-http.test.ts`
- Modify: `src/server/runtime-env.ts`
- Modify: `src/server/runtime-env.test.ts`
- Modify: `src/server.ts`
- Modify: `docs/runbooks/trust-operations.md`

**Interfaces:**

- `getTrustAlertProbeSecret(env)` returns a configured nonblank secret of at least 32 characters or null. It never returns a diagnostic containing the value.
- `createTrustAlertHttpHandler({ now, secret, read })` serves `GET /api/trust/alerts`. Missing/wrong bearer is 401, absent/short secret is 503, unsupported method is 405. It exposes only alert codes/severity/titles/owners/actions and aggregate counts, no recipients, queue contents, SQL errors or tokens. Critical assessment returns 503 with `ok: false`; warning returns 200 with `ok: false`; healthy returns 200 with `ok: true`.

- [ ] Write failing handler tests for auth, method, unconfigured secret, healthy, warning, critical, failure and payload redaction.
- [ ] Implement pure handler and runtime secret resolver.
- [ ] Wire before session auth in `src/server.ts`; keep it disabled without an explicit operator secret.
- [ ] Update runbook with external monitor setup, status semantics and no-email guarantee.
- [ ] Run focused tests, lint, typecheck and build.
