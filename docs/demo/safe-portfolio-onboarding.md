# Safe portfolio onboarding

Phase B · 13 December 2026 · Local rehearsal

The pilot uses scheduled email for annual returns and service renewals. Every company starts paused, including companies that already have primary contacts. Contact imports cannot enable delivery. Only an active administrator with a current staff identity can import, approve or pause. The company page shows the state to staff who can already view that company.

## Try it offline

Open the [offline exercise](../../logs/portfolio-trial/index.html) locally. To generate it from the checkout, run `node e2e/today-trial/build.mjs --portfolio`. Run `node e2e/portfolio-trial/check.mjs` with Playwright installed to check the phone and desktop layouts. Set `PLAYWRIGHT_BROWSER_CHANNEL=chrome` to use installed Chrome.

The exercise uses the real panels and row matching with in-memory companies and simulated server responses. It blocks network access. Use only the supplied fictional records. Reloading resets the exercise.

1. Choose **預覽聯絡人**. Expect one selectable contact for 海嶺貿易, two duplicate CR rows, one unmatched company and one invalid address. Both duplicates must be held.
2. Select the valid row and confirm. Follow the company link and verify **自動提醒已暫停**.
3. Choose **預覽啟用**. Check the address, date, one filing and one renewal. The approval button stays disabled until you acknowledge the recipient. The counts describe eligibility at preview time. They do not establish delivery.
4. Enable this fictional company. Choose **暫停提醒**, then repeat the approval. Use **模擬更換主要聯絡人**. Verify the company pauses again, the preview shows the new address and the acknowledgement is clear.
5. Restart. Change one duplicate CR to `0012347`, remove the other occurrence of that CR and preview again. Only unique, valid matches can be selected. Changing the input clears earlier selections.

## Operator workflow after a separately approved release

Open **月表匯入 → 匯入主要聯絡人** and select **下載 Excel 範本** for a [blank contact sheet](../../src/features/portfolio/primary-contacts.xlsx). The existing monthly filing importer has its own review process. Paste tab-separated cells including the header or select one Excel sheet in a .xlsx file up to 1 MiB. Use at most 100 data rows. The template formats all four columns as text. When copying from another workbook, paste values only and check the leading zeros.

| CR | Name | Role | Email |
| --- | --- | --- | --- |
| 0012345 | 陳欣 | 董事 | yan@example.test |

Match only existing active client companies by CR. Keep leading zeros. Remove formulas and extra columns. Correct duplicate CRs, unknown companies and invalid addresses in the source. Review existing contacts individually on the company page. The importer never replaces a primary contact or duplicates a saved email in that company. An existing secondary contact can be promoted in the company editor.

Preview, compare each company and recipient, then select rows and confirm. Only selected eligible rows are applied, together in one transaction. A changed preview, conflicting edit or lost connection calls for checking the current company record and previewing again. Check the timeline for the administrator and time. Contact details stay out of the new audit metadata.

Approval is separate for each company under **客戶 → 聯絡人**. Verify the authorised recipient and all relevant filing and renewal dates. Activation covers future eligible email as well as the next scheduled run, even if today's count is zero. Recheck the filing's delivery evidence before any follow-up. Never infer that a message was sent from a preview.

Changing, replacing, demoting or deleting the primary contact pauses that company. Edits to other contacts do not. Pausing cancels eligible unsent reminders, including claims that have yet to begin dispatch. A provider call already started may still deliver. Reconcile those outcomes before proceeding. Cancelled milestones remain spent to avoid replay to a different recipient. Review cancelled work manually, especially the final one-week reminder. Other staff alerts and manual correspondence have their own rules.

## Release boundary

This rehearsal grants no production authority. Keep real client contacts and scheduled delivery untouched. WhatsApp remains disabled for automatic reminders. Document quarantine and scanner settings are unchanged.

- Ship the compatible application before applying [0087](../../db/migrations/0087_company_reminder_activation.sql). Without the new columns automatic reminders fail closed. Pause scheduled jobs through the transition and drain older workers. Check for started attempts, outstanding reminders and staff alerts before the change.
- Rehearse the exact migration on an isolated copy of the target lineage. Verify the historical release receipt and existing 0086 ledger entry. Prepare a reviewed, target-specific transaction and obtain separate owner approval for the target, checksum, queue cancellations and migration receipt. Do not replay the historical ledger or use the generic migration runner against it.
- Check the new columns and both enabled triggers, zero active companies, cancellation counts, unaffected staff alerts, unchanged delivery evidence and no provider calls. Check Today and Operations agree for the same company. Keep existing contacts paused. Obtain separate business approval before any live contact import or activation.
- If checks fail, keep jobs stopped. Roll back an uncommitted transaction or fix forward with a compatible build. An older worker can ignore the pause. Never restore old queued mail or remove spent milestones as a rollback shortcut.
