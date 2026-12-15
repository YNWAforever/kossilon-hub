# E6 hosted onboarding implementation plan

> **For agentic workers:** Use the executing-plans or subagent-driven-development skill. Complete the steps in order.

**Goal:** Provision a disposable fictional Beta with a resumable command, then verify firm separation and recover Beta without changing Alpha.

**Architecture:** Keep a redacted per-run journal under ignored `logs/e6`. Guard provider operations with the existing sandbox policy and independently read back target IDs. Keep live rehearsal outside CI and test the orchestration with fakes. Require a protected preview, closed registration, paused reminders and empty outbound queues.

**Tech stack:** TypeScript, Node, Bun, Vercel CLI, Neon CLI, PostgreSQL and Playwright.

- [x] Add tests for dry run, collision, an ambiguous create, retry, and scope validation. Run the tests before implementation.
- [x] Implement and verify a CLI with journaled provisioning. Reconcile each step before writing. Never log credential values.
- [x] Provision Beta and check login, filings, private documents and Excel through both protected workspaces.
- [x] Restore Beta into a new database and private storage target. Compare Beta's report and PDF, then verify Alpha's application data and object are unchanged.
- [x] Record cleanup, local test results and remaining limits. Keep PR #260 in draft and verify GitHub CI separately.

## Execution notes

- Beta reused the already-initialized E4D hosting shell and its empty protected preview slot. A new Neon project supplied the database, Auth and storage. No new deployment used a production target.
- Neon endpoint verification uses its read-only API. Vercel's empty cron list is treated as no jobs. A pending deployment with an uncertain outcome cannot be reissued automatically.
- The browser process runs on Node. Verified scope and session values are passed through a private process pipe. The temporary-access journal retains notes and project IDs only, so an interrupted run can revoke its own automation access.
- Run `20261215-e6b00a01` verified reciprocal application denials and independent hosted recovery of 71 tables, 56 migrations, the Excel row, and the PDF. Alpha's application tables and PDF were unchanged. Fictional sign-in created sandbox session records.
