# Manager dashboard and internal follow-up

Phase D · Operations · Traditional Chinese staff interface

## Where to find it

Managers and administrators can open **總覽 → 管理總覽** or **系統運作 → 客戶組合與例外**. A manager sees the assigned team. An administrator sees the firm. Staff keep their current company and filing scope.

- **客戶總覽** counts active client companies and shows the nearest item for each one. The other counters count matching items. A filing can have several issues.
- **申報及續期工作量** groups open annual returns and active renewals by their existing owner. Select the name for all their work or the overdue number for the overdue subset. Work without a valid owner appears under **未有有效負責人**.
- **本月完成申報** shows completed annual returns since the first day of the current Hong Kong month. It excludes the open work counts. Resolving an internal action does not count as a filing completion.

## Internal follow-up

**內部跟進** opens a private staff panel for an eligible company, open filing or current renewal period. Set an internal date and write the next action. Keep sensitive information, passwords and file links out of notes. The latest 40 events are shown with Hong Kong timestamps.

| Action | Result |
| --- | --- |
| 建立跟進 | Staff can start their own follow-up. Supervisors can assign one to another eligible colleague. |
| 交接工作 | The recipient must already have access to the source. Assignment to another person creates a pending acknowledgement. |
| 確認接手 | Only the recipient can acknowledge. The existing blocker remains visible. |
| 記錄阻礙 or 解除阻礙 | Record a reason and keep the date and assignee. |
| 新增備註 or 更改跟進日 | Record a note or move the internal deadline. Statutory and service deadlines stay unchanged. |
| 請主管覆核 | Another manager in scope or an administrator can return or complete the review. Returning an orphaned review allows an explicit reassignment. |
| 完成跟進 | Close the internal follow-up. Earlier events remain in history. A new follow-up on the same item starts a new sequence of work. |

The **我的跟進**, **待確認交接**, **跟進到期或逾期**, **跟進受阻** and **待主管覆核** filters identify open work by internal follow-up date. New renewal periods start separately. Closed filings, expired periods and work transferred to a different team leave the active list. This feature has no reminder, messaging, contact, approval, provider, evidence-release or external handoff actions.

When the sheet reports a changed record, reload and check the latest action before submitting. A failed refresh hides restricted information. Notes are stored only after a successful explicit save.

## Deployment boundary

This branch includes [migration 0088](../../db/migrations/0088_portfolio_follow_ups.sql). The application can read the portfolio before 0088. Follow-up controls require both the table and its ledger entry. The application also checks the write schema, current staff identity, team, subject and revision before appending events.

For an approved future deployment, release compatible code first. Rehearse the migration on an isolated copy of the target lineage and confirm application-role access. The historical production ledger needs a separately reviewed forward package. Never run the ordinary migration sequence against that ledger. Keep all reminders paused and compare activation, contact and outbox counts before and after the database rollout. A pre-0088 binary can report an unknown migration after 0088 is installed. Retain the event history and use a compatible build for rollback.

## Automated verification

Use disposable PostgreSQL with synthetic seed data only. Run the Operations tests with the repository database test configuration, then build the standalone bundle with `node e2e/today-trial/build.mjs --readiness` and run `node e2e/readiness-trial/check.mjs`. The browser checks operate offline with simulated data. No live client access or staff assessment is part of these checks.
