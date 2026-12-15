# Release Assurance Gate Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Convert the F1 launch prerequisites into a fail-closed, machine-readable gate and a trusted signed-recovery submission tool.

**Architecture:** A pure readiness evaluator validates deployment, migration, recovery, provider and operator evidence. A separate producer tool signs canonical recovery evidence and submits it without storing secrets. Both run offline in tests and never deploy, send email or alter a hosted target.

**Tech Stack:** TypeScript, Zod, Node test runner, Web Crypto and the repository's existing trust receipt contract.

**Spec:** The user's selected F1 plan in the 15 December 2026 brainstorming conversation.

## Global Constraints

- Use fictional evidence and automated tests only.
- No production deployment, production migration, Vercel setting, provider connection or real client contact.
- All reminders remain paused.
- Missing evidence blocks readiness and never renders as a pass.
- Recovery secrets come from process environment and are never arguments, logs or receipts.

## Review Focus

- A stale or different commit must block.
- A fresh capture without a successful isolated database and storage restore must block.
- A missing operator approval or pager rota must block.
- Signing must cover the exact transmitted bytes and redirects must be refused.
- A failed submission must not be reported as recorded.

### Task 1: Pure release gate

**Files:** Create `src/features/pilot/release-readiness.ts`, `src/features/pilot/release-readiness.test.ts`.

- [x] Write failing tests for ready, stale commit, missing migration, recovery mismatch, provider/policy gaps and queue/reminder risk.
- [x] Implement a strict evidence schema and deterministic blocker list.
- [x] Run the focused test.

### Task 2: Trusted recovery producer

**Files:** Create `tools/recovery-producer/contracts.ts`, `receipt.ts`, `main.ts`, `recovery-producer.check.ts`, `tsconfig.json`.

- [x] Write failing contract tests for capture, failed capture, restore, HMAC signing, redirect refusal, non-201 response and secret redaction.
- [x] Implement canonical receipt creation and the loopback HTTP transport.
- [x] Add a package script and run it.

### Task 3: Operator procedure

**Files:** Create `docs/runbooks/pilot-launch.md`.

- [x] Document release order, commit binding, recovery producer setup, operator approvals and explicit stop conditions.
- [x] Run formatting and type checks.
