// Offline preparation only: no database client, credentials or provider calls.
//
// Emits the guarded forward-migration transaction for
// 0086_subscription_reminder_periods.sql on the reconciled historical production
// lineage: a ledger of 69 recorded IDs (the 66 historical IDs from the
// 2026-10-02 release plus 0083-0085, already recorded on production) and the
// 2026-10-02 release receipt.
//
// Byte digests are checkout-independent: every input is read as UTF-8 with CRLF
// normalized to LF before hashing, and the generated file is emitted with LF
// only. A Windows checkout and a Linux checkout therefore produce the same
// SHA-256, and the committed artifact can be compared for equality in CI.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const normalize = (body: string) => body.replaceAll("\r\n", "\n");
const read = (path: string) => normalize(readFileSync(resolve(root, path), "utf8"));
const hash = (body: string) => createHash("sha256").update(body, "utf8").digest("hex");
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;
const jsonLiteral = (value: unknown) => `${literal(JSON.stringify(value))}::jsonb`;

export const MIGRATION_ID = "0086_subscription_reminder_periods.sql";
export const MIGRATION_PATH = `db/migrations/${MIGRATION_ID}`;
export const ARTIFACT_PATH = "docs/releases/2026-12-02-forward-0086-historical.sql";

/** Forward IDs already recorded on the reconciled production ledger. */
export const RECEIPTED_FORWARD_MIGRATIONS = [
  "0083_request_access_requests.sql",
  "0084_request_access_onboarding_completion.sql",
  "0085_proactive_scheduler_jobs.sql",
] as const;

/** The 2026-10-02 historical release receipt that proves the 0067-0082 DDL. */
export const RELEASE_RECEIPT = {
  id: "kossilon-historical-release-20261002",
  payloadSha256: "e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480",
} as const;

function readHistoricalLedger(): string[] {
  const evidence = JSON.parse(
    read("docs/audit-remediation/evidence/2026-10-02-historical-schema.json"),
  ) as { historical_sources: Array<{ file: string }> };
  const files = evidence.historical_sources.map((source) => source.file);
  if (files.length !== 66 || new Set(files).size !== 66) {
    throw new Error("Historical ledger inventory changed; review the 2026-10-02 evidence");
  }
  return files;
}

/**
 * The exact recorded ledger production must have before the forward transaction:
 * 66 historical IDs + the 3 forward migrations already applied on top (69).
 */
export const HISTORICAL_LEDGER: readonly string[] = readHistoricalLedger();
export const EXPECTED_PRODUCTION_LEDGER: readonly string[] = Object.freeze(
  [...HISTORICAL_LEDGER, ...RECEIPTED_FORWARD_MIGRATIONS].sort(),
);
if (EXPECTED_PRODUCTION_LEDGER.length !== 69 || new Set(EXPECTED_PRODUCTION_LEDGER).size !== 69) {
  throw new Error("Expected production ledger must be exactly 69 unique IDs");
}

/** SHA-256 over LF-normalized bytes, so the digest is identical on every checkout. */
export function sha256Normalized(body: string): string {
  return hash(normalize(body));
}

const PREAMBLE = [
  "SET LOCAL lock_timeout = '5s';",
  "SET LOCAL statement_timeout = '2min';",
  "SET LOCAL search_path = public;",
  "SELECT pg_advisory_xact_lock(hashtext('kossilon:schema-migrations'));",
].join("\n");

function guardSql(): string {
  return `DO $forward_guard$
DECLARE
  expected_ledger jsonb := ${jsonLiteral(EXPECTED_PRODUCTION_LEDGER)};
  observed_ledger jsonb;
  receipt record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = pg_my_temp_schema()) THEN
    RAISE EXCEPTION 'forward 0086: temporary objects exist; use a fresh session';
  END IF;
  IF to_regclass('public.service_subscription_reminder_periods') IS NOT NULL
     OR to_regprocedure('public.record_service_subscription_reminder_period()') IS NOT NULL
     OR to_regprocedure('public.mirror_service_subscription_reminder_event()') IS NOT NULL
     OR EXISTS (SELECT 1 FROM pg_trigger
                WHERE tgname IN ('notification_outbox_service_subscription_period',
                                 'service_subscription_reminder_period_mirror')) THEN
    RAISE EXCEPTION 'forward 0086: 0086 objects already present; refuse to re-run';
  END IF;

  SELECT jsonb_agg(id ORDER BY id) INTO observed_ledger FROM schema_migrations;
  IF observed_ledger IS DISTINCT FROM expected_ledger THEN
    RAISE EXCEPTION 'forward 0086: ledger is not the pinned post-0085 set (69 IDs); observed %', observed_ledger;
  END IF;

  IF to_regclass('schema_release_receipts') IS NULL THEN
    RAISE EXCEPTION 'forward 0086: historical release receipt table missing';
  END IF;
  SELECT id, payload_sha256 INTO receipt
    FROM schema_release_receipts ORDER BY executed_at DESC LIMIT 1;
  IF receipt.id IS DISTINCT FROM ${literal(RELEASE_RECEIPT.id)}
     OR lower(receipt.payload_sha256) IS DISTINCT FROM ${literal(RELEASE_RECEIPT.payloadSha256)} THEN
    RAISE EXCEPTION 'forward 0086: release receipt mismatch (% / %)', receipt.id, receipt.payload_sha256;
  END IF;

  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'notification_outbox'
        AND column_name IN ('id','company_id','notification_type','idempotency_key','payload',
                            'status','attempt_count','max_attempts','dispatch_started_attempt',
                            'last_error_code','redacted_at')) <> 11 THEN
    RAISE EXCEPTION 'forward 0086: notification_outbox shape changed';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'service_subscriptions'
        AND column_name IN ('id','company_id','renewal_date','status','service_type')) <> 5 THEN
    RAISE EXCEPTION 'forward 0086: service_subscriptions shape changed';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'service_subscription_reminder_events'
        AND column_name IN ('subscription_id','milestone')) <> 2 THEN
    RAISE EXCEPTION 'forward 0086: service_subscription_reminder_events shape changed';
  END IF;
  IF (SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'timeline_events'
        AND column_name IN ('company_id','event_type','metadata')) <> 3 THEN
    RAISE EXCEPTION 'forward 0086: timeline_events shape changed';
  END IF;
  -- The legacy (subscription, milestone) unique key is the mirror trigger's
  -- conflict target; pin it by name and definition, not merely by "a unique
  -- constraint exists". PostgreSQL truncates generated constraint names to
  -- NAMEDATALEN-1 bytes, so the table portion is abbreviated here.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_events'::regclass
       AND c.contype = 'u'
       AND c.conname = 'service_subscription_reminder_eve_subscription_id_milestone_key'
       AND pg_get_constraintdef(c.oid) = 'UNIQUE (subscription_id, milestone)'
  ) THEN
    RAISE EXCEPTION 'forward 0086: legacy reminder-event unique key changed; expected service_subscription_reminder_eve_subscription_id_milestone_key UNIQUE (subscription_id, milestone)';
  END IF;

  -- Exclude unrelated live writes while the baseline snapshot and the
  -- classification checks run: these are exactly the tables the migration reads
  -- or derives evidence from, and every writer takes ROW EXCLUSIVE to modify
  -- them. Held until COMMIT/ROLLBACK.
  LOCK TABLE notification_outbox, service_subscriptions,
             service_subscription_reminder_events, timeline_events
    IN SHARE ROW EXCLUSIVE MODE;

  CREATE TEMPORARY TABLE forward_0086_baseline ON COMMIT DROP AS
  SELECT (SELECT count(*) FROM notification_outbox)::bigint AS outbox_rows;

  -- Snapshot of the pre-existing legacy history, so the post-check can prove
  -- those rows survived unchanged while still allowing the mirror trigger to
  -- add rows for newly classified periods (an outbox row may survive without a
  -- legacy event row).
  CREATE TEMPORARY TABLE forward_0086_baseline_events ON COMMIT DROP AS
  SELECT id, subscription_id, milestone, occurred_at
    FROM service_subscription_reminder_events;
END
$forward_guard$;`;
}

function postSql(): string {
  return `DO $forward_post$
DECLARE
  baseline record;
  receipt record;
  new_events integer;
  mirrored_pairs integer;
BEGIN
  SELECT * INTO baseline FROM forward_0086_baseline;

  -- The outbox is the evidence source. The migration must not insert, update or
  -- delete outbox rows.
  IF (SELECT count(*) FROM notification_outbox) <> baseline.outbox_rows THEN
    RAISE EXCEPTION 'forward 0086: outbox row count changed; migration must not rewrite it';
  END IF;

  -- 1. Every pre-existing legacy reminder row survives unchanged. The migration
  --    only ever inserts into this table (via the mirror trigger); it never
  --    updates or deletes, so this is an exact preservation check.
  IF EXISTS (
    SELECT 1
      FROM pg_temp.forward_0086_baseline_events b
      LEFT JOIN public.service_subscription_reminder_events e
        ON e.id = b.id
       AND e.subscription_id = b.subscription_id
       AND e.milestone = b.milestone
       AND e.occurred_at = b.occurred_at
     WHERE e.id IS NULL
  ) THEN
    RAISE EXCEPTION 'forward 0086: preexisting legacy reminder rows changed or removed';
  END IF;

  -- 2. New legacy rows are allowed (an outbox row can survive without a legacy
  --    event row, and the mirror trigger fills exactly that gap), but each one
  --    must reflect a period this transaction actually classified: same
  --    (subscription, milestone) and occurred_at = the period's created_at,
  --    which is the mirror trigger's insert shape.
  SELECT count(*) INTO new_events
    FROM public.service_subscription_reminder_events e
   WHERE NOT EXISTS (
     SELECT 1 FROM pg_temp.forward_0086_baseline_events b WHERE b.id = e.id
   );
  IF EXISTS (
    SELECT 1
      FROM public.service_subscription_reminder_events e
     WHERE NOT EXISTS (
             SELECT 1 FROM pg_temp.forward_0086_baseline_events b WHERE b.id = e.id
           )
       AND NOT EXISTS (
             SELECT 1
               FROM public.service_subscription_reminder_periods p
              WHERE p.subscription_id = e.subscription_id
                AND p.milestone = e.milestone
                AND p.created_at = e.occurred_at
           )
  ) THEN
    RAISE EXCEPTION 'forward 0086: new legacy reminder rows do not map to a classified period';
  END IF;

  -- 3. Exactly one mirrored row per newly classified (subscription, milestone)
  --    pair that had no pre-existing legacy row; the unique key suppresses any
  --    further rows for the same pair.
  SELECT count(DISTINCT (p.subscription_id, p.milestone)) INTO mirrored_pairs
    FROM public.service_subscription_reminder_periods p
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_temp.forward_0086_baseline_events b
      WHERE b.subscription_id = p.subscription_id AND b.milestone = p.milestone
   );
  IF new_events <> mirrored_pairs THEN
    RAISE EXCEPTION 'forward 0086: mirrored legacy rows (%) != newly classified period pairs (%)', new_events, mirrored_pairs;
  END IF;

  -- 4. Precise structural identity of the created table: primary key columns,
  --    cascade FK to service_subscriptions, and both value checks.
  IF to_regclass('public.service_subscription_reminder_periods') IS NULL THEN
    RAISE EXCEPTION 'forward 0086: period table missing after migration';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_periods'::regclass
       AND c.contype = 'p'
       AND c.conname = 'service_subscription_reminder_periods_pkey'
       AND c.conkey = ARRAY[
         (SELECT attnum FROM pg_attribute
           WHERE attrelid = 'public.service_subscription_reminder_periods'::regclass
             AND attname = 'subscription_id'),
         (SELECT attnum FROM pg_attribute
           WHERE attrelid = 'public.service_subscription_reminder_periods'::regclass
             AND attname = 'renewal_date'),
         (SELECT attnum FROM pg_attribute
           WHERE attrelid = 'public.service_subscription_reminder_periods'::regclass
             AND attname = 'milestone')
       ]::smallint[]
  ) THEN
    RAISE EXCEPTION 'forward 0086: period table primary key changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_periods'::regclass
       AND c.contype = 'f'
       AND c.conname = 'service_subscription_reminder_periods_subscription_id_fkey'
       AND c.confrelid = 'public.service_subscriptions'::regclass
       AND c.confdeltype = 'c'
  ) THEN
    RAISE EXCEPTION 'forward 0086: period table subscription foreign key changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_periods'::regclass
       AND c.contype = 'c'
       AND c.conname = 'service_subscription_reminder_periods_milestone_check'
       AND pg_get_constraintdef(c.oid) LIKE '%1_month%'
       AND pg_get_constraintdef(c.oid) LIKE '%2_week%'
       AND pg_get_constraintdef(c.oid) LIKE '%1_week%'
  ) THEN
    RAISE EXCEPTION 'forward 0086: period milestone check changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_periods'::regclass
       AND c.contype = 'c'
       AND c.conname = 'service_subscription_reminder_periods_outcome_check'
       AND pg_get_constraintdef(c.oid) LIKE '%queued%'
       AND pg_get_constraintdef(c.oid) LIKE '%legacy_hold%'
  ) THEN
    RAISE EXCEPTION 'forward 0086: period outcome check changed';
  END IF;

  -- 5. Precise trigger identity: right table, right function, AFTER INSERT FOR
  --    EACH ROW, enabled. A same-named trigger on another table cannot satisfy
  --    this.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgname = 'notification_outbox_service_subscription_period'
       AND c.oid = 'public.notification_outbox'::regclass
       AND p.oid = 'public.record_service_subscription_reminder_period()'::regprocedure
       AND t.tgtype = 5
       AND NOT t.tgisinternal
       AND t.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'forward 0086: outbox trigger identity or state changed';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_trigger t
      JOIN pg_class c ON c.oid = t.tgrelid
      JOIN pg_proc p ON p.oid = t.tgfoid
     WHERE t.tgname = 'service_subscription_reminder_period_mirror'
       AND c.oid = 'public.service_subscription_reminder_periods'::regclass
       AND p.oid = 'public.mirror_service_subscription_reminder_event()'::regprocedure
       AND t.tgtype = 5
       AND NOT t.tgisinternal
       AND t.tgenabled = 'O'
  ) THEN
    RAISE EXCEPTION 'forward 0086: mirror trigger identity or state changed';
  END IF;

  SELECT id, payload_sha256 INTO receipt
    FROM schema_release_receipts ORDER BY executed_at DESC LIMIT 1;
  IF receipt.id IS DISTINCT FROM ${literal(RELEASE_RECEIPT.id)} THEN
    RAISE EXCEPTION 'forward 0086: receipt changed during migration';
  END IF;
END
$forward_post$;`;
}

function ledgerSql(migrationSha256: string): string {
  return `DO $forward_ledger$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_attribute
             WHERE attrelid = 'schema_migrations'::regclass AND attname = 'sha256'
               AND NOT attisdropped) THEN
    INSERT INTO schema_migrations (id, sha256)
    VALUES (${literal(MIGRATION_ID)}, ${literal(migrationSha256)});
  ELSE
    INSERT INTO schema_migrations (id) VALUES (${literal(MIGRATION_ID)});
  END IF;
END
$forward_ledger$;`;
}

function finalSql(): string {
  return `DO $forward_final$
DECLARE
  expected jsonb;
  observed jsonb;
BEGIN
  SELECT jsonb_agg(id ORDER BY id) INTO expected
    FROM (SELECT jsonb_array_elements_text(${jsonLiteral(EXPECTED_PRODUCTION_LEDGER)}) AS id
          UNION ALL
          SELECT ${literal(MIGRATION_ID)}) prepared;
  SELECT jsonb_agg(id ORDER BY id) INTO observed FROM schema_migrations;
  IF observed IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'forward 0086: final ledger mismatch (observed %)', observed;
  END IF;
END
$forward_final$;`;
}

export type PreparedForwardMigration = {
  /** Full psql-executable artifact, with BEGIN/COMMIT. */
  sql: string;
  /** The same transaction without BEGIN/COMMIT, embeddable in an existing transaction. */
  transactionBody: string;
  manifest: {
    migrationId: string;
    migrationSha256: string;
    expectedLedgerCount: number;
    expectedLedger: readonly string[];
    receiptId: string;
    receiptPayloadSha256: string;
    normalization: string;
    artifactPath: string;
  };
};

export function prepareForwardMigration0086(): PreparedForwardMigration {
  const migrationBody = read(MIGRATION_PATH);
  const migrationSha256 = sha256Normalized(migrationBody);
  const transactionBody = [
    PREAMBLE,
    guardSql(),
    migrationBody.trimEnd(),
    postSql(),
    ledgerSql(migrationSha256),
    finalSql(),
  ].join("\n\n");
  const header = [
    "-- 0086 forward migration for the reconciled historical production lineage.",
    "-- Generated by scripts/prepare-forward-migration-0086.ts --write; do not hand-edit.",
    `-- Migration: ${MIGRATION_ID}`,
    `-- Migration sha256 (LF-normalized): ${migrationSha256}`,
    `-- Expected recorded ledger: ${EXPECTED_PRODUCTION_LEDGER.length} IDs`,
    "--   (66 historical IDs from the 2026-10-02 release + 0083-0085, already recorded)",
    `-- Release receipt: ${RELEASE_RECEIPT.id} / ${RELEASE_RECEIPT.payloadSha256}`,
    "-- Inputs are read as UTF-8 with CRLF normalized to LF; the artifact is emitted with LF",
    "-- only, so its own digest is identical on any checkout.",
    "--",
    "-- Execution refuses (no DDL) unless ledger, receipt and physical facts match. The",
    "-- migration body is inlined verbatim below; regenerate with --write after any edit.",
  ].join("\n");
  const sql = [header, "BEGIN;", transactionBody, "COMMIT;", ""].join("\n");
  return {
    sql,
    transactionBody,
    manifest: {
      migrationId: MIGRATION_ID,
      migrationSha256,
      expectedLedgerCount: EXPECTED_PRODUCTION_LEDGER.length,
      expectedLedger: EXPECTED_PRODUCTION_LEDGER,
      receiptId: RELEASE_RECEIPT.id,
      receiptPayloadSha256: RELEASE_RECEIPT.payloadSha256,
      normalization: "UTF-8 with LF normalization; digests are checkout-independent",
      artifactPath: ARTIFACT_PATH,
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const prepared = prepareForwardMigration0086();
  if (process.argv.includes("--write")) {
    writeFileSync(resolve(root, ARTIFACT_PATH), prepared.sql, "utf8");
    console.log(
      `Wrote ${ARTIFACT_PATH} (${prepared.manifest.expectedLedgerCount} pinned IDs, migration sha256 ${prepared.manifest.migrationSha256}).`,
    );
  } else if (process.argv.includes("--check")) {
    const committed = read(ARTIFACT_PATH);
    if (committed !== prepared.sql) {
      console.error("Committed artifact is stale; re-run with --write and review the diff.");
      process.exit(1);
    }
    console.log(`Artifact is current (migration sha256 ${prepared.manifest.migrationSha256}).`);
  } else {
    process.stdout.write(prepared.sql);
  }
}
