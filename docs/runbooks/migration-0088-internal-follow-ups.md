# Migration 0088 · Internal portfolio follow-ups

**Rehearsed only on 14 December 2026. Production execution is not approved.** This package adds internal follow-up history to Phase D. It does not enable reminders, change client contacts, send mail or change filing ownership. The [feature notes](manager-dashboard-handovers.md) cover the user interface and access model.

## Reviewed inputs

| Input | Value |
| --- | --- |
| Target environment | Kossilon Hub · Neon project `red-morning-00331124` · branch `production` · database `neondb` · PostgreSQL 18 |
| [Canonical migration](../../db/migrations/0088_portfolio_follow_ups.sql) SHA-256 | `f2e23d19a5b2b93ba47a91f8d0d29579d612131e1ec5238cd16c6f6ee1dd09aa` |
| [Guarded transaction](../releases/2026-12-14-forward-0088-historical.sql) SHA-256 | `845af61e0382ff48fc9fdff259a7dd5a51b2d1fddf6ff5547ed94d609d3a710b` |
| Ledger before | 71 exact IDs through 0087 and release receipt `kossilon-historical-release-20261002` |
| Ledger after | The same 71 IDs plus one `0088_portfolio_follow_ups.sql` entry |
| Execution inputs | Independently approved branch ID and database login role used by the application. No credentials belong in this repository. |

The historical database records its earlier reconciled migrations through a receipt. Keep its two-column ledger intact. Do not run the generic migrator, replay the directory, add alias IDs or execute 0088 separately on that database.

## Automated checks

The [generator](../../scripts/prepare-forward-migration-0088.ts) only reads local inputs unless asked to regenerate the local SQL file. Run the following offline checks from the reviewed checkout.

```sh
node --experimental-strip-types scripts/prepare-forward-migration-0088.ts --check
npm run test -- scripts/prepare-forward-migration-0088.test.ts
```

Check both hashes above. Git pins both SQL files to LF. Run the generator with `--write` only when deliberately preparing another reviewed version. A checksum change requires fresh tests and approval.

The PostgreSQL 18 CI job runs the [rollback test](../../scripts/rehearse-migration-0088-forward.ts) inside its disposable loopback database. It first proves the Neon identity check rejects that database. Under independent local-only fixture guards it then exercises the remaining statements, both ledger states, missing role, unexpected ledger, quiet-outbox drift, conflicting relation, failed postcondition, retry refusal and rollback. The outer transaction always rolls back. This job has no production connection.

On an isolated Neon child of the production lineage, the full package rejected absent and mismatched branch bindings and a missing role. A deliberately invalidated comparison immediately before the postcondition caused PostgreSQL to roll back both the table and ledger change. An independent read confirmed the previous state. The intact package then succeeded with 72 entries and an empty table. Repeating only its preflight was refused. The schema difference consisted solely of the event table and its constraints. The rehearsal used the child owner as the test role. Confirm the actual runtime role separately before any production change.

## Later release procedure

1. Obtain release approval for the exact application commit and separate database-owner approval naming the project, production branch ID, database, application role and both digests. Independently obtain the expected branch ID from the approved release record. Verify the current branch and recovery window with Neon. Record a recovery point. Never derive the expected branch or app role from the session executing the migration.
2. Deploy the compatible application first under the [release procedure](releases.md). Verify its live revision and the existing 71-entry schema with the application's operational checks. Follow-up controls must remain unavailable at this point. Drain incompatible workers and prevent concurrent maintenance, contact, reminder, portfolio and deployment changes during the short migration window.
3. Confirm all three companies are paused at revision zero, no contacts exist, all four pre-existing outbox rows are settled with no email sends or dispatch markers, and the existing 0086 and 0087 safeguards are intact. Stop on any difference. Do not alter data to satisfy the package.
4. Recheck the artifact and both digests. Use a fresh direct connection and one transaction. The package requires the migration advisory lock, a five-second lock timeout and a 30-second statement timeout. It takes share row exclusive locks on teams, users and companies and share locks on the remaining protected tables. The ledger insert also acquires its normal write lock. Readers can continue, while writers to those tables can wait. Existing rows are compared inside the transaction without exporting their contents.
5. For a Neon transaction API, obtain the 13 ordered statements as JSON with `node --experimental-strip-types scripts/prepare-forward-migration-0088.ts --statements`. Prepend **both** bindings below using the approved values, and submit all 15 statements together to the explicitly selected project, branch and database. The API supplies the outer transaction. Preserve each dollar-quoted block and never split SQL on semicolons.

```sql
SET LOCAL kossilon.expected_branch = '<approved branch ID>';
SET LOCAL kossilon.expected_app_role = '<approved application database role>';
```

For a direct SQL client instead, supply the two bindings as session settings with `SET` on a new connection and run the **complete** guarded file once with error-stop enabled. The file supplies BEGIN and COMMIT. Close the connection afterwards. Use only one execution method.

6. Independently read back the 72 IDs and receipt, an empty event table with 16 columns, five foreign keys, ten checks, the primary key and the unique revision key with nulls treated as equal. Confirm no public privileges, no user triggers and the expected application role's SELECT and INSERT access. Re-run application and scheduler checks, confirm all three companies remain paused, zero contacts, zero pending or sent emails, and verify a healthy maintenance cycle. No customer communication or contact edit is needed for verification.

## Failure and recovery

An exception aborts the transaction. On a disconnect, inspect the ledger and objects before any retry. A prior successful application deliberately fails preflight. An unexpected partial state requires investigation. Preserve internal history and the ledger after commit. Use a compatible application for a rollback or fix forward. Phase C alone does not recognise the added migration ID. Never drop the table or undo reminder protections as a recovery step.
