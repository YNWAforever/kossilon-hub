# Daily Command Centre Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Help staff identify the earliest filing, its owner, first outstanding document and next safe action in 今日工作 → 今日要追.

**Architecture:** Keep the work page, counts and cursor. Return structured evidence from that page and load a separate, authenticated, page-sized reminder projection. Use the same eligibility logic as Operations, with independent error recovery.

**Tech Stack:** TanStack Start, React Query, TypeScript, postgres.js, Vitest and Playwright.

**Spec:** [Kossilon as the first customer](../specs/2026-12-13-kossilon-first-saas-design.md)

## Global Constraints

- Only the annual-return chase tab changes. Keep Hong Kong business dates, sort, scope, search, pagination and case return context.
- Never request more than 50 decisions. No provider calls, production access, contact changes, writes, migrations, new integrations or outbound communication.
- Run isolated staff exercises with fictional data. Preserve the read-only demo, disabled WhatsApp and quarantine policy.

## Review Focus

1. A document label containing 、 must remain one item. Count by checklist item.
2. A spent milestone with a required rejection means manual review, irrespective of event order.
3. A missing, duplicate or stale result must not look eligible.
4. A previous page, team or role must never supply the current decision. A retry must authorize again.
5. Switching business date at Hong Kong midnight can change eligibility. Match Operations on the same snapshot.

---

### Task 1 — Scoped reminder decisions

**Files:** Extend `src/features/operations/reminder-preview-repository.ts`. Create `today-reminders.ts`, `today-reminders-server.ts` and `today-reminders.test.ts` alongside it. Reuse `reminder-preview.ts`.

**Interface:** `getTodayReminderDecisions({ data: { caseIds: string[] } })` yields only IDs and decision codes, plus a channel or skip reason when relevant. Resolve the actor, case filters, business date, channels and portal availability on the server. Use one bounded annual query with the same candidate rules as Operations and positive identification of historical imports.

- [ ] Introduce tests for all four skip reasons, eligible email, manual review, no action, import exclusion, missing and duplicate results, malformed requests, scope and date boundaries. Example assertions include `expect(decision.status).toBe("requires_review")` for a spent rejected item and `expect(result).toHaveLength(50)` on a full page.
- [ ] Run `npm test -- today-reminders.test.ts` and confirm the new decisions are absent.
- [ ] Implement the read path. Ensure the response carries no addresses, names, document contents or delivery identifiers. Retain the Operations scan cap and do not read subscriptions in Today.
- [ ] Re-run the focused tests with `reminder-preview.test.ts`, verify parity and commit just this slice.

### Task 2 — Visible evidence and staff actions

**Files:** Modify `src/features/annual-return/work-view-repository.ts`, `work-views.ts`, `src/routes/today.tsx` and `src/routes/-today.interaction.test.tsx`. Share skip labels with `src/features/operations/reminder-preview-card.tsx`.

**Interface:** The work row supplies ordered outstanding items with labels and Missing or Rejected status. The independent query consumes only the visible chase case IDs, keyed by actor, page and search. Hide stale statuses on failure or refresh. Offer one read-only retry.

- [ ] Add interaction tests for the first readable evidence label, accessible remaining count and disclosure, delivery-neutral wording, preserved case links, retry, late results and other tabs. Assert `expect(screen.queryByText("符合電郵提醒條件")).toBeNull()` after denial.
- [ ] Run `npm test -- -today.interaction.test.tsx` and verify the missing UI behavior.
- [ ] Render structured items without splitting custom labels. Keep the case usable independently of reminder status and avoid changes to the other views.
- [ ] Run the Today, work-view and Operations interaction suites and commit the passing UI slice.

### Task 3 — Isolated portfolio trial and onboarding handoff

**Files:** Extend `src/features/operations/reminder-preview.integration.test.ts` and add a trial guide under `docs/demo/`. Keep visual evidence out of production and the release history.

- [ ] Rehearse 100 fictional companies across two 50-case pages. Compare visible IDs, role-filtered counts and reminder decisions. Assert `expect(new Set(allIds).size).toBe(100)` and unchanged message and contact counts.
- [ ] Check the scoped reads on a disposable seeded PostgreSQL instance and test mobile layout, keyboard navigation, failures and retry with isolated browser data.
- [ ] Run lint, typecheck, unit tests, build and the offline deployment gate. Review the branch and record evidence, failures and untested areas.
- [ ] Provide matched staff exercises and a scorecard. Prepare the next portfolio onboarding exercise around company-level pause, explicit activation, duplicate handling and safe import. Keep any live rollout or contact activation separate.
