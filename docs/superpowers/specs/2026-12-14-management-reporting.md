# Phase D3 · Management Reporting

Managers and administrators can preview and download weekly outstanding returns, monthly filing performance, staff workload, renewals, unresolved exceptions and payment collection from the existing portfolio. Use Traditional Chinese, Hong Kong business dates, firm scope for admins and current team scope for managers. Give each report a clear period, metrics, export timestamp and a table.

## Design

Use a fresh, read-only database transaction on each preview or export. Reuse the scoped portfolio classification for open items and the payment evidence rules for collections. The current dashboard page would be incomplete, and persisted snapshots or scheduled deliveries would add retention and dispatch concerns. Use bounded on-demand reads, with explicit overflow errors and a company/CR search. No truncation. Monthly performance describes the current status of filings due in the selected month, not a reconstructed filing submission date.

Generate Excel and PDF in the browser. Include no recipient, phone, email, file path, raw note, invoice identifier, provider payload or internal database ID. Store text as literal cells. Do not log client data, trigger messaging, change contacts, alter assignment or activate reminders. No migration or provider change. All tests use automation and fictional fixtures.
