# Phase D1 and D2 · Manager dashboard and internal handovers

Build from fdcf920 on a local feature branch. A manager opens the portfolio to see team workload, filters a count, then delegates an internal follow-up with a due date. The recipient acknowledges it. Staff can record notes and blockers and request supervisor review. Keep the source filing, statutory deadline and approval decision separate.

## Approaches

The approved direction extends the current portfolio. Reusing its server-side scope, counts, pagination and return path keeps exceptions consistent. A second dashboard query duplicating the evidence rules would drift. Changing the SLA queue or writing to client-visible case timelines would mix internal collaboration with operational decisions.

## Scope

Managers see their team. Admins see the firm. Staff remain limited to their existing assignments and reviews. Give managers drill-downs for active companies, upcoming and overdue work, missing evidence, staff reviews, unassigned work and Hong Kong monthly filing completions. Distinguish internal dates and current task responsibility from filing ownership. Keep closed work out of open metrics. Give eligible staff a queue of handovers they can acknowledge.

Use a dedicated append-only internal event table. One current follow-up per company, filing or subscription period. Version checks and fresh eligibility checks must reject stale, unauthorised or conflicting edits. Review requests can only be resolved by another eligible supervisor. Ended follow-ups can be started again with history preserved. No client access, external sends, contact changes, activation, evidence release or provider integration. No production changes. Use automated tests on fictional data only.
