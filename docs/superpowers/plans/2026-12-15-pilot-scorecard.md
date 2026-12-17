# Pilot Scorecard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add an auditable scorecard that converts design-partner evidence into a clear continue, revise or stop decision.

**Architecture:** One Pilot Control Centre read combines release-gate blockers, system-derived safety measures and operator-recorded baseline/target/actual metrics. Scorecard writes require Admin identity and optimistic revision. The scorecard records evidence but never launches, deploys or contracts a pilot.

**Tech Stack:** TypeScript, Zod, PostgreSQL, TanStack Start server functions and React.

**Spec:** The user's selected F3 pilot scorecard proposal.

## Global Constraints

- fictional data and automated tests only.
- Reminders remain paused.
- No real client contact, payment, email, WhatsApp or production release.
- System measures and operator claims remain visibly distinct.
- Missing or stale evidence remains unknown and blocks a pass.
- Willingness to pay remains an owner-recorded decision with a source note.

## Review Focus

- A target lower than baseline for a reduction metric.
- Missing actuals, stale system evidence or zero denominator handling.
- A failing safety control hidden by good productivity numbers.
- Stale scorecard revision or non-Admin write.
- “Pass” implied when willingness-to-pay evidence is absent.

### Task 1: Scorecard schema

**Files:** Create `db/migrations/0092_pilot_scorecard.sql`; modify schema and registries.

- [x] Add one active pilot record per revision with explicit baseline/target/actual values and an audit history.

### Task 2: Pure decision rules

**Files:** Create `src/features/pilot/scorecard.ts`, tests.

- [x] Test every metric direction, missing evidence, safety override, denominator rules and outcome labels.

### Task 3: Repository and system metrics

**Files:** Create `src/features/pilot/scorecard-repository.ts`, integration tests.

- [x] Derive safe system measures, require current Admin, serialize revision and record audit.

### Task 4: Pilot Control Centre

**Files:** Create `src/features/pilot/pilot-panel.tsx`, `pilot-server.ts`, tests; create `src/routes/pilot.tsx`; modify navigation.

- [x] Add release blockers, scorecard entry, outcome preview and fictional readiness receipt to one Admin-only page.
