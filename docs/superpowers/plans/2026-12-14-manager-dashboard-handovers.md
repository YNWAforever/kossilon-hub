# Manager Dashboard and Internal Handover Implementation Plan

Use the executing-plans skill and track each step below.

**Goal** — Show team workload and let staff coordinate internal actions from Operations.

**Architecture** — Reuse the portfolio snapshot and route. Keep internal events in their own table and resolve access from the source item. Hide unavailable follow-up controls until migration 0088 is installed.

**Tech stack** — TanStack Start, React Query, Zod, PostgreSQL, Vitest and Playwright.

**Spec** — [Approved direction and implementation scope](../specs/2026-12-14-manager-dashboard-handovers.md)

## Global constraints

Use only automated tests, fictional data and isolated local storage. No changes to production, contacts, reminders, notifications, external forms or provider configuration. No push or deployment.

## Review focus

Check month boundaries, role changes, period rollovers, duplicate submissions, failed reads and inherited reminder status. Confirm completion of an internal action cannot complete a filing.

### D1 · Manager dashboard

- [x] Add failing PostgreSQL and UI tests in the Operations feature for manager scope, counts, owner filters, closed work and month boundaries.
- [x] Extend portfolio.ts, portfolio-repository.ts and portfolio-panel.tsx. Provide manager-only metrics and workload drill-down on the portfolio, preserving search and page reset. Keep staff and demo isolation.
- [x] Run scoped integration and panel checks. Confirm counts agree with result lists beyond page one.

### D2 · Internal follow-up

- [x] Write failing transition and repository tests covering acknowledgement, blockers, review, stale writes and denied access.
- [x] Add 0088 and register optional rollout. Implement validated actions, a fresh actor check, scoped history and a guarded append. Expose subject summaries and due, pending and open filters.
- [x] Add a Traditional Chinese follow-up form and activity history. Exercise transitions and errors with automated tests. Verify no unintended writes.

### Verification

- [x] Run isolated PostgreSQL tests, browser checks at desktop and mobile widths, lint, type checking, build and the repository suite. Independently review the resulting branch and record outcomes.

## Implementation decisions

- The manager view extends Operations and has an entry point on the existing dashboard. Workload counts use the filing or renewal owner. Each internal follow-up has its own responsible person.
- A follow-up belongs to one team, company and item. Renewals also include the renewal date. The observed team and version prevent a stale submission after a transfer. The caller must independently pass current identity and source access checks.
- A supervisor may return an orphaned review for reassignment or close it independently. Losing the original assignee never transfers the source filing. Refreshing the same version preserves unsaved form input.
- The write path is isolated to migration 0088. The existing portfolio remains available without its table or migration ledger. See the [operating notes](../../runbooks/manager-dashboard-handovers.md).

## Automated evidence

- Disposable PostgreSQL 17 verified the migration, a second migration pass, permissions, handover, review, stale team and period protection, and absence of side effects.
- A fresh review identified orphaned handovers, stale team submissions, summary eligibility, refresh behaviour and missing-ledger compatibility. Regression checks cover all five.
- The focused portfolio suite passed 25 tests, including the edge cases above. The broader focused run passed 388 and skipped 13. Both browser sizes, changed-file lint, type checks and the production build passed.
- A first full run loaded older modules during review and failed three new regression cases. A clean run on a new local PostgreSQL 17 database with Node 24 passed 3,833 tests and skipped 57, with zero failures. Hosted CI and the production migration remain separate.
