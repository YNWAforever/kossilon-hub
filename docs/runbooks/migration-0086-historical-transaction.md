# 0086 renewal-period reminder history - historical-lineage forward transaction

Audience: the operator and reviewer who will apply
`0086_subscription_reminder_periods.sql` to the reconciled historical production
database. This is a **guarded change procedure**, not a routine deploy step.

- Migration (canonical fresh file, frozen): `db/migrations/0086_subscription_reminder_periods.sql`
- Generator (canonical source pin + historical transformation): `scripts/prepare-forward-migration-0086.ts`
- Shipped transaction (historical-catalog variant): `docs/releases/2026-12-02-forward-0086-historical.sql`
- Classification rehearsal (canonical fresh layout): `scripts/rehearse-migration-0086.mjs`
- Post-69 gate rehearsal (historical layout): `scripts/rehearse-migration-0086-forward.ts`
- Shared historical-layout fixture: `scripts/fixtures/historical-reminder-layout.ts`
- Offline package tests: `scripts/prepare-forward-migration-0086.test.ts`

## Why this is not `bun scripts/db-migrate.ts`

`scripts/db-migrate.ts` calls `assertMigrationPreflight`, which requires every recorded
`schema_migrations.id` to name a file in `db/migrations/`. Production's reconciled ledger records 69
IDs: the 66 historical IDs preserved by the 2026-10-02 release plus `0083`, `0084`, `0085`. Thirty-two
of the historical IDs (`0035`-`0066`) are deliberately not replayable files. The preflight raises
"unrecognised recorded IDs" and applies nothing. That refusal is correct and must not be bypassed by
editing the expected list; the reviewed alternative for this lineage is a single guarded transaction
with exact pre-state checks (this package).

## Historical production catalog differs from the canonical fresh migration

The recorded 69 ledger IDs match, but read-only inspection of the live PG18.7 production schema found
a materially different legacy reminder-event table, so the canonical migration body is **not** applied
verbatim there:

- **Canonical fresh 0018 table:** `id`, `subscription_id`, `milestone`, `occurred_at`, `created_at`,
  with a two-column unique constraint on `(subscription_id, milestone)`. The canonical 0086 mirror
  function conflicts on that two-column key.
- **Observed historical table:** six columns - `id uuid default gen_random_uuid()`,
  `subscription_id uuid`, `milestone text`, `occurred_at timestamptz` (no default),
  `created_at timestamptz default now()`, and **nullable `renewal_date date`** (no default) - a
  single-column primary key on `id`, and a **partial unique btree index**
  `service_subscription_reminder_period_uidx` on
  `(subscription_id, renewal_date, milestone)` `WHERE renewal_date IS NOT NULL`. There is no
  two-column unique constraint and no custom trigger on that table.
- At inspection the live database had zero `service_subscriptions`, zero
  `service_subscription_reminder_events` and zero subscription reminder rows in
  `notification_outbox`. Re-check counts immediately before apply; rows may arrive before the change.

The canonical file stays frozen and is not edited: a fresh database must keep the canonical DDL and
SHA. The shipped artifact is generated from that exact pinned source by two narrow transformations,
each asserting its source block still occurs exactly once (the generator fails closed on any drift):

1. `mirror-by-reminder-period-triple`: the mirror trigger writes a dated legacy row
   `(subscription_id, renewal_date, milestone, occurred_at)` and conflicts on the partial triple
   index (`WHERE renewal_date IS NOT NULL`). Pre-existing undated rows are left untouched.
2. `dated-event-only-backfill`: a dated historical row holds exactly the period it names; an undated
   row keeps the canonical current-period hold. Prior-year keyed outbox rows or periods for the same
   milestone do **not** prove current-year delivery or release and do not suppress the current hold.
   Period-specific proof reuses the migration's already classified `reminder_outbox_evidence` tuples:
   when every matching reliably keyed row for the exact period is `released` (cancelled, or
   `dispatch_stranded` with no dispatch marker and no attempts left), the hold is skipped and retry
   eligibility survives. Dated rows are never released by skipped-contact timeline metadata (which
   names no period) and are not suppressed by an unrelated outbox row.

The two digests identify package inputs: the frozen canonical source and the transformed body that is
actually executed. They are **not** stored checksums. The verified historical
`schema_migrations` table has no checksum column - it is exactly `(id, applied_at)` - and the
transaction records the migration ID only.

## Pinned inputs

| Input                                             | Pin                                                                                                                                                                                                                                       |
| ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Canonical migration SHA-256 (LF-normalized)       | `ba2ce162be252b166ddc2fa92751f5cd9d4f04569f3f79e011e0ef32d0d6d072` - frozen fresh-path file, rehearsed by the Lead on PostgreSQL 17.11 (cases A-U)                                                                                        |
| Historical variant body SHA-256 (LF-normalized)   | `aa30e6184e6437dc1decd3c281c7f26dc4edb32cd7ae7e03e03274861fc98463` - transformed body actually executed                                                                                                                                   |
| Shipped transaction SHA-256 (LF-normalized)       | `9cc2c6996d6291ce3061eaddd07212dcc90af5241ac51c848c83efbb98870976`                                                                                                                                                                        |
| Physical ledger shape                             | exactly `(id text, applied_at timestamptz)` - no `sha256`/hash column; the transaction inserts the migration ID only, so it refuses hash-bearing or otherwise unreviewed ledger variants                                                  |
| Narrow transformations                            | `mirror-by-reminder-period-triple`, `dated-event-only-backfill`                                                                                                                                                                           |
| Expected recorded ledger                          | exactly **69 IDs**: 66 historical IDs from `docs/audit-remediation/evidence/2026-10-02-historical-schema.json` + `0083_request_access_requests.sql`, `0084_request_access_onboarding_completion.sql`, `0085_proactive_scheduler_jobs.sql` |
| Expected ledger fingerprint                       | `md5(string_agg(id, ',' ORDER BY id)) = 38d7634dd2aab527a8684de017e15416`                                                                                                                                                                 |
| Release receipt                                   | `id = kossilon-historical-release-20261002`, `payload_sha256 = e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480`                                                                                                          |
| Compatibility runtime floor (section 4)           | reviewed #252 compatibility-runtime commit `69f0bcbe70d8f5297743a9c87fe85553b7f35c1d`, or a reviewed descendant                                                                                                                           |
| Latest runtime commit that must NOT serve this DB | #250 `eab52e1` and earlier - their writes assume the canonical two-column conflict target and are incompatible with this catalog                                                                                                          |

**Digests are checkout-independent.** Every input is read as UTF-8 with CRLF normalized to LF before
hashing, and generated files are written with LF only. A Windows checkout and a Linux checkout
produce the same SHA-256. Verify the package with:

```powershell
cd <repo>
node --experimental-strip-types scripts/prepare-forward-migration-0086.ts --check
```

`--check` exits non-zero if the committed transaction no longer matches the generator (for example
after a migration edit). Never hand-edit the shipped `.sql`; regenerate with `--write`, review the
diff, and rerun both rehearsals. The migration and the generated artifact are pinned `eol=lf` in
`.gitattributes` so every checkout keeps the LF digest.

## 1. Verify identity and physical catalog before touching production (read-only)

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

-- Verified physical ledger shape: exactly (id, applied_at), no checksum column.
select a.attname,
       format_type(a.atttypid, a.atttypmod) as data_type,
       a.attnotnull,
       pg_get_expr(d.adbin, d.adrelid) as column_default
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
 where a.attrelid = 'schema_migrations'::regclass
   and a.attnum > 0
   and not a.attisdropped
 order by a.attnum;

select (select count(*) from schema_migrations)::int as ledger_rows,
       (select id from schema_release_receipts order by executed_at desc limit 1) as receipt_id,
       (select payload_sha256 from schema_release_receipts order by executed_at desc limit 1) as receipt_sha;

select to_regclass('service_subscription_reminder_periods') as period_table,
       to_regprocedure('record_service_subscription_reminder_period()') as outbox_trigger_fn,
       to_regprocedure('mirror_service_subscription_reminder_event()') as mirror_trigger_fn;

-- Historical legacy event catalog: six columns, types, nullability, defaults.
select a.attname,
       format_type(a.atttypid, a.atttypmod) as data_type,
       a.attnotnull,
       pg_get_expr(d.adbin, d.adrelid) as column_default
  from pg_attribute a
  left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
 where a.attrelid = 'public.service_subscription_reminder_events'::regclass
   and a.attnum > 0
   and not a.attisdropped
 order by a.attnum;

-- Read-only PHYSICAL index preflight for the actual production key.
select c.relname as index_name,
       i.indisunique,
       i.indisvalid,
       i.indisprimary,
       am.amname as index_method,
       (
         select array_agg(a.attname::text order by k.ord)
           from unnest(i.indkey) with ordinality as k(attnum, ord)
           join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
          where k.ord <= i.indnkeyatts
       ) as key_columns,
       pg_get_expr(i.indpred, i.indrelid) as predicate,
       pg_get_indexdef(i.indexrelid) as definition
  from pg_index i
  join pg_class c on c.oid = i.indexrelid
  join pg_am am on am.oid = c.relam
 where i.indrelid = 'public.service_subscription_reminder_events'::regclass
 order by c.relname;

-- No canonical two-column unique key and no custom triggers on the legacy table.
select count(*)::int as two_column_unique_indexes
  from pg_index i
 where i.indrelid = 'public.service_subscription_reminder_events'::regclass
   and i.indisunique
   and (
     select array_agg(a.attname::text order by k.ord)
       from unnest(i.indkey) with ordinality as k(attnum, ord)
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
      where k.ord <= i.indnkeyatts
   ) = array['subscription_id', 'milestone'];

select count(*)::int as user_triggers
  from pg_trigger
 where tgrelid = 'public.service_subscription_reminder_events'::regclass
   and not tgisinternal;

-- Baseline for the post-commit review. Save this output and its observation time.
select (select count(*) from notification_outbox)::bigint as outbox_rows,
       (select count(*) from service_subscription_reminder_events)::bigint as reminder_event_rows,
       (select count(*) from service_subscriptions)::bigint as subscriptions;
```

Expected: `ledger_rows = 69`, `ledger_md5 = 38d7634dd2aab527a8684de017e15416`, a physical
`schema_migrations` exactly `(id, applied_at)` with no checksum/hash column, the exact receipt row,
all three 0086 objects `null`, and the legacy table exactly the six historical columns above
(`renewal_date` nullable with no default; `occurred_at` with no default; `created_at` default
`now()`; `id` default `gen_random_uuid()`). The physical index preflight must show exactly one
`service_subscription_reminder_period_uidx` row with `indisunique = true`, `indisvalid = true`,
`indisprimary = false`, method `btree`, key columns
`{subscription_id,renewal_date,milestone}`, predicate `(renewal_date IS NOT NULL)`. The two-column
unique count and user trigger count must both be `0`. At inspection, production had zero subscriptions,
zero reminder events and zero subscription-reminder outbox rows. The query above counts the entire outbox.
Record all three baseline counts before applying the transaction.

If any structural value differs, **stop**: the live lineage is not the one this transaction was
generated for. Capture the actual catalog with the queries above plus
`select jsonb_agg(id order by id) from schema_migrations;` and regenerate/re-review; do not edit the
artifact in place. Also record the Neon project/branch/endpoint from the console next to the SQL
output, and take a PITR timestamp or branch snapshot immediately before step 4.

## 2. Rehearse - classification (canonical fresh layout, safe on any seeded database)

The classification rehearsal runs **all fixtures, every migration application and every assertion
inside one outer transaction that is always rolled back**, with the migration inside a nested
savepoint. It requires a migrated **and seeded** database (it borrows one user and one team; it
creates its own companies/subscriptions/outbox/reminder fixtures inside the transaction). If the
database already has 0086 applied (a fresh `db:migrate` checkout does), the script removes those own
objects inside the same rolled-back transaction before creating the A-U fixtures, so the cases meet
a genuine pre-0086 canonical state; the rollback restores the pre-existing objects and period rows
(the script asserts that restoration). This runs on the canonical fresh 0018 layout, not the
historical catalog; the historical catalog is covered by section 3. The schema and rows are
restored; only transient catalog/statistics counters may move.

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

## 3. Rehearse - post-69 gate on the historical layout (synthetic ledger + exact receipt)

This proves the shipped transaction itself against the observed historical pre-state, not the
canonical fresh layout. It imports `scripts/fixtures/historical-reminder-layout.ts`, which
transactionally installs the six-column legacy table with nullable `renewal_date` and the partial
triple index (the fixture is a no-op if that layout is already installed), and rewrites
`schema_migrations` to the pinned 69 IDs plus the exact receipt row. Everything - fixture, ledger,
receipt and migration - runs inside one transaction that is always rolled back; no persistent object
is dropped or changed. If 0086 objects already exist (a fresh `db:migrate` checkout applies 0086),
the fixture removes them inside the same rolled-back transaction.

Two forward passes run inside that transaction:

1. **Exact live pre-state:** historical layout and empty subscription/outbox/legacy-event tables,
   ledger + receipt. Proves the guard and post-checks pass on the real zero-row production shape.
2. **Synthetic history:** dated prior renewals (two periods of the same milestone), undated rows, a
   prior-year keyed outbox row for the same milestone that must not suppress the current-period hold,
   reliably keyed cancelled and `dispatch_stranded` rows that must preserve retry eligibility, and a
   pre-existing dated row that the mirror must leave field-for-field intact (including `created_at`
   and `renewal_date`). It also exercises both trigger paths after apply: a trusted keyed outbox
   creates a dated period and dated mirror row, and a legacy-key payload write holds and mirrors the
   current period.

```powershell
$env:REHEARSAL_DATABASE_URL = "postgres://.../disposable-migrated-seeded"
node --experimental-strip-types scripts/rehearse-migration-0086-forward.ts
```

Expected last line:
`RESULT: the post-69 guarded historical forward transaction is verified on the historical schema fixture, and the rehearsal changed nothing.`

It checks: live six-column/default/nullability catalog and partial index key order + predicate; no
custom legacy triggers; zero live-like pre-state; synthetic ledger pinned to 69 IDs; transaction
records `0086` (70 rows); 0086 objects and both enabled triggers created inside the transaction;
receipt unchanged; re-run refused by the guard; dated history holds its own periods; undated rows
hold the current period and are not released by prior-year evidence; cancelled/`dispatch_stranded`
exact-period evidence leaves no hold (retry preserved); every pre-existing row survives unchanged;
new rows are exactly the triple-mirrored classified periods with `occurred_at = period.created_at`;
and after rollback the ledger, receipt-table state, 0086 object state, counts and legacy catalog are
restored. It needs a migrated and seeded database (one user and one team for the synthetic
company/subscription fixtures); it does not depend on seed subscriptions.

## 4. Apply the shipped transaction to production

Preconditions, recorded in the change ticket before step 4 runs:

1. **Deploy the reviewed #252 compatibility runtime first.** The live deployment must be the reviewed
   #252 compatibility-runtime commit `69f0bcbe70d8f5297743a9c87fe85553b7f35c1d` (or a reviewed
   descendant). The #250 compatibility build and earlier assume the canonical two-column conflict
   target for legacy reminder writes and are **not** compatible with this catalog.
2. **Verify the deployed commit.** Read `GET /api/version` on the production deployment and the
   Vercel deployment list. In a checkout that contains the reviewed history, confirm the reported SHA
   is `69f0bcbe70d8f5297743a9c87fe85553b7f35c1d` or a reviewed descendant, for example
   `git merge-base --is-ancestor 69f0bcbe70d8f5297743a9c87fe85553b7f35c1d <reported-sha>`. Record the
   deployment URL/ID next to the SQL output. Do not proceed if the live SHA is unknown, older than
   #252, or differs.
3. **Owner authorization.** Request and record the database owner's explicit authorization for this
   database target/branch and this package (shipped artifact SHA and variant SHA in the table above).
   The target and package are sufficient; no additional approval ceremony is required.

Then save the identity snapshot and PITR point, and from the repository root:

```powershell
psql $env:DATABASE_URL -v ON_ERROR_STOP=1 -f docs/releases/2026-12-02-forward-0086-historical.sql
```

The file is self-contained (the transformed body is inlined; no `\i` path dependency). It runs one
transaction and refuses, **before any DDL**, unless:

- the evidence tables are locked against unrelated live writes: the guard takes `SHARE ROW
EXCLUSIVE` on `notification_outbox`, `service_subscriptions`,
  `service_subscription_reminder_events` and `timeline_events` before snapshotting, held until
  commit, so concurrent inserts/updates cannot race the classification checks;
- no temporary objects exist in the session;
- no 0086 table/functions/triggers exist (so a re-run cannot replay it);
- the recorded ledger is exactly the pinned 69-ID set, and the physical ledger table is exactly
  `(id, applied_at)` with no checksum/hash column (hash-bearing or otherwise unreviewed ledger
  variants are refused);
- the latest `schema_release_receipts` row is exactly `kossilon-historical-release-20261002` /
  `e685b3...`;
- the physical facts the triggers and backfill read are unchanged (`notification_outbox`,
  `service_subscriptions`, `service_subscription_reminder_events`, `timeline_events`);
- the historical legacy table has exactly the six pinned columns/types/nullability/defaults, a
  single-column `id` primary key, the `service_subscription_reminder_period_uidx` partial unique
  btree index with key order `(subscription_id, renewal_date, milestone)` and predicate
  `(renewal_date IS NOT NULL)`, **no** `(subscription_id, milestone)` unique key, and **no** custom
  triggers on that table.

After the migration it verifies that:

- the `notification_outbox` row count is unchanged (outbox evidence is never rewritten);
- every pre-existing `service_subscription_reminder_events` row survives unchanged, compared
  field-for-field (`id`, `subscription_id`, `milestone`, `occurred_at`, `created_at`,
  `renewal_date`) against a pre-DDL snapshot, including undated rows (`renewal_date IS NULL`) and
  their original `created_at`;
- **new** legacy reminder rows are allowed - an outbox row can survive without a legacy event row,
  and the mirror trigger fills exactly that gap - but each new row must map to a period this
  transaction classified: same `(subscription_id, renewal_date, milestone)` triple and
  `occurred_at` = the period's `created_at`; there must be exactly one mirrored row per newly
  classified triple;
- dated event-only history holds the period date the event names, undated event-only history holds
  the subscription's current period, prior-year keyed evidence does not suppress an undated current
  hold, and exact-period cancelled/`dispatch_stranded` evidence leaves no hold so retry eligibility
  survives;
- the created table's primary key columns, `ON DELETE CASCADE` FK to `service_subscriptions`,
  milestone/outcome checks, and both triggers are pinned by exact identity (right table, right
  function, `AFTER INSERT FOR EACH ROW`, `tgenabled = 'O'`);
- the release receipt is untouched.

It then records `0086_subscription_reminder_periods.sql` in `schema_migrations` by ID only - the
verified historical ledger has no checksum column - and checks the ledger is exactly 70 IDs. The
canonical-source and historical-variant digests in the pinned-inputs table identify the package
inputs; neither is stored in the ledger. Any failure aborts the whole transaction; psql exits
non-zero and nothing is partially applied.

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
       (select count(*) from service_subscription_reminder_events) as reminder_event_rows,
       (select count(*) from service_subscriptions) as subscriptions;
select id, payload_sha256 from schema_release_receipts order by executed_at desc limit 1;

-- Integrity: the mirror trigger populated the old build's table for every period triple.
select count(*)::int as periods_without_triple_legacy_event
  from service_subscription_reminder_periods p
 where not exists (
   select 1 from service_subscription_reminder_events e
    where e.subscription_id = p.subscription_id
      and e.renewal_date = p.renewal_date
      and e.milestone = p.milestone
 );

-- Physical key survives unchanged after apply.
select c.relname, i.indisunique, i.indisvalid, am.amname,
       pg_get_expr(i.indpred, i.indrelid) as predicate,
       pg_get_indexdef(i.indexrelid) as definition
  from pg_index i
  join pg_class c on c.oid = i.indexrelid
  join pg_am am on am.oid = c.relam
 where i.indrelid = 'public.service_subscription_reminder_events'::regclass
   and c.relname = 'service_subscription_reminder_period_uidx';
```

Verify 70 ledger rows including `0086`, two enabled triggers, the pinned release receipt, the
partial unique index unchanged, and zero `periods_without_triple_legacy_event`. Send `legacy_hold`
periods to support for review; each represents a possible earlier send. Undated legacy rows are not
expected to match a period triple and are intentionally preserved beside the dated mirrored rows.

The section 1 and post-commit count queries run outside the migration's locks. Their results are
point-in-time snapshots; application writes resume after commit, so record each observation time and
account for normal new subscriptions, outbox rows and mirrored legacy rows when comparing counts.
They are not a byte-for-byte production-parity claim.

Then deploy Release B (the consuming repository change). The #252 compatibility runtime was already
deployed and verified in section 4; confirm the operations schema state reads `current` after 0086 is
recorded before promoting Release B.

## 6. Rollback

Rollback is **app-only**. Do not drop the new table, the triggers or the functions, and do not delete
the `schema_migrations` row as part of a routine rollback. The migration is additive: the #252
compatibility runtime treats 0086 as rollout-optional, the old path ignores the extra table, and the
mirror trigger keeps its dated legacy event view populated. Keeping the period data, triggers and
ledger row is the supported, non-destructive path.

If the pilot must be withdrawn:

1. Roll the application back to the reviewed #252 compatibility-runtime commit
   `69f0bcbe70d8f5297743a9c87fe85553b7f35c1d` (or a reviewed descendant) that predates the consuming
   Release B. Do **not** roll back to #250 `eab52e1` or earlier: those runtimes assume the canonical
   two-column conflict target and are not compatible with the historical catalog. Verify the deployed
   SHA (`/api/version` and the deployment list) and confirm the write gate reads `current` with 0086
   still applied.
2. Leave `service_subscription_reminder_periods`, both triggers, the mirrored dated legacy event rows
   and the `schema_migrations` row in place. Rules continue to run on the compatibility runtime, and
   the write gate stays open because 0086 is rollout-optional.
3. A failed application transaction rolls back automatically; there is nothing to clean up.

Schema recovery is a **separate, reviewed PITR plan**, not an ad-hoc SQL block: it needs its own
identity checks, owner authorization, rehearsal and restore verification, exactly like this
procedure. Never run unplanned `DROP`/`DELETE` statements against the period table, its triggers or
`schema_migrations`; removing the ledger row without restoring the pre-migration snapshot would make
the write gate report drift and is not a supported rollback path.

## 7. Change-control checklist

- [ ] Section 1 identity and physical catalog output attached: ledger 69 / md5 `38d7634...`, receipt
      exact, six-column legacy catalog, partial unique index key order + predicate, no two-column
      unique key, no custom legacy triggers, PITR point recorded, baseline counts + observation time
      recorded.
- [ ] Reviewed #252 compatibility runtime deployed and verified live: `/api/version` reports
      `69f0bcbe70d8f5297743a9c87fe85553b7f35c1d` or a reviewed descendant, deployment ID recorded;
      live SHA proven to include `69f0bcb` (before section 4).
- [ ] Database owner explicitly authorized this database target/branch and this package (artifact +
      variant SHA) before section 4.
- [ ] `node --experimental-strip-types scripts/prepare-forward-migration-0086.ts --check` passes.
- [ ] Offline package tests pass: `npx vitest run scripts/prepare-forward-migration-0086.test.ts`.
- [ ] Classification rehearsal (section 2) green: `RESULT: ... all changes were rolled back.`
- [ ] Historical-layout post-69 gate rehearsal (section 3) green:
      `RESULT: ... verified on the historical schema fixture, and the rehearsal changed nothing.`
- [ ] Shipped transaction SHA-256 matches `9cc2c699...`, canonical migration SHA matches
      `ba2ce162...`, and historical variant SHA matches `aa30e618...`.
- [ ] Four-eyes review of this procedure; on-call and support notified of the `legacy_hold` review.
- [ ] Section 5 output attached (taken before app writes resume); Release B only after 0086 is
      recorded and the write gate reads `current`.
