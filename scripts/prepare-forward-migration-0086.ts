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

/**
 * The canonical fresh-database migration is frozen: its file, DDL and digest must
 * stay exactly as the fresh path applies them. The historical production database
 * was reconciled by the 2026-10-02 release instead, and its live PG18.7 catalog
 * differs in the legacy reminder-event table (six columns including a nullable
 * renewal_date and a partial unique index instead of the canonical two-column
 * unique constraint). The forward package therefore executes a narrowly reviewed
 * transformation of this exact source; every replacement below asserts the pinned
 * source block appears exactly once, so an unexpected migration edit fails closed.
 */
export const SOURCE_MIGRATION_SHA256 =
  "ba2ce162be252b166ddc2fa92751f5cd9d4f04569f3f79e011e0ef32d0d6d072";

/** Canonical mirror function: conflicts on (subscription_id, milestone). */
const CANONICAL_MIRROR_FUNCTION = `create or replace function mirror_service_subscription_reminder_event()
returns trigger
language plpgsql
as $function$
begin
  insert into service_subscription_reminder_events (subscription_id, milestone, occurred_at)
  values (new.subscription_id, new.milestone, coalesce(new.created_at, now()))
  on conflict (subscription_id, milestone) do nothing;
  return new;
end;
$function$;`;

/**
 * Historical-production mirror: the live legacy table has no two-column unique
 * constraint, so its conflict target is the partial unique index on
 * (subscription_id, renewal_date, milestone) WHERE renewal_date IS NOT NULL. The
 * mirrored row carries the period date; existing undated rows are left untouched.
 */
const HISTORICAL_MIRROR_FUNCTION = `create or replace function mirror_service_subscription_reminder_event()
returns trigger
language plpgsql
as $function$
begin
  insert into service_subscription_reminder_events (
    subscription_id, renewal_date, milestone, occurred_at
  ) values (
    new.subscription_id, new.renewal_date, new.milestone,
    coalesce(new.created_at, now())
  )
  on conflict (subscription_id, renewal_date, milestone)
    where renewal_date is not null
    do nothing;
  return new;
end;
$function$;`;

/** Canonical event-only backfill: holds the subscription's current period. */
const CANONICAL_EVENT_ONLY_BACKFILL = `-- Backfill 4: legacy event-only history. The old build recorded the milestone
-- as fired BEFORE deciding whether it could send, so an event with no outbox
-- row left (aged, redacted, unmatched key) is probable-send evidence: hold the
-- current period. It is released only when a skipped-contact event proves the
-- milestone was never sent and nothing contradicts it, or when a period row /
-- outbox row already explains this milestone.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select s.id, s.renewal_date, e.milestone, 'legacy_hold'
from service_subscription_reminder_events e
join service_subscriptions s on s.id = e.subscription_id
where e.milestone in ('1_month', '2_week', '1_week')
  and not exists (
    select 1 from service_subscription_reminder_periods p
    where p.subscription_id = e.subscription_id and p.milestone = e.milestone
  )
  and not exists (
    select 1 from notification_outbox o
    where o.company_id = s.company_id
      and o.notification_type = 'service_subscription_reminder_' || e.milestone
      and (
        (
          o.idempotency_key ~ '^service-subscription-reminder:'
          and split_part(o.idempotency_key, ':', 2) = e.subscription_id::text
        )
        or o.payload->>'subscriptionId' = e.subscription_id::text
      )
  )
  and not (
    exists (
      select 1 from timeline_events t
      where t.company_id = s.company_id
        and t.event_type = 'service_subscription_reminder_skipped'
        and t.metadata->>'subscriptionId' = e.subscription_id::text
        and t.metadata->>'milestone' = e.milestone
    )
    and not exists (
      select 1 from timeline_events t
      where t.company_id = s.company_id
        and t.event_type in (
          'service_subscription_reminder_sent',
          'service_subscription_reminder_queued'
        )
        and t.metadata->>'subscriptionId' = e.subscription_id::text
        and t.metadata->>'milestone' = e.milestone
    )
  )
on conflict (subscription_id, renewal_date, milestone) do nothing;`;

/**
 * Historical-production event-only backfill. A dated historical row holds exactly
 * the period it names (the prior renewal). An undated row keeps the canonical
 * current-period hold: a prior-year keyed outbox row or a prior-year period for
 * the same milestone does NOT prove current-year delivery or release, so it must
 * not suppress the current hold. A dated row is not held when the only matching
 * reliably keyed outbox for that exact period proves the old build never sent it
 * (cancelled, or dispatch_stranded with no dispatch marker and no attempts left),
 * so retry eligibility survives; a dated row is also never released by a
 * skipped-contact timeline (that metadata names no period) and is not suppressed
 * by an unrelated outbox row (a matching queued period is already covered by
 * backfills 1-3 and is skipped by the triple check).
 */
/**
 * Historical-production event-only backfill. A dated historical row holds exactly
 * the period it names (the prior renewal). An undated row keeps the canonical
 * current-period hold: a prior-year keyed outbox row or a prior-year period for
 * the same milestone does NOT prove current-year delivery or release, so it must
 * not suppress the current hold. Period-specific proof reuses the already
 * classified reminder_outbox_evidence temp table (the same reviewed
 * cancelled/dispatch_stranded/ambiguous contract): when every matching evidence
 * row for the exact period is 'released', the hold is skipped and retry
 * eligibility survives. A dated row is never released by a skipped-contact
 * timeline (that metadata names no period) and is not suppressed by an unrelated
 * outbox row; a matching queued or ambiguous period is already covered by
 * backfills 1-3 and is skipped by the triple check.
 */
const HISTORICAL_EVENT_ONLY_BACKFILL = `-- Backfill 4 (historical production variant): the live legacy event table has a
-- nullable renewal_date. A dated row holds exactly the period it names; an
-- undated row keeps the canonical current-period hold. Prior-year keyed outbox
-- rows or periods for the same milestone do NOT suppress an undated row: they
-- cannot prove current-year delivery or release. Period-specific proof reuses
-- the already classified reminder_outbox_evidence tuples (same reviewed
-- cancelled/dispatch_stranded/ambiguous contract): if every matching outbox row
-- for the exact period is 'released' (cancelled, or dispatch_stranded with no
-- dispatch marker and no attempts left), the hold is skipped and retry
-- eligibility survives. A dated row is never released by a skipped-contact
-- timeline (the metadata names no period) and is not suppressed by an unrelated
-- outbox row; a genuinely matching queued or ambiguous period is already covered
-- by backfills 1-3 and skipped by the triple check.
insert into service_subscription_reminder_periods (
  subscription_id, renewal_date, milestone, outcome
)
select
  s.id,
  coalesce(e.renewal_date, s.renewal_date),
  e.milestone,
  'legacy_hold'
from service_subscription_reminder_events e
join service_subscriptions s on s.id = e.subscription_id
where e.milestone in ('1_month', '2_week', '1_week')
  and (
    (
      e.renewal_date is not null
      and not exists (
        select 1 from service_subscription_reminder_periods p
        where p.subscription_id = e.subscription_id
          and p.renewal_date = e.renewal_date
          and p.milestone = e.milestone
      )
      and not coalesce(
        (
          select bool_and(ev.classification = 'released')
            from reminder_outbox_evidence ev
           where ev.subscription_id = e.subscription_id
             and ev.milestone = e.milestone
             and ev.key_renewal_date = e.renewal_date
        ),
        false
      )
    )
    or (
      e.renewal_date is null
      and not exists (
        select 1 from service_subscription_reminder_periods p
        where p.subscription_id = e.subscription_id
          and p.renewal_date = s.renewal_date
          and p.milestone = e.milestone
      )
      and not (
        exists (
          select 1 from timeline_events t
          where t.company_id = s.company_id
            and t.event_type = 'service_subscription_reminder_skipped'
            and t.metadata->>'subscriptionId' = e.subscription_id::text
            and t.metadata->>'milestone' = e.milestone
        )
        and not exists (
          select 1 from timeline_events t
          where t.company_id = s.company_id
            and t.event_type in (
              'service_subscription_reminder_sent',
              'service_subscription_reminder_queued'
            )
            and t.metadata->>'subscriptionId' = e.subscription_id::text
            and t.metadata->>'milestone' = e.milestone
        )
      )
      and not coalesce(
        (
          select bool_and(ev.classification = 'released')
            from reminder_outbox_evidence ev
           where ev.subscription_id = e.subscription_id
             and ev.milestone = e.milestone
             and ev.key_renewal_date = s.renewal_date
        ),
        false
      )
    )
  )
on conflict (subscription_id, renewal_date, milestone) do nothing;`;

export type HistoricalTransformation = {
  id: string;
  find: string;
  replace: string;
};

/**
 * Narrow transformation of the frozen canonical migration source. Each block must
 * appear exactly once; the generator fails closed if the source drifts.
 */
export const HISTORICAL_TRANSFORMATIONS: readonly HistoricalTransformation[] = [
  {
    id: "mirror-by-reminder-period-triple",
    find: CANONICAL_MIRROR_FUNCTION,
    replace: HISTORICAL_MIRROR_FUNCTION,
  },
  {
    id: "dated-event-only-backfill",
    find: CANONICAL_EVENT_ONLY_BACKFILL,
    replace: HISTORICAL_EVENT_ONLY_BACKFILL,
  },
];

export function transformHistoricalMigrationBody(source: string): string {
  let body = normalize(source);
  for (const transformation of HISTORICAL_TRANSFORMATIONS) {
    const first = body.indexOf(transformation.find);
    if (first === -1) {
      throw new Error(
        `Historical transformation "${transformation.id}" no longer matches the pinned migration source`,
      );
    }
    if (body.indexOf(transformation.find, first + transformation.find.length) !== -1) {
      throw new Error(
        `Historical transformation "${transformation.id}" matches the migration source more than once`,
      );
    }
    body =
      body.slice(0, first) +
      transformation.replace +
      body.slice(first + transformation.find.length);
  }
  if (sha256Normalized(body) === SOURCE_MIGRATION_SHA256) {
    throw new Error("Historical transformation produced the canonical body unchanged");
  }
  return body;
}

const PREAMBLE = [
  "SET LOCAL lock_timeout = '5s';",
  "SET LOCAL statement_timeout = '2min';",
  "SET LOCAL search_path = public;",
  "SELECT pg_advisory_xact_lock(hashtext('kossilon:schema-migrations'));",
].join("\n");

/**
 * Exact live PG18.7 shape of `service_subscription_reminder_events` established by
 * read-only catalog inspection: [format_type, attnotnull, default expression].
 */
const LIVE_LEGACY_EVENT_COLUMNS = {
  id: ["uuid", true, "gen_random_uuid()"],
  subscription_id: ["uuid", true, null],
  milestone: ["text", true, null],
  occurred_at: ["timestamp with time zone", true, null],
  created_at: ["timestamp with time zone", true, "now()"],
  renewal_date: ["date", false, null],
} as const;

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

  -- The verified historical ledger has no checksum column: exactly (id,
  -- applied_at). Refuse hash-bearing or otherwise unreviewed ledger variants; the
  -- transaction records the migration ID only.
  IF (SELECT array_agg(attname::text ORDER BY attname)
        FROM pg_attribute
       WHERE attrelid = 'schema_migrations'::regclass
         AND attnum > 0
         AND NOT attisdropped)
     IS DISTINCT FROM ARRAY['applied_at', 'id']::text[] THEN
    RAISE EXCEPTION 'forward 0086: schema_migrations shape is not the verified (id, applied_at) historical target';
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
      WHERE table_schema = 'public' AND table_name = 'timeline_events'
        AND column_name IN ('company_id','event_type','metadata')) <> 3 THEN
    RAISE EXCEPTION 'forward 0086: timeline_events shape changed';
  END IF;

  -- The historical production legacy table is not the canonical fresh table: it
  -- has six columns (including a nullable renewal_date and occurred_at without a
  -- default), a single-column primary key, and a partial unique index instead of
  -- the canonical two-column unique constraint. Pin the exact catalog, including
  -- key order and predicate; any drift fails closed before DDL.
  IF (SELECT jsonb_object_agg(
                 a.attname,
                 jsonb_build_array(
                   format_type(a.atttypid, a.atttypmod),
                   a.attnotnull,
                   pg_get_expr(d.adbin, d.adrelid)
                 )
               )
        FROM pg_attribute a
        LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
       WHERE a.attrelid = 'public.service_subscription_reminder_events'::regclass
         AND a.attnum > 0
         AND NOT a.attisdropped)
      IS DISTINCT FROM ${jsonLiteral(LIVE_LEGACY_EVENT_COLUMNS)}::jsonb THEN
    RAISE EXCEPTION 'forward 0086: legacy reminder-event catalog changed; expected the six historical columns (id, subscription_id, milestone, occurred_at, created_at, renewal_date)';
  END IF;

  -- Single-column primary key on id (the canonical fresh PK is the same shape,
  -- so this also fails closed if the live table was rebuilt differently).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.service_subscription_reminder_events'::regclass
       AND c.contype = 'p'
       AND c.conkey = ARRAY[
         (SELECT attnum FROM pg_attribute
           WHERE attrelid = 'public.service_subscription_reminder_events'::regclass
             AND attname = 'id')
       ]::smallint[]
  ) THEN
    RAISE EXCEPTION 'forward 0086: legacy reminder-event primary key changed';
  END IF;

  -- The mirror trigger's conflict target: exact partial unique btree index, exact
  -- key order (subscription_id, renewal_date, milestone) and exact predicate.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_am am ON am.oid = ic.relam
     WHERE i.indrelid = 'public.service_subscription_reminder_events'::regclass
       AND ic.relname = 'service_subscription_reminder_period_uidx'
       AND i.indisunique
       AND i.indisvalid
       AND NOT i.indisprimary
       AND am.amname = 'btree'
       AND i.indnkeyatts = 3
       AND i.indpred IS NOT NULL
       AND upper(regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()]', '', 'g'))
           = 'RENEWAL_DATE IS NOT NULL'
       AND (
         SELECT array_agg(a.attname::text ORDER BY k.ord)
           FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
          WHERE k.ord <= i.indnkeyatts
       ) = ARRAY['subscription_id', 'renewal_date', 'milestone']
  ) THEN
    RAISE EXCEPTION 'forward 0086: historical legacy unique index changed; expected service_subscription_reminder_period_uidx on (subscription_id, renewal_date, milestone) WHERE renewal_date IS NOT NULL';
  END IF;

  -- The canonical two-column unique key must NOT exist here: the transformed
  -- mirror function and the reviewed compatibility runtime target the triple
  -- partial index instead.
  IF EXISTS (
    SELECT 1
      FROM pg_index i
     WHERE i.indrelid = 'public.service_subscription_reminder_events'::regclass
       AND i.indisunique
       AND (
         SELECT array_agg(a.attname::text ORDER BY k.ord)
           FROM unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
           JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
          WHERE k.ord <= i.indnkeyatts
       ) = ARRAY['subscription_id', 'milestone']
  ) THEN
    RAISE EXCEPTION 'forward 0086: unexpected two-column legacy unique key present; this package targets the historical catalog only';
  END IF;

  -- Read-only inspection found no custom triggers on the legacy table. The
  -- migration creates none there; extra triggers would change old-build reads.
  IF EXISTS (
    SELECT 1 FROM pg_trigger
     WHERE tgrelid = 'public.service_subscription_reminder_events'::regclass
       AND NOT tgisinternal
  ) THEN
    RAISE EXCEPTION 'forward 0086: unexpected triggers on the legacy reminder-event table';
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
  SELECT id, subscription_id, milestone, occurred_at, created_at, renewal_date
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

  -- 1. Every pre-existing legacy reminder row survives unchanged, including the
  --    historical created_at and nullable renewal_date values. The migration only
  --    ever inserts into this table (via the mirror trigger); it never updates or
  --    deletes, so this is an exact field-by-field preservation check.
  IF EXISTS (
    SELECT 1
      FROM pg_temp.forward_0086_baseline_events b
      LEFT JOIN public.service_subscription_reminder_events e ON e.id = b.id
     WHERE e.id IS NULL
        OR e.subscription_id IS DISTINCT FROM b.subscription_id
        OR e.milestone IS DISTINCT FROM b.milestone
        OR e.occurred_at IS DISTINCT FROM b.occurred_at
        OR e.created_at IS DISTINCT FROM b.created_at
        OR e.renewal_date IS DISTINCT FROM b.renewal_date
  ) THEN
    RAISE EXCEPTION 'forward 0086: preexisting legacy reminder rows changed or removed';
  END IF;

  -- 2. New legacy rows are allowed (an outbox row can survive without a legacy
  --    event row, and the mirror trigger fills exactly that gap), but each one
  --    must reflect a period this transaction actually classified: same
  --    (subscription, renewal_date, milestone) triple and occurred_at = the
  --    period's created_at, which is the mirror trigger's insert shape.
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
                AND p.renewal_date = e.renewal_date
                AND p.milestone = e.milestone
                AND p.created_at = e.occurred_at
           )
  ) THEN
    RAISE EXCEPTION 'forward 0086: new legacy reminder rows do not map to a classified period triple';
  END IF;

  -- 3. Exactly one mirrored row per newly classified (subscription, renewal_date,
  --    milestone) triple that had no pre-existing legacy row for that triple; the
  --    partial unique index suppresses any further rows for the same triple.
  SELECT count(DISTINCT (p.subscription_id, p.renewal_date, p.milestone)) INTO mirrored_pairs
    FROM public.service_subscription_reminder_periods p
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_temp.forward_0086_baseline_events b
      WHERE b.subscription_id = p.subscription_id
        AND b.renewal_date IS NOT DISTINCT FROM p.renewal_date
        AND b.milestone = p.milestone
   );
  IF new_events <> mirrored_pairs THEN
    RAISE EXCEPTION 'forward 0086: mirrored legacy rows (%) != newly classified period triples (%)', new_events, mirrored_pairs;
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

function ledgerSql(): string {
  return `DO $forward_ledger$
BEGIN
  INSERT INTO schema_migrations (id) VALUES (${literal(MIGRATION_ID)});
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
    /** SHA-256 of the frozen canonical migration file (source pin; not a stored checksum). */
    migrationSha256: string;
    /** SHA-256 of the historical-catalog variant body actually executed. */
    historicalVariantSha256: string;
    /** Narrow transformations applied to the pinned canonical source. */
    historicalTransformations: readonly string[];
    expectedLedgerCount: number;
    expectedLedger: readonly string[];
    receiptId: string;
    receiptPayloadSha256: string;
    normalization: string;
    artifactPath: string;
  };
};

export function prepareForwardMigration0086(): PreparedForwardMigration {
  const canonicalBody = read(MIGRATION_PATH);
  const migrationSha256 = sha256Normalized(canonicalBody);
  if (migrationSha256 !== SOURCE_MIGRATION_SHA256) {
    throw new Error(
      `Canonical migration ${MIGRATION_PATH} changed (${migrationSha256}); review the transformation and update SOURCE_MIGRATION_SHA256 deliberately`,
    );
  }
  const historicalBody = transformHistoricalMigrationBody(canonicalBody);
  const historicalVariantSha256 = sha256Normalized(historicalBody);
  const transactionBody = [
    PREAMBLE,
    guardSql(),
    historicalBody.trimEnd(),
    postSql(),
    ledgerSql(),
    finalSql(),
  ].join("\n\n");
  const header = [
    "-- 0086 forward migration for the reconciled historical production lineage.",
    "-- Generated by scripts/prepare-forward-migration-0086.ts --write; do not hand-edit.",
    "--",
    "-- TWO DIGESTS, DELIBERATELY:",
    `--   canonical fresh migration sha256: ${migrationSha256}`,
    `--   historical-catalog variant sha256: ${historicalVariantSha256}`,
    "-- The canonical fresh migration file stays frozen and unchanged. The historical",
    "-- production catalog differs (six-column legacy reminder-event table with a",
    "-- nullable renewal_date and a partial unique index instead of the canonical",
    "-- two-column unique constraint), so the body below is a narrow, fail-closed",
    "-- transformation of that exact pinned source. The two digests above identify",
    "-- package inputs (canonical source and executed variant); they are not",
    "-- stored checksums. The verified historical ledger has no checksum column:",
    "-- schema_migrations is exactly (id, applied_at) and the row records only the",
    "-- migration id.",
    `-- Transformations: ${HISTORICAL_TRANSFORMATIONS.map((t) => t.id).join(", ")}`,
    "-- Live catalog pinned by the guard: legacy reminder events have exactly",
    "--   id uuid default gen_random_uuid(), subscription_id uuid,",
    "--   milestone text, occurred_at timestamptz (no default),",
    "--   created_at timestamptz default now(), renewal_date date nullable,",
    "--   primary key (id), partial unique index",
    "--   service_subscription_reminder_period_uidx on",
    "--   (subscription_id, renewal_date, milestone) WHERE renewal_date IS NOT NULL,",
    "--   no two-column (subscription_id, milestone) unique key, no custom triggers.",
    "-- Apply only with the reviewed #252 compatibility runtime (or reviewed",
    "-- descendant) serving traffic; older runtimes assume the canonical",
    "-- two-column conflict target and must not run against this catalog.",
    "--",
    `-- Migration: ${MIGRATION_ID}`,
    `-- Expected recorded ledger: ${EXPECTED_PRODUCTION_LEDGER.length} IDs`,
    "--   (66 historical IDs from the 2026-10-02 release + 0083-0085, already recorded)",
    `-- Release receipt: ${RELEASE_RECEIPT.id} / ${RELEASE_RECEIPT.payloadSha256}`,
    "-- Inputs are read as UTF-8 with CRLF normalized to LF; the artifact is emitted with LF",
    "-- only, so its own digest is identical on any checkout.",
    "--",
    "-- Execution refuses (no DDL) unless ledger, receipt and physical catalog facts",
    "-- match. Regenerate with --write after any deliberate source edit.",
  ].join("\n");
  const sql = [header, "BEGIN;", transactionBody, "COMMIT;", ""].join("\n");
  return {
    sql,
    transactionBody,
    manifest: {
      migrationId: MIGRATION_ID,
      migrationSha256,
      historicalVariantSha256,
      historicalTransformations: HISTORICAL_TRANSFORMATIONS.map((t) => t.id),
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
