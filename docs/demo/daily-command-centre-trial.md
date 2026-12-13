# Daily Command Centre · staff trial

**Question for Kossilon:** Can a colleague taking over the queue identify the next filing, its owner, the outstanding document and a safe action in 30 seconds?

## Set up a private exercise

Open **before.html** and **index.html** locally. The first uses the Today page at [the previous release](https://github.com/YNWAforever/kossilon-hub/commit/afa4e9c0072dcedb2973aece51fa94c035eaf45f), the second uses the proposed Today page. Both use the product's Traditional Chinese interface, 100 fictional companies and a fixed exercise date of 13 December 2026. The other tabs have no sample work.

Each file works on its own. The queue uses the actual Today screen. Simulated reads supply the cases and reminder decisions. **開啟案件** leads to a short fictional reference sheet in both versions. The sheet stands in for a separate lookup in Operations and the full filing. Treat screen changes as a comparison within the exercise. Do not extrapolate time savings to production.

The trial has no sign-in, database or sending service. Use only fictional information. There is no need to upload a file, change a contact or enter a real email address. Reload to reset.

## Run the comparison

1. Invite two staff members to participate outside client work. Use the same device, screen size and zoom for both rounds. Do not show them the answer key.
2. Start each round on 今日工作 → 今日要追, sorted by 到期日先後. Use the **group** in 搜尋今日工作, for example A1. Confirm five competing cases are visible. Keep individual case codes hidden from the operator until scoring. Choose groups A1, A2, A3, A4 and A6 for operator 1 before and B1, B2, B3, B4 and B6 after. Reverse the sets for operator 2. Shuffle task order within each set.
3. For the outage task only (A6 and B6), click **模擬預覽失敗** once after the five rows load. In the original version the failure appears when the operator opens the reference sheet. In the proposed version it appears in the queue. The control is part of the offline exercise only.
4. Start the clock when the prepared queue is visible. Ask **「邊宗申報最早到期？邊位跟進？第一份欠缺或退回嘅文件係咩？下一步應該點做？」** Record the time when all four answers are given. Score the earliest case, its owner, the first missing or rejected item and the safe next action given the reminder status. Only the handover asks for every document. Count each change of screen, excluding expansion of document details. A wrong delivery claim is a separate failure.
5. Finish with a handover. Clear search and ask the covering colleague to choose the earliest filing. The expected first row is 001. Ask for all three missing documents and why the automatic reminder cannot proceed. Use the extra-item disclosure with the keyboard. Open the case and return, then check the second page starts at 051.

### Facilitator key

The last digit of the group selects the exercise, for example A2 → 002 and B2 → 052.

| Set A | Set B | First document | Safe next action |
| --- | --- | --- | --- |
| 001 · 陳小姐 | 051 · 梁小姐 | Signed NAR1 | Missing primary contact. Flag it for the owner. Saving a contact could allow an automatic send. |
| 002 · 黃先生 | 052 · 林先生 | Rejected business registration copy | Review the rejection and arrange a manual follow-up decision. The current milestone was used. |
| 003 · 梁小姐 | 053 · 陳小姐 | Register of members | Eligible for email. Check delivery evidence before considering follow-up. Eligibility proves neither sending nor receipt. |
| 004 · 林先生 | 054 · 黃先生 | Register of directors | No automatic reminder this time. Check prior evidence and the outstanding task. |
| 006 · 黃先生 | 056 · 林先生 | Signed NAR1 | Simulate the outage. The decision is unknown. Retry the read, then identify the missing contact. |

Bonus case 005 is a historical import. It stays visible for staff work and is excluded from automatic reminders. For 001 the other two documents are 董事、成員確認書 and 公司章程.

### Scorecard

Copy this table once per operator per round. Use anonymous codes such as P1 and P2. Do not record names, case details or addresses from actual clients.

| Operator | Round | Code | Seconds | Screen changes | Four answers correct? | Mistook eligibility for delivery? | What caused delay? |
| --- | --- | --- | ---: | ---: | --- | --- | --- |
| | | | | | | | |
| | | | | | | | |
| | | | | | | | |
| | | | | | | | |
| | | | | | | | |

Compare the ten original attempts with the ten proposed attempts. The target is **at least 8 of 10** correct within 30 seconds in the proposed version, zero mistaken delivery claims and fewer median screen changes. If the original median is zero, keep it at zero. Report raw counts, median time and the handover observation. These are targets pending staff participation.

## Portfolio onboarding follows the trial

The import rehearsal uses the existing monthly workbook flow on a disposable database. It tests annual-return rows for mapped companies. It does not provision live customer contacts.

| Scenario | Expected outcome for a future onboarding release |
| --- | --- |
| Upload the same workbook twice, or resume a cancelled job | No repeated filings, work items or notifications. |
| Unmapped company, duplicate ID, missing name or invalid due date | Hold affected rows for correction. Show the row and reason before applying. |
| A company is paused and an operator edits a primary contact | Keep automation paused. Verify both the next sweep and a message that was already queued. |
| A contact or filing changes after the preview | Require a fresh preview before deliberate activation. Retain the actor and time of the decision. |
| An operator activates one approved company | Only that company becomes eligible. Keep WhatsApp disabled and documents quarantined until scanning is separately approved. |

Treat the pause and activation controls as the next design decision. The current production scheduler can act when a contact becomes reachable. Do not use live contacts to rehearse onboarding.

## External validation

Once outreach is authorised, use only the [public read-only demo](https://kossilon-hub-demo.vercel.app/) and fictional exercises. Ask three operators at independent firms about their last handover delay, how often it occurs, who owns the buying decision and what improvement would justify a paid trial. Record interest, a requested follow-up and a named buyer with a specific pilot scope separately. Consider a second isolated environment when at least two request follow-up and one identifies a buyer and scope. Keep external users out of Kossilon's workspace.

## Rebuild and check

From the repository root with the existing dependencies and Playwright Chromium installed, run the following. The optional baseline build needs the previous release in Git history. Use the local Chrome channel for the check if Playwright Chromium is unavailable.

```powershell
node e2e/today-trial/build.mjs
node e2e/today-trial/build.mjs --baseline
$env:PLAYWRIGHT_BROWSER_CHANNEL = "chrome"
node e2e/today-trial/check.mjs --baseline
```

The output is in `logs/today-trial/`. The checks use an offline browser. A separate PostgreSQL test in `src/features/operations/reminder-preview.integration.test.ts` covers real query scope and data integrity. Run database tests only with a verified disposable seeded database.
