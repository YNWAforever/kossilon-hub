# Phase B release procedure for the paused portfolio

**Rehearsed on 13 December 2026. Production change pending separate approval.** Keep this release in draft until CI and review are complete. Approval of 0086 does not cover 0087. No contact imports, edits, activations, live email exercises or scanner changes are part of this release.

## Reviewed package

| Item | Value |
| --- | --- |
| Target | Kossilon Hub project `red-morning-00331124`, branch `production`, database `neondb` |
| Previous application release | `afa4e9c0072dcedb2973aece51fa94c035eaf45f` |
| Phase B implementation | `9650aa9`, including the preceding Daily Command Centre changes |
| [Canonical 0087 migration](../../db/migrations/0087_company_reminder_activation.sql) SHA-256 | `22bb43fc4e30dee6adbe7f773f37730b78dd97d71a4fcbfa7c5357cf09c9e8bb` |
| [Guarded historical transaction](../releases/2026-12-13-forward-0087-historical.sql) SHA-256 | `c6176ae4c0c93b7d89274dab7a15ecc346f117e3b146fa7b20c122dd601e3d1f` |
| Before and after ledger entries | 70 including 0086, then 71 including 0087 |

Production retains the historical release receipt and identifiers absent from the fresh migration directory. Never replay the directory, run the generic migration runner, edit old migrations or add a checksum column to this ledger. The [offline generator](../../scripts/prepare-forward-migration-0087.ts) embeds the canonical 0087 SQL unchanged. It checks the historical receipt, both renewal triggers, the historical renewal index, the exact ledger and a quiet pilot before applying DDL.

## Rehearsal evidence

Times below use UTC. The Neon project and database matched the target above. Only the temporary child received a write transaction. No application, email provider, scheduler or contact editor was connected to that child.

| Time on 13 December | Verified result |
| --- | --- |
| 05:19:56 | Created isolated parent-data branch `br-gentle-flower-aopmkwte` from production with expiry at 07:19:56. |
| 05:20:25 | PostgreSQL 18.7, 70 ledger entries, one 0086, no 0087 objects or entry. Three companies and three filings, zero contacts, four settled outbox rows and zero dispatches in progress. Omitting the target binding failed before table locks. |
| 05:21:08 | Neon recorded 0087 on the child in one transaction with one branch binding and all 16 package statements. |
| 05:21:33 | Independent read confirmed 71 ledger entries, one 0087, two new columns, three routines and two enabled triggers. All three companies paused at revision zero. Zero contacts, eligible companies, cancellations, pending messages and sends. All four outbox rows matched the pre-change fingerprint. Both 0086 triggers and the original receipt remained in place. Repeating only the preflight rejected the changed ledger. |
| 05:22:23 | After requesting child deletion, a read-only check of production found 70 entries, no 0087 objects or entry, three companies, zero contacts, four settled outbox rows and zero dispatches in progress. The child subsequently disappeared from the active branch list. |

The application and scheduler schema checks passed on both child snapshots and on the unchanged parent. Seven read-only catalog queries were evaluated with the candidate application's schema checks. No authenticated production workflow or delivery was exercised. Separate local tests use fictional records for active states, races and cancellation. See the [offline operator guide](../demo/safe-portfolio-onboarding.md).

## Gates for a later approved release

1. Verify the exact reviewed commit and CI jobs, then obtain explicit approval for the application rollout and database-owner approval naming the **project, exact branch ID, database and both hashes** above. Resolve the branch using Neon immediately before the change. Confirm its ID against the approved target independently of the SQL session. Confirm the current recovery window and record a fresh recovery point.
2. Stop scheduled work, wait for old workers to drain and freeze contact and portfolio changes. Deploy the compatible application first. Confirm the intended commit through Vercel and `/api/version`. With 0087 absent, automatic reminders fail closed. Confirm the application and scheduler gates accept the existing 70-entry ledger. Do not start old workers again.
3. Verify the release receipt `kossilon-historical-release-20261002`, exactly three companies, zero contacts, four settled outbox rows, no dispatch markers and no retryable messages. If anything changes, stop and review the new baseline. Never delete or modify records to pass a guard.
4. From the reviewed checkout run `node --experimental-strip-types scripts/prepare-forward-migration-0087.ts --check` and compare both digests. The transaction requests a migration advisory lock, then share row exclusive locks on the ledger, release receipts, companies, company contacts and outbox. Adding the company columns briefly needs an access exclusive lock. The lock timeout is five seconds and the statement timeout is 30 seconds.
5. Use one direct transaction on the approved branch. For a Neon transaction API, prepend `SET LOCAL kossilon.expected_branch = '<independently approved branch ID>';` to the array emitted by `node --experimental-strip-types scripts/prepare-forward-migration-0087.ts --statements`. Submit all 17 statements in order as a single transaction. The API supplies the outer transaction. Never split SQL on semicolons or run the canonical file separately. For a direct SQL client, set the same branch binding in the session before running the full guarded artifact with error-stop enabled and close the session afterwards. Use only one method.
6. Independently read back the ledger, columns, trigger identities and state. Require 71 ledger entries and exactly one 0087. Confirm the original release receipt, both 0086 triggers and the renewal index. Run the aggregate checks below. Check the app and scheduler schema gates again. Keep all companies paused. Resume only the compatible workers after the checks pass and verify the next scheduled run queues and sends zero reminders.

```sql
SELECT count(*) AS companies,
       count(*) FILTER (WHERE reminder_activation_id IS NULL AND reminder_revision=0) AS paused,
       (SELECT count(*) FROM company_contacts) AS contacts,
       (SELECT count(*) FROM notification_outbox) AS outbox,
       (SELECT count(*) FROM notification_outbox
          WHERE dispatch_started_attempt IS NOT NULL OR status IN ('pending','processing')
             OR (status='failed' AND attempt_count<max_attempts)) AS unsettled
FROM companies;
-- Expected values in column order are 3, 3, 0, 4, 0.
```

If a check fails, keep scheduled work stopped. A failed transaction must roll back as a unit. If the connection drops, read the ledger and physical schema before taking any further action. After commit, retain the columns, triggers, queue history and ledger entry. Fix forward using an application that recognises 0087 and enforces the pause. The previous production build lacks both protections. Never restore cancelled reminders automatically. A provider call already started cannot be recalled.
