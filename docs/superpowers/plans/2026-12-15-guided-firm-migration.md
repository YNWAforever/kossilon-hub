# Guided Firm Migration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Add a reviewed, all-or-nothing import of new companies and optional initial annual-return cases for a design-partner firm.

**Architecture:** A strict parser turns one Excel sheet or tab-separated paste into normalized rows. A preview matches owners and existing company identifiers. Apply rechecks the active Admin and live rows inside one transaction, inserts only selected ready rows, records an import receipt and leaves every reminder paused.

**Tech Stack:** TypeScript, Zod, existing XLSX reader, TanStack Start server functions, React, PostgreSQL.

**Spec:** The user's selected F2 guided-market-import proposal.

## Global Constraints

- fictional rows and automated tests only.
- Admin-only import with current identity rechecked inside the transaction.
- Never update an existing company or contact.
- Never activate reminders or create contacts/outbox rows.
- Preview makes no database writes. Apply is atomic.
- Do not forward formulas, unsafe cells, filenames or database errors to the browser.

## Review Focus

- Duplicate CR, duplicate BR, in-file duplicates and existing identifiers.
- Unknown or cross-team owner email.
- Invalid dates, year mismatch and filing due date not equal to made-up date plus 42 days.
- Stale preview after another import.
- Partial insertion or misleading success after rollback.

### Task 1: Migration receipt table

**Files:** Create `db/migrations/0090_guided_firm_migration.sql`; modify `src/server/db/schema.sql`, migration registries and DB test registry.

- [x] Add an audited import receipt table with actor, source fingerprint, counts and timestamps.
- [x] Register the migration as rollout optional.

### Task 2: Parser and preview rules

**Files:** Create `src/features/pilot/migration.ts`, `migration.test.ts`.

- [x] Write failing tests for workbook/paste headers, limits, identifiers, owners, dates, duplicate/existing rows and token changes.
- [x] Implement normalization and preview classification.

### Task 3: Repository and server boundary

**Files:** Create `src/features/pilot/migration-repository.ts`, `migration-server.ts`, integration tests.

- [x] Prove Admin recheck, all-or-nothing inserts, import receipt and zero reminder/contact/outbox side effects.
- [x] Implement preview and apply.

### Task 4: Review UI

**Files:** Create `src/features/pilot/migration-panel.tsx`, `migration-panel.test.tsx`; modify `src/routes/imports.tsx`.

- [x] Test preview, row selection, stale review, atomic success and generic failure.
- [x] Render the template columns and explicit “no updates/no reminders” copy.
