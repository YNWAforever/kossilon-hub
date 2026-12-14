# Management Reporting Implementation Plan

Use the executing-plans skill for the implementation and an independent final review.

**Goal** — Give authorised managers six on-demand reports from the portfolio with checked Excel and PDF output.

**Architecture** — Shared scoped SQL and a typed report snapshot feed the preview and two browser writers. Reads are isolated from the outbox and follow-up commands.

**Tech stack** — TanStack Start, React, PostgreSQL, Vitest and Playwright.

**Spec** — [Phase D3](../specs/2026-12-14-management-reporting.md)

## Constraints and review focus

Use only automated checks with fictional data. Keep production untouched. Reject stale roles, unsupported filters and excessive result counts. Check Hong Kong dates, duplicate owner names, verified payment evidence, spreadsheet formulas and untrusted text. Ensure an old response cannot trigger a download after a role change.

- [x] Add automated contract and PostgreSQL coverage for scope, totals, period boundaries, safe projection and pagination.
- [x] Implement the typed management report snapshot, read-only queries and guarded server endpoint under src/features/operations.
- [x] Add workbook round-trip and PDF checks. Reuse the small ZIP writer, and render reports without remote services.
- [x] Connect a manager-only report panel to Operations. Add automated interactions, download validation and mobile layout checks.
- [x] Run scoped and repository tests, type checks, lint, build and independent review. Document limits and verify the working tree.

## Implementation decisions and review

- Reuse the portfolio SQL before paging. Weekly deadlines include overdue work and today through day seven, matching the dashboard. The renewal report covers overdue work and 90 calendar days including today. The monthly selector groups by the Hong Kong due month.
- Use the existing payment evidence predicate. Unverified or superseded evidence never counts as collected. Exclude unissued invoices and calculate each outstanding balance separately.
- Keep workbook and PDF generation on the device. Embed literal text and numeric cells in Excel. Load the bundled Noto Sans TC face for searchable PDF output. Warn on missing glyphs and leave Excel available.
- The independent review found an access-change race, ambiguous duplicate names, different date cutoffs and missing-glyph handling. Added tests for each. Bind downloads to the current identity, team, role and staff access revision and recheck before saving. Cancel late downloads after a failed preview, role loss or unmount.
- Automated verification covers fresh role checks, cross-team scope, stale access, literal workbook values, the last row beyond page one, six previews and both download formats. See the [report guide](../../runbooks/management-reporting.md).
- Final local suite with Node 24 and disposable PostgreSQL 18.7 passed 3,846 tests and skipped 57. TypeScript, lint, build and both offline browser sizes passed. Twelve fictional sample files passed automated content checks. No manual assessment or production change was performed.
