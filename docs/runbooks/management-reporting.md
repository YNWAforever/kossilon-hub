# Phase D3 · Management reporting

Open **總覽 → 管理總覽 → 管理報表** or **系統運作 → 客戶組合與例外 → 管理報表**. Administrators see the firm. Managers see their current team. Other roles cannot read these reports. The report panel is available in the production data mode and in the isolated fictional browser tests. It has no email, WhatsApp, contact, assignment or reminder controls.

## Six on-demand reports

| Report           | What is counted                                                                                                                                                                                                                                                 |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 每週待辦申報     | Open annual returns already overdue or due today through seven days ahead. Matches the portfolio's inclusive upcoming cutoff.                                                                                                                                   |
| 每月申報進度     | Annual returns with a filing deadline in the selected Hong Kong month, showing their current status and recorded completion day. Filed and completed are distinct statuses. Completion day does not establish submission time.                                  |
| 職員工作量       | Open annual returns and active renewals grouped by responsible person. Count internal follow-ups and pending acknowledgements separately. Unassigned work has its own row. A team label and number distinguish duplicate names within the result.               |
| 服務續期一覽     | Active overdue renewals and those due in the 90 calendar days beginning today.                                                                                                                                                                                  |
| 逾期及未解決例外 | One row per affected filing, renewal or company. Includes portfolio exceptions plus follow-ups that are due, blocked, awaiting handover or awaiting supervisor review. A cancelled reminder does not establish delivery. Check history before further action.   |
| 收款概覽         | Invoiced HKD payments for eligible annual returns. Credit requires verified evidence for the current document version and a clean provider scan. Remaining balance is calculated per invoice with a floor of zero. A payment label alone contributes no credit. |

Reports use active client companies and exclude fixtures and historical imports. Dates and generation times are Hong Kong local time. The monthly selector accepts current and earlier due months. Current statuses describe the moment the report runs. This is operational reporting and does not reconstruct historical snapshots or a cash-flow statement.

## Export behavior

The report inherits the portfolio's submitted company name or CR search. The page number, drill-down and other queue filters do not constrain the report. Apply a narrower search if needed. The preview shows totals across the full result and up to eight rows. Downloads include all matching rows up to 1,000. Larger results are refused before export. No partial file is silently substituted.

Use **更新報表** to refresh the current report or **套用** to apply a changed search. Each preview and export rechecks the staff identity and uses a fresh read-only database snapshot. Changes between preview and export can affect counts. After a successful download, the preview shows the file's totals, timestamp and first eight rows. If the last matching item cleared, the preview shows an empty result and no file is generated.

A separate membership check protects the final download. A newer preview cancels an in-progress export. On an access or membership change, close and reopen the report under the correct team. No report file is saved on the server.

Excel uses literal text cells, numeric amounts, frozen headers and column filters. PDF uses an A4 landscape layout, searchable Unicode text and repeated column headings. Its Traditional Chinese typeface is [Noto Sans TC](../../src/features/operations/reports/font/LICENSE) from `@fontsource/noto-sans-tc@5.3.2`, regular weight, licensed under OFL 1.1. Font bytes are served locally. If a required glyph is unavailable, use the Excel output. Treat downloaded files as confidential. They include company and staff names and may contain balances. They exclude raw notes, contact fields, invoice identifiers, document locations and provider payloads.

## Verification and rollout

No database migration, runtime binding, provider activation or scheduled reporting task is needed. Use the ordinary review and release workflow. Report data depends on the existing D1/D2 schema. Missing follow-up support blocks reports which depend on it.

- Automated SQL tests in the existing portfolio and handoff suites use rollback fixtures on disposable PostgreSQL.
- Report and panel tests cover dates, over-limit handling, permissions, membership changes, cancellation and Excel round-tripping.
- The existing standalone browser check exercises all six types and downloads fictional files without network access. Build it with `node e2e/today-trial/build.mjs --readiness` and run `node e2e/readiness-trial/check.mjs`. No manual assessment is required.
