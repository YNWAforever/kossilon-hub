# Client Request Centre Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let an Admin create a limited, expiring client response link, then let the token holder confirm or correct requested facts without signing in or receiving an automated message.

**Architecture:** The server generates a 256-bit token, stores only its SHA-256 hash with an immutable company snapshot and expiry, and returns the raw token once to staff. A public response route keeps the token in the URL fragment and submits it by POST. Submission is single-use and appends a system timeline event without changing contacts or reminders.

**Tech Stack:** TypeScript, Zod, PostgreSQL, TanStack Start server functions and React.

**Spec:** The user's selected F2 client-response proposal.

## Global Constraints

- fictional data and automated tests only.
- No email, WhatsApp, contact change or reminder activation.
- Staff creation/list/revoke access is Admin-only and live-production only.
- The public response API exposes only the recorded snapshot and request prompt.
- Tokens exist only in the fragment, request body and one-time staff result. Store only hashes.
- Expired, revoked, malformed and submitted tokens fail closed and reveal no company identity.

## Review Focus

- Token leakage through query strings, logs, list responses or audit metadata.
- A late duplicate submission overwriting the first response.
- Cross-company access or a changed company snapshot.
- Unsafe free text and note-length boundaries.
- Submitting after expiry or revocation.

### Task 1: Request schema

**Files:** Create `db/migrations/0091_client_response_requests.sql`; modify schema and migration registries.

- [x] Add the request table, strict status/expiry/response constraints and timeline-safe metadata.

### Task 2: Pure request contract

**Files:** Create `src/features/pilot/client-requests.ts`, tests.

- [x] Test token format/hash, safe snapshot, response choices, expiry, note rules and redacted output.

### Task 3: Staff and public repository boundaries

**Files:** Create `src/features/pilot/client-request-repository.ts`, `client-request-server.ts`, integration and boundary tests.

- [x] Prove Admin recheck, one-time token return, single-use submission, no cross-company read and no contact/reminder writes.

### Task 4: Staff and public UI

**Files:** Create `src/features/pilot/client-request-panel.tsx`, `client-response-page.tsx`, tests; create `src/routes/respond.tsx`; modify `src/features/auth/route-guard.ts` and public route tests.

- [x] Test manual link copy, request list, revoke, confirm/correct flow, expiry and duplicate submit handling.
- [x] Keep the token in the URL fragment and never render it in visible text.
