# Portfolio readiness and exceptions

## Where to start

Open the [offline exercise](../../logs/readiness-trial/index.html) after building it with `node e2e/today-trial/build.mjs --readiness`. Run `node e2e/readiness-trial/check.mjs` with Playwright installed to repeat the checks. For installed Chrome, set `PLAYWRIGHT_BROWSER_CHANNEL=chrome`. The exercise bundles the actual portfolio panel with local example responses. It blocks HTTP requests. The detail pages and system status are stand-ins. All 100 fictional companies have reminders paused.

In the staff app, choose **系統運作 → 客戶組合與例外**. The portfolio itself only reads data. The existing case and company pages have their own controls. Leave reminders paused and do not edit contacts, submit approvals, release uploads, change assignments or send messages for this exercise.

## Read the numbers

**客戶總覽** counts active client companies in your scope. Each row shows the nearest open annual return or active renewal. Open **查看全部** to see other work for the company. Items without dates sort last. **例外跟進** shows every affected item, including later deadlines. The other filters also count items. A filing can appear under several filters and only once in the exception list.

| Filter | How to read it |
| --- | --- |
| 已逾期 / 7 日內到期 | Before today, or from today through seven days ahead, using Hong Kong dates. |
| 逾期且 7 日未更新 | An overdue filing with no recorded case, checklist, human timeline, note, document or payment activity for at least seven calendar days. Automatic reminder skips do not reset it. |
| 欠缺文件 / 文件已退回 | Required items missing or rejected. Check which document the client still owes. |
| 待內部覆核 / 文件隔離中 | Staff review requires evidence of an approved scan of the current file. Keep quarantined uploads closed pending an approved scan. |
| 掃描未通過或未核實 | The scan failed or the current file lacks trustworthy scan evidence. Inspect the scan record without opening the file. |
| 未有有效負責人 | The user or staff profile is missing, inactive or inconsistent. Ask the team lead to verify responsibility. |
| 欠主要聯絡人或有效電郵 | A primary contact or valid email is missing. No address is displayed. |
| 已取消提醒 | Inspect the original filing or current renewal period. Cancellation history is a review prompt. Never infer that another message should be sent. |
| 提醒暫停中 | A separate policy filter. Pausing alone creates no exception. |

A clear exception list does not establish readiness to file. The filing approval check also considers parties, current evidence, findings, payment and review. Check the separate package status even when the company has other warnings. A newly received file can appear before verification creates its permanent evidence link. One pending file counts only once, even if two directors owe the same item.

Admins see the firm, managers their team and staff their owned or reviewed filings plus assigned company work in their team. Historical imports, fixtures, inactive companies and closed or locked filings are outside this view.

## Two-person exercise

Open the [local scorecard](../../logs/readiness-trial/scorecard.html) beside the exercise. Stop the timer for each task and choose the result. The observer can enter a time manually. Print the results or save a PDF before closing the page.

Use one person to operate and another to observe, then switch. Keep the answer column away from the operator. Start from the overview for each task. Ask the operator to name the company, owner, outstanding item and safe next action. Record elapsed seconds and any mistaken delivery claim.

| Task | Expected observation |
| --- | --- |
| Find the oldest overdue filing without recent activity. | 海嶺貿易, 陳欣, signed NAR1 missing, last activity 3 December. Review the filing. |
| Identify the later issue for the same company. | The registered office renewal is due 20 December. A reminder was cancelled. Check delivery history without replay. |
| Find a quarantined document awaiting review. | 青灣設計, 葉明. Wait for a scan and keep the document isolated. |
| Find the first rejected document. | 石澗科技, 許詠晴. The directors register was returned. Check the reason and cancelled reminder history. |
| Find today's renewal with no active owner. | 長堤物流, company secretary renewal. Ask a supervisor to verify ownership. |

Also try **模擬讀取失敗**, confirm that the list disappears, then choose **更新資料**. Use **下一頁** and search for `0000052` to verify the second page and leading zeros.

The proposed target is eight correct answers within 30 seconds out of ten attempts, with zero mistaken claims of delivery. Record only anonymous operator codes, task, elapsed time and result. Automated browser checks cannot establish staff performance.
