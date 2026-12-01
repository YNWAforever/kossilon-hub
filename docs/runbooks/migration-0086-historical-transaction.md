# 0086 renewal-period reminder history - historical-lineage forward transaction

Audience: the operator and reviewer who will apply
`0086_subscription_reminder_periods.sql` to the reconciled historical production
database. This is a **guarded change procedure**, not a routine deploy step.

- Migration: `db/migrations/0086_subscription_reminder_periods.sql`
- Generator: `scripts/prepare-forward-migration-0086.ts`
- Shipped transaction: `docs/releases/2026-12-02-forward-0086-historical.sql`
- Classification rehearsal: `scripts/rehearse-migration-0086.mjs`
- Post-69 gate rehearsal: `scripts/rehearse-migration-0086-forward.ts`
- Offline package tests: `scripts/prepare-forward-migration-0086.test.ts`

## Why this is not `bun scripts/db-migrate.ts`

`scripts/db-migrate.ts` calls `assertMigrationPreflight`, which requires every recorded
`schema_migrations.id` to name a file in `db/migrations/`. Production's reconciled ledger records 69
IDs: the 66 historical IDs preserved by the 2026-10-02 release plus `0083`, `0084`, `0085`. Thirty-two
of the historical IDs (`0035`-`0066`) are deliberately not replayable files. The preflight raises
"unrecognised recorded IDs" and applies nothing. That refusal is correct and must not be bypassed by
editing the expected list; the reviewed alternative for this lineage is a single guarded transaction
with exact pre-state checks (this package).

## Pinned inputs

| Input                                  | Pin                                                                                                                                                                                                                                       |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migration body SHA-256 (LF-normalized) | `ba2ce162be252b166ddc2fa92751f5cd9d4f04569f3f79e011e0ef32d0d6d072` - rehearsed by the Lead on PostgreSQL 17.11 (cases A-U)                                                                                                                |
| Expected recorded ledger               | exactly **69 IDs**: 66 historical IDs from `docs/audit-remediation/evidence/2026-10-02-historical-schema.json` + `0083_request_access_requests.sql`, `0084_request_access_onboarding_completion.sql`, `0085_proactive_scheduler_jobs.sql` |
| Expected ledger fingerprint            | `md5(string_agg(id, ',' ORDER BY id)) = 38d7634dd2aab527a8684de017e15416`                                                                                                                                                                 |
| Release receipt                        | `id = kossilon-historical-release-20261002`, `payload_sha256 = e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480`                                                                                                          |
| Shipped transaction SHA-256 (LF)       | `96f55a60542cdbbc7c2cc6734f903ad7661eddba7e36391212c3537ff224670c`                                                                                                                                                                        |

**Digests are checkout-independent.** Every input is read as UTF-8 with CRLF normalized to LF before
hashing, and generated files are written with LF only. A Windows checkout and a Linux checkout
produce the same SHA-256. Verify the package with:

```powershell
cd <repo>
node --experimental-strip-types scripts/prepare-forward-migration-0086.ts --check
```

`--check` exits non-zero if the committed transaction no longer matches the generator (for example
after a migration edit). Never hand-edit the shipped `.sql`; regenerate with `--write`, review the
diff, and rerun both rehearsals. The migration is pinned `eol=lf` in `.gitattributes`; the generated
artifact should be pinned the same way in the same PR so every checkout keeps the LF digest.

## 1. Verify identity before touching production (read-only)

Wrap these in `BEGIN READ ONLY; ... ROLLBACK;` (or set
`PGOPTIONS='-c default_transaction_read_only=on'`) so a typo cannot write.

```sql
select current_database() as database,
       current_user as role,
       coalesce(inet_server_addr()::text, 'local') as server_addr,
       inet_server_port() as server_port,
       current_setting('server_version') as server_version,
       pg_postmaster_start_time() as postmaster_started,
       current_setting('transaction_read_only') as transaction_read_only;

select count(*)::int as ledger_rows,
       md5(string_agg(id, ',' order by id)) as ledger_md5
from schema_migrations;

select (select count(*) from schema_migrations)::int as ledger_rows,
       (select id from schema_release_receipts order by executed_at desc limit 1) as receipt_id,
       (select payload_sha256 from schema_release_receipts order by executed_at desc limit 1) as receipt_sha;

select to_regclass('service_subscription_reminder_periods') as period_table,
       to_regprocedure('record_service_subscription_reminder_period()') as outbox_trigger_fn,
       to_regprocedure('mirror_service_subscription_reminder_event()') as mirror_trigger_fn;

-- Baseline for the post-commit diff. Save the output in the change ticket.
select (select count(*) from notification_outbox)::bigint as outbox_rows,
       (select count(*) from service_subscription_reminder_events)::bigint as reminder_event_rows,
       (select count(*) from service_subscriptions)::bigint as subscriptions;
```

Expected: `ledger_rows = 69`, `ledger_md5 = 38d7634dd2aab527a8684de017e15416`, the exact receipt
row, and all three 0086 objects `null`. If any value differs, **stop**: the live lineage is not the
one this transaction was generated for. Capture the actual ledger with
`select jsonb_agg(id order by id) from schema_migrations;` and regenerate/re-review; do not edit the
artifact in place.

Also record the Neon project/branch/endpoint from the console next to the SQL output, and take a PITR
timestamp or branch snapshot immediately before step 4.

## 2. Rehearse - classification (safe on any seeded database)

The classification rehearsal runs **all fixtures, every migration application and every assertion
inside one outer transaction that is always rolled back**, with the migration inside a nested
savepoint. It requires a migrated **and seeded** database (it borrows one user and one team; it
creates its own companies/subscriptions/outbox/reminder fixtures inside the transaction). If the
database already has 0086 applied (a fresh `db:migrate` checkout does), the script removes those own
objects inside the same rolled-back transaction before creating the A-U fixtures, so the cases meet
a genuine pre-0086 state; the rollback restores the pre-existing objects and period rows (the script
asserts that restoration). This also means the run is safe against a shared database, though the
migration's table locks may block writers briefly. The schema and rows are restored; only transient
catalog/statistics counters may move, which has no operational effect.

```powershell
$env:REHEARSAL_DATABASE_URL = "postgres://.../disposable-migrated-seeded"
node scripts/rehearse-migration-0086.mjs
```

Expected last line:
`RESULT: 0086 classifies every evidence case as intended; all changes were rolled back.`

Cases A-U cover: legacy event-only hold; skipped-contact release; contradicted skip; cancelled
release; retryable failure as in-flight; `dispatch_outcome_unknown` with and without marker; redacted
terminal hold; `dispatch_stranded` release; recorded provider error hold; cross-company, type-mismatch
and impossible-date key rejection; historical-period release; legacy-key payload recovery; malformed-key
no-guess; old-build trigger enqueue (deterministic and legacy); mirror event for rollback (including a
check that every classified period has a legacy mirror row); replay/no-op/rebuild checks; and a
final check that the schema and rows were restored to the pre-state.

## 3. Rehearse - post-69 gate (synthetic 69-ID ledger + exact receipt)

This proves the shipped transaction itself against the guarded transaction's expected pre-state. It
rewrites `schema_migrations` to the pinned 69 IDs, creates the exact receipt row, and executes the
guarded transaction body - **all inside one transaction that is always rolled back**. If 0086 objects
already exist (a fresh `db:migrate` checkout applies 0086), the rehearsal drops them inside that same
rolled-back transaction to simulate the pre-0086 state; the rollback restores them. The target
database therefore keeps its schema and rows; only transient catalog/statistics counters may move.

```powershell
$env:REHEARSAL_DATABASE_URL = "postgres://.../disposable-migrated"
node --experimental-strip-types scripts/rehearse-migration-0086-forward.ts
```

Expected last line:
`RESULT: the post-69 guarded forward transaction is safe, and the rehearsal changed nothing.`

It checks: synthetic ledger pinned to 69 IDs; transaction records `0086` (70 rows); 0086 objects and
both enabled triggers created inside the transaction; receipt unchanged; a re-run is refused by the
guard; and after rollback the ledger, receipt-table state, 0086 object state, outbox and
reminder-event counts are restored. It also creates a synthetic company and subscription inside the
rolled-back transaction plus one deterministic outbox reminder row for `2_week` that has no legacy
reminder event, so the wrapper's mirror and preservation checks actually run: the migration
classifies a period and the mirror trigger adds exactly one legacy row. This needs only a migrated
and seeded database (one user and one team); it does not depend on seed subscriptions.

## 4. Apply the shipped transaction to production

Preconditions, all recorded in the change ticket **before** step 4 runs:

1. **Compatibility build first.** Deploy the reviewed #250 compatibility release (commit `eab52e1`,
   or a reviewed descendant of it) before touching the database. That release carries 0086 as
   rollout-optional in the write gate and has no code that reads the new table, so the running app
   stays writable before and during the migration.
2. **Verify the deployed commit.** Check the live deployment identity (`/api/version` and the Vercel
   deployment list) reports exactly `eab52e1` or the reviewed descendant SHA, and record the
   deployment URL/ID next to the SQL output. Do not proceed if the live SHA is unknown or differs.
3. **Explicit owner authorization.** The database owner approves this migration in writing, naming
   this runbook, migration SHA `ba2ce162...d072`, and the target database/branch.

Then save the identity snapshot and PITR point, and from the repository root:

```powershell
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f docs/releases/2026-12-02-forward-0086-historical.sql
```

The file is self-contained (the migration body is inlined; no `\i` path dependency). It runs one
transaction and refuses, **before any DDL**, unless:

- the evidence tables are locked against unrelated live writes: the guard takes `SHARE ROW
EXCLUSIVE` on `notification_outbox`, `service_subscriptions`,
  `service_subscription_reminder_events` and `timeline_events` before snapshotting, held until
  commit, so concurrent inserts/updates cannot race the classification checks;

- no temporary objects exist in the session;
- no 0086 table/functions/triggers exist (so a re-run cannot replay it);
- the recorded ledger is exactly the pinned 69-ID set;
- the latest `schema_release_receipts` row is exactly `kossilon-historical-release-20261002` /
  `e685b3...`;
- the physical facts the triggers and backfill read are unchanged (`notification_outbox`,
  `service_subscriptions`, `service_subscription_reminder_events`, `timeline_events`);
- the legacy reminder-event unique key is exactly
  `service_subscription_reminder_eve_subscription_id_milestone_key UNIQUE (subscription_id, milestone)`
  (PostgreSQL truncates generated constraint names to `NAMEDATALEN - 1` bytes, abbreviating the table
  portion).

After the migration it verifies that:

- the `notification_outbox` row count is unchanged (outbox evidence is never rewritten);
- every pre-existing `service_subscription_reminder_events` row survives unchanged (`id`,
  `subscription_id`, `milestone`, `occurred_at` are compared against a pre-DDL snapshot);
- **new** legacy reminder rows are allowed - an outbox row can survive without a legacy event row,
  and the mirror trigger fills exactly that gap - but each new row must map to a period this
  transaction classified (`occurred_at` = the period's `created_at`), and there must be exactly one
  mirrored row per newly classified `(subscription_id, milestone)` pair;
- the created table's primary key columns, `ON DELETE CASCADE` FK to `service_subscriptions`,
  milestone/outcome checks, and both triggers are pinned by exact identity (right table, right
  function, `AFTER INSERT FOR EACH ROW`, `tgenabled = 'O'`);
- the release receipt is untouched.

It then records `0086_subscription_reminder_periods.sql` in `schema_migrations` (with the migration
SHA-256 only when that column exists) and checks the ledger is exactly 70 IDs. Any failure aborts the
whole transaction; psql exits non-zero and nothing is partially applied.

## 5. Verify after commit

```sql
select id, applied_at from schema_migrations order by applied_at desc limit 3; -- 0086 present
select count(*)::int as period_rows from service_subscription_reminder_periods;
select outcome, count(*)::int from service_subscription_reminder_periods group by outcome order by outcome;
select p.subscription_id, p.renewal_date, p.milestone
  from service_subscription_reminder_periods p
 where p.outcome = 'legacy_hold'
 order by p.renewal_date, p.subscription_id; -- hand to support for review
select tgname, tgenabled from pg_trigger
 where tgname in ('notification_outbox_service_subscription_period',
                  'service_subscription_reminder_period_mirror');
select (select count(*) from notification_outbox) as outbox_rows,
       (select count(*) from service_subscription_reminder_events) as reminder_event_rows;
select id, payload_sha256 from schema_release_receipts order by executed_at desc limit 1;

-- Integrity: the mirror trigger populated the old build's table for every period.
select count(*)::int as periods_without_legacy_event
  from service_subscription_reminder_periods p
 where not exists (
   select 1 from service_subscription_reminder_events e
    where e.subscription_id = p.subscription_id and e.milestone = p.milestone
 );
```

Verify 70 ledger rows including `0086`, two enabled triggers, the pinned release receipt and zero
`periods_without_legacy_event`. Send `legacy_hold` periods to support for review. Each represents a
possible earlier send.

The procedure checks the outbox count and preservation of existing legacy events while it holds the
write locks. It allows one mirrored legacy row for each newly classified subscription and milestone
that lacked one. The section 1 and post-commit count queries run outside those locks. Record their
observation times and account for normal application writes when comparing them.

Then deploy Release B (the consuming repository change). The #250 compatibility build was already
deployed and verified in section 4; confirm the operations schema state reads `current` after 0086 is
recorded before promoting Release B.

## 6. Rollback

Rollback is **app-only**. Do not drop the new table, the triggers or the functions, and do not delete
the `schema_migrations` row as part of a routine rollback. The migration is additive: the #250
compatibility build treats 0086 as rollout-optional, the old build ignores the extra table, and the
mirror trigger keeps its legacy event view populated. Keeping the period data, triggers and ledger
row is the supported, non-destructive path.

If the pilot must be withdrawn:

1. Roll the application back to #250 `eab52e1` (or a reviewed descendant) that predates the
   consuming Release B. Verify the deployed SHA (`/api/version` and the deployment list) and confirm
   the write gate reads `current` with 0086 still applied.
2. Leave `service_subscription_reminder_periods`, both triggers, the mirrored legacy event rows and
   the `schema_migrations` row in place. Rules continue to run on the old build, and the
   compatibility release keeps the write gate open because 0086 is rollout-optional.
3. A failed application transaction rolls back automatically; there is nothing to clean up.

Schema recovery is a **separate, reviewed PITR plan**, not an ad-hoc SQL block: it needs its own
identity checks, owner authorization, rehearsal and restore verification, exactly like this
procedure. Never run unplanned `DROP`/`DELETE` statements against the period table, its triggers or
`schema_migrations`; removing the ledger row without restoring the pre-migration snapshot would make
the write gate report drift and is not a supported rollback path.

## 7. Change-control checklist

- [ ] Section 1 identity output attached, ledger 69 / md5 `38d7634...`, receipt exact, PITR point
      recorded.
- [ ] #250 compatibility build deployed and verified live: `/api/version` reports `eab52e1` or the
      reviewed descendant SHA; deployment ID recorded (before section 4).
- [ ] Database owner has given explicit written authorization naming this runbook, migration SHA
      `ba2ce162...d072` and the target database/branch (before section 4).
- [ ] `node --experimental-strip-types scripts/prepare-forward-migration-0086.ts --check` passes.
- [ ] Offline package tests pass: `npx vitest run scripts/prepare-forward-migration-0086.test.ts`.
- [ ] Classification rehearsal (section 2) green: `RESULT: ... all changes were rolled back.`
- [ ] Post-69 gate rehearsal (section 3) green: `RESULT: ... the rehearsal changed nothing.`
- [ ] Shipped transaction SHA-256 matches `96f55a60...` (LF-normalized) and the migration SHA pin
      matches `ba2ce162...`.
- [ ] Four-eyes review of this procedure; on-call and support notified of the `legacy_hold` review.
- [ ] Section 5 output attached (taken before app writes resume); Release B only after 0086 is
      recorded and the write gate reads `current`.
