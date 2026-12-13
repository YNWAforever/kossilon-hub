# Portfolio readiness and exception management

Phase C1 and C2 extend the production-mode Operations page. A secretary should be able to identify the next deadline, the responsible colleague, the blocking evidence and the safest internal action. A team lead should be able to see the later problems behind the first deadline. Test the experience on fictional records. Human timing and handover accuracy remain to be measured.

## Approaches

The owner chose staff readiness and exception handling after the [Kossilon-first roadmap](2026-12-13-kossilon-first-saas-design.md). Automated extraction needs approved scanning and review controls. Paid multi-firm provisioning needs evidence of repeat use and tenant isolation. Both remain future phases. Start with an authorised, read-only view using existing tables.

## Working choices

- One overview row per active client company. Lead with the nearest open annual filing or active renewal. Allow individual items to be inspected, including later deadlines. Show a company with no visible work as such. Historical work and fixtures stay outside this live view.
- Distinguish the number of companies from the number of items. The exception list includes overdue work, stalled overdue filings, missing or rejected requirements, received items awaiting review, unavailable owners, missing or unusable primary email, cancelled scheduled reminders and quarantined uploads. A paused company is filterable and can be otherwise healthy.
- Use Hong Kong calendar dates. Initially flag overdue filings after seven days without a filing update, human timeline entry, case note or evidence change. Repeated scheduler skips cannot count as human progress. Show the existing approval readiness decision separately from email and follow-up status.
- Admin sees the firm, Manager the assigned team, Staff their owned or reviewed filings and owned company work in that team. Recheck scope on every read. No recipients, message contents, file locations or provider identifiers belong in the response.
- Leave the existing health and dispatch screens separate. No sends, replay, activation, client edits, review decisions, uploads, scanning, migrations or production changes. Use an offline exercise to evaluate the existing 8-of-10 within 30 seconds target. A later handover and reporting project is outside this scope.
