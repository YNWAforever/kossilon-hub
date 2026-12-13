# Portfolio readiness and exceptions implementation plan

> For implementation use the executing-plans skill. Track each step with the checkboxes below.

**Goal** — Make the next deadline and outstanding exceptions visible without altering any record.

**Architecture** — A scoped SQL read returns the counts and a deadline-ordered page in one snapshot. The Operations route owns the filters and return path. It renders a staff-only view separate from system maintenance.

**Tech stack** — TypeScript, TanStack Start, React Query, PostgreSQL, Vitest and Playwright.

**Spec** — [C1 and C2](../specs/2026-12-13-portfolio-readiness-design.md)

## Global constraints

Use fictional data only. All company reminders stay paused. No new write surface, migration, provider call, release or customer data export. Reuse the existing actor scope and filing approval checks.

## Review focus

Test cross-team access, later filings obscured by an earlier deadline, zero versus failed reads, business midnight and notifications from previous periods. Verify that a quarantine or pause cannot be mistaken for approval or delivery.

### 1. Queries and boundaries

- [x] Add failing contract and PostgreSQL checks in `src/features/operations/portfolio*.test.ts`. Register the database tests in `src/test/db-integration-files.ts`.
- [x] Implement `portfolio.ts`, `portfolio-repository.ts` and `portfolio-server.ts` in that directory. Validate only search, filter, page and optional company ID. Derive actor and date on the server. Return a `PortfolioPage` with global counts, up to 50 rows and the filtered total.
- [x] Run scoped tests against a disposable database. Prove the second page, role boundaries, redacted cancellations, stale cutoffs and the absence of side effects. Commit the read contract.

### 2. Operations workflow

- [x] Add failing `portfolio-panel.test.tsx` and route checks covering drill-down, return, access loss, refresh, failed reads and demo isolation.
- [x] Implement `portfolio-panel.tsx`, route state in `src/routes/operations.tsx`, safe return links in `daily-view-state.ts` and invalidation alongside existing reminder reads.
- [x] Run component and route tests. Commit the staff view.

### 3. Verification

- [x] Build a local fictional walkthrough from the actual components. Check keyboard interaction, layout at 390 and 1280 pixels and accessibility with no network requests.
- [x] Verify lint, types, production build, regression tests, branch review and a clean diff. Record limitations and the operator exercise in `docs/demo`.

### Review decisions

The first review identified gaps around party-specific evidence, scan safety, independent approval status, staff-profile eligibility and unexpected URL parameters. Follow-up review identified the time between receipt and evidence linking. The final regression covers that sequence with two parties, one receipt and a subsequent rejection. The application displays the receipt once, and never writes a link or decides which person supplied it.

The [walkthrough and scorecard](../../demo/portfolio-readiness-trial.md) are for an isolated staff exercise. Human results are pending.
