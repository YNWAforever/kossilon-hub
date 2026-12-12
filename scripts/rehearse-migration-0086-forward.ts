// Synthetic post-69 gate for docs/releases/2026-12-02-forward-0086-historical.sql.
//
// Proves the generated guarded historical forward transaction works against the
// live PG18 historical catalog, not the canonical fresh-database catalog:
//   * the legacy reminder-event table has six columns (including a nullable
//     renewal_date and occurred_at without a default) and a partial unique index
//     on (subscription_id, renewal_date, milestone) WHERE renewal_date IS NOT
//     NULL, with no two-column unique constraint and no custom triggers;
//   * a 69-ID `schema_migrations` ledger (66 historical IDs + 0083-0085) and the
//     2026-10-02 release receipt;
//   * the live tables have no subscription/outbox/reminder-event rows.
// Everything, including the emulated historical catalog, the synthetic ledger,
// the receipt row and the migration itself, runs inside ONE transaction that is
// always rolled back, so the target database keeps its schema and rows (transient
// catalog/statistics counters may move).
//
// Two forward passes run inside that transaction:
//   1. the exact live pre-state: emulated historical legacy table, empty
//      subscription/outbox/legacy-event tables, ledger + receipt. This proves the
//      wrapper's guard and post-checks pass on the real zero-row production shape.
//   2. synthetic history: dated prior renewals (one milestone across two periods
//      and two milestones), undated rows, a prior-year keyed outbox that must not
//      suppress an undated current-period hold, reliably keyed cancelled and
//      dispatch_stranded rows that must preserve retry eligibility, and a
//      pre-existing dated row that the mirror must leave field-for-field intact.
//
// Usage (requires a migrated database; seeded or not):
//   $env:REHEARSAL_DATABASE_URL = "postgres://.../disposable"
//   node --experimental-strip-types scripts/rehearse-migration-0086-forward.ts
//
// If 0086 objects already exist (a fresh db:migrate checkout applies 0086), the
// script drops them INSIDE the same always-rolled-back transaction to simulate
// the forward transaction's pre-state. The rollback restores them.
import postgres from "postgres";
import {
  EXPECTED_PRODUCTION_LEDGER,
  MIGRATION_ID,
  RELEASE_RECEIPT,
  SOURCE_MIGRATION_SHA256,
  prepareForwardMigration0086,
} from "./prepare-forward-migration-0086.ts";
import { installHistoricalReminderFixture } from "./fixtures/historical-reminder-layout.ts";

const connectionString = process.env.REHEARSAL_DATABASE_URL;
if (!connectionString) {
  console.error("REHEARSAL_DATABASE_URL is required.");
  process.exit(2);
}

const prepared = prepareForwardMigration0086();
const sql = postgres(connectionString, { max: 1, ssl: false, onnotice: () => {} });

/** Pinned digest of the generated historical variant body; refreshed with --write. */
const REHEARSED_HISTORICAL_VARIANT_SHA256 =
  "aa30e6184e6437dc1decd3c281c7f26dc4edb32cd7ae7e03e03274861fc98463";

let failures = 0;
const report = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name} - ${detail}`);
  if (!ok) failures += 1;
};
const requireCheck = (name: string, ok: boolean, detail = "") => {
  report(name, ok, detail);
  if (!ok) throw new Error(`Rehearsal requirement failed: ${name}`);
};
const ROLLED_BACK = Symbol("rolled-back");
const errorMessage = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split("\n")[0]?.slice(0, 160) ?? "";

type PreexistingState = {
  ledgerRows: number;
  receiptTable: string | null;
  periodTable: string | null;
  outboxTriggerFn: string | null;
  mirrorTriggerFn: string | null;
  outboxRows: number;
  subscriptionRows: number;
  reminderEventRows: number;
  legacyCatalog: string;
};

async function captureState(client: postgres.Sql): Promise<PreexistingState> {
  const [row] = await client<
    {
      ledger_rows: number;
      receipt_table: string | null;
      period_table: string | null;
      outbox_trigger_fn: string | null;
      mirror_trigger_fn: string | null;
      outbox_rows: number;
      subscription_rows: number;
      reminder_event_rows: number;
      legacy_columns: string;
      legacy_indexes: string;
      legacy_trigger_count: number;
    }[]
  >`
    select (select count(*) from schema_migrations)::int as ledger_rows,
           to_regclass('schema_release_receipts')::text as receipt_table,
           to_regclass('service_subscription_reminder_periods')::text as period_table,
           to_regprocedure('record_service_subscription_reminder_period()')::text as outbox_trigger_fn,
           to_regprocedure('mirror_service_subscription_reminder_event()')::text as mirror_trigger_fn,
           (select count(*) from notification_outbox)::int as outbox_rows,
           (select count(*) from service_subscriptions)::int as subscription_rows,
           (select count(*) from service_subscription_reminder_events)::int as reminder_event_rows,
           coalesce(
             (
               select jsonb_agg(
                        jsonb_build_array(
                          a.attname,
                          format_type(a.atttypid, a.atttypmod),
                          a.attnotnull,
                          pg_get_expr(d.adbin, d.adrelid)
                        ) order by a.attnum
                      )::text
                 from pg_attribute a
                 left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
                where a.attrelid = 'service_subscription_reminder_events'::regclass
                  and a.attnum > 0
                  and not a.attisdropped
             ),
             '[]'
           ) as legacy_columns,
           coalesce(
             (
               select jsonb_agg(
                        jsonb_build_array(c.relname, pg_get_indexdef(i.indexrelid))
                        order by c.relname
                      )::text
                 from pg_index i
                 join pg_class c on c.oid = i.indexrelid
                where i.indrelid = 'service_subscription_reminder_events'::regclass
             ),
             '[]'
           ) as legacy_indexes,
           (
             select count(*)::int
               from pg_trigger
              where tgrelid = 'service_subscription_reminder_events'::regclass
                and not tgisinternal
           ) as legacy_trigger_count
  `;
  return {
    ledgerRows: row.ledger_rows,
    receiptTable: row.receipt_table,
    periodTable: row.period_table,
    outboxTriggerFn: row.outbox_trigger_fn,
    mirrorTriggerFn: row.mirror_trigger_fn,
    outboxRows: row.outbox_rows,
    subscriptionRows: row.subscription_rows,
    reminderEventRows: row.reminder_event_rows,
    legacyCatalog: `${row.legacy_columns}|${row.legacy_indexes}|triggers:${row.legacy_trigger_count}`,
  };
}

/** Exact live legacy-event columns: [name, format_type, attnotnull, default]. */
const EXPECTED_LIVE_COLUMNS: ReadonlyArray<readonly [string, string, boolean, string | null]> = [
  ["id", "uuid", true, "gen_random_uuid()"],
  ["subscription_id", "uuid", true, null],
  ["milestone", "text", true, null],
  ["occurred_at", "timestamp with time zone", true, null],
  ["created_at", "timestamp with time zone", true, "now()"],
  ["renewal_date", "date", false, null],
];

async function captureLiveCatalog(client: postgres.Sql) {
  const [row] = await client<
    {
      columns: (string | boolean | null)[][];
      index_definition: string | null;
      index_predicate: string | null;
      index_keys: string[] | null;
      user_trigger_count: number;
    }[]
  >`
    select
      coalesce(
        (
          select jsonb_agg(
                   jsonb_build_array(
                     a.attname,
                     format_type(a.atttypid, a.atttypmod),
                     a.attnotnull,
                     pg_get_expr(d.adbin, d.adrelid)
                   ) order by a.attnum
                 )
            from pg_attribute a
            left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
           where a.attrelid = 'service_subscription_reminder_events'::regclass
             and a.attnum > 0
             and not a.attisdropped
        ),
        '[]'::jsonb
      ) as columns,
      (
        select pg_get_indexdef(i.indexrelid)
          from pg_index i
          join pg_class ic on ic.oid = i.indexrelid
         where i.indrelid = 'service_subscription_reminder_events'::regclass
           and ic.relname = 'service_subscription_reminder_period_uidx'
         limit 1
      ) as index_definition,
      (
        select pg_get_expr(i.indpred, i.indrelid)
          from pg_index i
          join pg_class ic on ic.oid = i.indexrelid
         where i.indrelid = 'service_subscription_reminder_events'::regclass
           and ic.relname = 'service_subscription_reminder_period_uidx'
         limit 1
      ) as index_predicate,
      (
        select array_agg(a.attname order by k.ord)
          from pg_index i
          join pg_class ic on ic.oid = i.indexrelid
          cross join lateral unnest(i.indkey) with ordinality as k(attnum, ord)
          join pg_attribute a
            on a.attrelid = i.indrelid
           and a.attnum = k.attnum
         where i.indrelid = 'service_subscription_reminder_events'::regclass
           and ic.relname = 'service_subscription_reminder_period_uidx'
           and k.ord <= i.indnkeyatts
      ) as index_keys,
      (
        select count(*)::int
          from pg_trigger
         where tgrelid = 'service_subscription_reminder_events'::regclass
           and not tgisinternal
      ) as user_trigger_count
  `;
  return row;
}

async function insertCompanyAndSubscriptions(tx: postgres.Sql) {
  const [fixtureUser] = await tx<{ id: string }[]>`
    select id from users order by id limit 1
  `;
  const [fixtureTeam] = await tx<{ id: string }[]>`
    select id from teams order by id limit 1
  `;
  if (!fixtureUser || !fixtureTeam) {
    throw new Error("The historical fixture needs a seeded database (one user and one team).");
  }
  const stamp = Date.now().toString().slice(-7);
  const [company] = await tx<{ id: string }[]>`
    insert into companies (
      company_name, cr_number, br_number, incorporation_date,
      annual_return_basis_date, registered_office, company_secretary,
      assigned_owner_id, assigned_team_id
    ) values (
      ${`Historical 0086 rehearsal ${stamp}`}, ${`H${stamp}`}, ${`G${stamp}`},
      '2020-01-01', '2026-01-01', 'Rehearsal address',
      'Kossilon Corporate Services Limited', ${fixtureUser.id}, ${fixtureTeam.id}
    )
    returning id
  `;
  const definitions = [
    ["secretary", "2027-06-30"],
    ["registered_office", "2027-07-31"],
    ["director_correspondence_address", "2027-08-31"],
    ["designated_representative", "2027-09-30"],
  ] as const;
  const subscriptions: Record<string, { id: string; renewalDate: string }> = {};
  for (const [serviceType, renewalDate] of definitions) {
    const [row] = await tx<{ id: string; renewal_date: string }[]>`
      insert into service_subscriptions (company_id, service_type, fee, renewal_date)
      values (${company.id}, ${serviceType}, 2800, ${renewalDate}::date)
      returning id, renewal_date::text as renewal_date
    `;
    subscriptions[serviceType] = { id: row.id, renewalDate: row.renewal_date };
  }
  return { companyId: company.id, subscriptions };
}

async function insertLegacyEvent(
  tx: postgres.Sql,
  input: {
    subscriptionId: string;
    milestone: string;
    occurredAt: string;
    renewalDate: string | null;
    createdAt?: string | null;
  },
) {
  if (input.createdAt) {
    await tx`
      insert into service_subscription_reminder_events (
        subscription_id, milestone, occurred_at, created_at, renewal_date
      ) values (
        ${input.subscriptionId}, ${input.milestone},
        ${input.occurredAt}::timestamptz, ${input.createdAt}::timestamptz,
        ${input.renewalDate}::date
      )
    `;
    return;
  }
  await tx`
    insert into service_subscription_reminder_events (
      subscription_id, milestone, occurred_at, renewal_date
    ) values (
      ${input.subscriptionId}, ${input.milestone},
      ${input.occurredAt}::timestamptz, ${input.renewalDate}::date
    )
  `;
}

async function insertOutbox(
  tx: postgres.Sql,
  input: {
    companyId: string;
    notificationType: string;
    idempotencyKey: string;
    status: string;
    attemptCount?: number;
    maxAttempts?: number;
    marker?: number | null;
    errorCode?: string | null;
    payload?: Record<string, unknown> | null;
  },
) {
  const payload = input.payload ?? {};
  await tx`
    insert into notification_outbox (
      company_id, channel, notification_type, idempotency_key, recipient, payload,
      status, attempt_count, max_attempts, next_attempt_at,
      dispatch_started_attempt, last_error_code, last_error_message
    ) values (
      ${input.companyId}, 'whatsapp', ${input.notificationType}, ${input.idempotencyKey},
      '+85290000000', ${tx.json(payload)},
      ${input.status}, ${input.attemptCount ?? 0}, ${input.maxAttempts ?? 5}, now(),
      ${input.marker ?? null}, ${input.errorCode ?? null},
      ${input.errorCode === null || input.errorCode === undefined ? null : "rehearsal failure"}
    )
  `;
}

async function insertTimeline(
  tx: postgres.Sql,
  companyId: string,
  eventType: string,
  metadata: Record<string, unknown>,
) {
  await tx`
    insert into timeline_events (company_id, event_type, actor_type, description, metadata)
    values (${companyId}, ${eventType}, 'system', 'rehearsal-0086-historical', ${tx.json(metadata)})
  `;
}

const trustedKey = (subscriptionId: string, renewalDate: string, milestone: string) =>
  `service-subscription-reminder:${subscriptionId}:${renewalDate}:${milestone}:whatsapp:+85290000000`;

const legacyKey = (companyId: string, milestone: string) =>
  `notification:${companyId}:none:whatsapp:service_subscription_reminder_${milestone}:+85290000000`;

const milestoneType = (milestone: string) => `service_subscription_reminder_${milestone}`;

try {
  const pre = await captureState(sql);
  if (pre.ledgerRows === 0) {
    throw new Error(
      "schema_migrations is empty; point the rehearsal at a migrated disposable database.",
    );
  }
  const has0086 =
    pre.periodTable !== null || pre.outboxTriggerFn !== null || pre.mirrorTriggerFn !== null;
  report(
    "pre-state captured (0086 present or absent is both safe)",
    true,
    `${pre.ledgerRows} ledger rows, receipt table ${pre.receiptTable ?? "absent"}, 0086 objects ${
      has0086 ? "present" : "absent"
    }`,
  );

  try {
    await sql.begin(async (tx) => {
      // ---------------------------------------------------------------------
      // Emulate the live historical pre-state inside this rolled-back transaction.
      // ---------------------------------------------------------------------
      // Shared CI fixture: a database originally at fresh 0085, fresh 0086 or
      // already on the historical pre-0086 layout all become the observed
      // pre-state here (six-column legacy table with nullable renewal_date, the
      // partial triple index, the 69-ID ledger and the exact receipt). No-op on an
      // already-correct fixture. Transactional, so rollback restores everything.
      await installHistoricalReminderFixture(tx);

      const liveCatalog = await captureLiveCatalog(tx);
      const columnsMatch =
        JSON.stringify(liveCatalog.columns) === JSON.stringify(EXPECTED_LIVE_COLUMNS);
      requireCheck(
        "installed fixture: six legacy columns match the inspected PG18 shape",
        columnsMatch,
        JSON.stringify(liveCatalog.columns),
      );
      requireCheck(
        "installed fixture: partial unique index key order and predicate match",
        liveCatalog.index_keys !== null &&
          JSON.stringify(liveCatalog.index_keys) ===
            JSON.stringify(["subscription_id", "renewal_date", "milestone"]) &&
          liveCatalog.index_predicate !== null &&
          /^\s*\(?renewal_date IS NOT NULL\)?\s*$/i.test(liveCatalog.index_predicate),
        `${liveCatalog.index_definition ?? "missing"} / ${liveCatalog.index_predicate ?? "missing"}`,
      );
      requireCheck(
        "installed fixture: no custom legacy triggers",
        liveCatalog.user_trigger_count === 0,
        `${liveCatalog.user_trigger_count} triggers`,
      );

      const [liveCounts] = await tx<
        { outbox_rows: number; subscription_rows: number; reminder_event_rows: number }[]
      >`
        select (select count(*) from notification_outbox)::int as outbox_rows,
               (select count(*) from service_subscriptions)::int as subscription_rows,
               (select count(*) from service_subscription_reminder_events)::int as reminder_event_rows
      `;
      requireCheck(
        "live-like empty pre-state: no subscriptions, outbox rows or legacy events",
        liveCounts.outbox_rows === 0 &&
          liveCounts.subscription_rows === 0 &&
          liveCounts.reminder_event_rows === 0,
        `${liveCounts.subscription_rows} subscriptions / ${liveCounts.outbox_rows} outbox / ${liveCounts.reminder_event_rows} events`,
      );

      const [ledger] = await tx<{ count: number }[]>`
        select count(*)::int as count from schema_migrations
      `;
      requireCheck(
        "fixture ledger pinned to 69 IDs",
        ledger.count === EXPECTED_PRODUCTION_LEDGER.length,
        `${ledger.count} rows`,
      );

      // ---------------------------------------------------------------------
      // Pass 1: exact live pre-state (zero rows).
      // ---------------------------------------------------------------------
      await tx.unsafe("savepoint live_gate");
      try {
        await tx.unsafe(prepared.transactionBody);
      } catch (error) {
        report("live-shaped zero-data forward transaction succeeds", false, errorMessage(error));
        await tx.unsafe("rollback to savepoint live_gate");
        throw error;
      }
      const [liveAfter] = await tx<
        {
          ledger_rows: number;
          period_table: string | null;
          period_rows: number;
          event_rows: number;
          outbox_rows: number;
          enabled_triggers: number;
          receipt_id: string | null;
          receipt_sha: string | null;
        }[]
      >`
        select (select count(*) from schema_migrations)::int as ledger_rows,
               to_regclass('service_subscription_reminder_periods')::text as period_table,
               (select count(*) from service_subscription_reminder_periods)::int as period_rows,
               (select count(*) from service_subscription_reminder_events)::int as event_rows,
               (select count(*) from notification_outbox)::int as outbox_rows,
               (select count(*)::int from pg_trigger
                 where tgname in ('notification_outbox_service_subscription_period',
                                  'service_subscription_reminder_period_mirror')
                   and tgenabled = 'O') as enabled_triggers,
               (select id from schema_release_receipts order by executed_at desc limit 1) as receipt_id,
               (select payload_sha256 from schema_release_receipts order by executed_at desc limit 1) as receipt_sha
      `;
      requireCheck(
        "live pass: 0086 recorded exactly once (70 ledger rows)",
        liveAfter.ledger_rows === EXPECTED_PRODUCTION_LEDGER.length + 1,
        `${liveAfter.ledger_rows} rows`,
      );
      requireCheck(
        "live pass: period table created and empty (no evidence rows)",
        liveAfter.period_table !== null && liveAfter.period_rows === 0,
        `${liveAfter.period_table ?? "missing"} / ${liveAfter.period_rows} periods`,
      );
      requireCheck(
        "live pass: both triggers enabled",
        liveAfter.enabled_triggers === 2,
        `${liveAfter.enabled_triggers} enabled`,
      );
      requireCheck(
        "live pass: no outbox or legacy-event rows created",
        liveAfter.outbox_rows === 0 && liveAfter.event_rows === 0,
        `${liveAfter.outbox_rows} outbox / ${liveAfter.event_rows} events`,
      );
      requireCheck(
        "live pass: receipt unchanged",
        liveAfter.receipt_id === RELEASE_RECEIPT.id &&
          liveAfter.receipt_sha === RELEASE_RECEIPT.payloadSha256,
        liveAfter.receipt_id ?? "missing",
      );
      await tx.unsafe(
        "drop table pg_temp.forward_0086_baseline, pg_temp.forward_0086_baseline_events, pg_temp.reminder_outbox_evidence",
      );
      await tx.unsafe("savepoint live_rerun_refusal");
      let liveRefusal = "";
      try {
        await tx.unsafe(prepared.transactionBody);
      } catch (error) {
        liveRefusal = errorMessage(error);
      }
      await tx.unsafe("rollback to savepoint live_rerun_refusal");
      requireCheck(
        "live pass: re-run refused for existing 0086 objects",
        liveRefusal.includes("0086 objects already present"),
        liveRefusal,
      );
      await tx.unsafe("rollback to savepoint live_gate");

      const [liveRestored] = await tx<
        { ledger_rows: number; period_table: string | null; event_rows: number }[]
      >`
        select (select count(*) from schema_migrations)::int as ledger_rows,
               to_regclass('service_subscription_reminder_periods')::text as period_table,
               (select count(*) from service_subscription_reminder_events)::int as event_rows
      `;
      requireCheck(
        "live pass rollback: 0086 objects and 70th ledger row removed",
        liveRestored.ledger_rows === EXPECTED_PRODUCTION_LEDGER.length &&
          liveRestored.period_table === null &&
          liveRestored.event_rows === 0,
        `${liveRestored.ledger_rows} ledger / ${liveRestored.period_table ?? "no period table"}`,
      );

      // ---------------------------------------------------------------------
      // Pass 2: synthetic historical rows.
      // ---------------------------------------------------------------------
      const { companyId, subscriptions } = await insertCompanyAndSubscriptions(tx);
      const dated = subscriptions.secretary;
      const undated = subscriptions.registered_office;
      const released = subscriptions.director_correspondence_address;
      const stranded = subscriptions.designated_representative;

      // Dated prior renewals: same milestone across two periods, plus one
      // pre-existing dated row the mirror must leave exactly as found, plus an
      // undated row for a milestone that also gets a current keyed outbox.
      await insertLegacyEvent(tx, {
        subscriptionId: dated.id,
        milestone: "1_month",
        occurredAt: "2024-06-30T09:00:00+08:00",
        renewalDate: "2024-06-30",
      });
      await insertLegacyEvent(tx, {
        subscriptionId: dated.id,
        milestone: "1_month",
        occurredAt: "2025-06-30T09:00:00+08:00",
        renewalDate: "2025-06-30",
      });
      await insertLegacyEvent(tx, {
        subscriptionId: dated.id,
        milestone: "1_week",
        occurredAt: "2026-01-01T08:00:00+08:00",
        createdAt: "2026-01-02T00:00:00+08:00",
        renewalDate: "2026-06-30",
      });
      await insertLegacyEvent(tx, {
        subscriptionId: dated.id,
        milestone: "2_week",
        occurredAt: "2025-01-01T08:00:00+08:00",
        renewalDate: null,
      });

      // Undated rows: one must hold the current period despite a prior-year keyed
      // outbox/period for the same milestone; one is released by a skipped-contact
      // timeline (canonical undated release rule).
      await insertLegacyEvent(tx, {
        subscriptionId: undated.id,
        milestone: "2_week",
        occurredAt: "2025-02-01T08:00:00+08:00",
        renewalDate: null,
      });
      await insertLegacyEvent(tx, {
        subscriptionId: undated.id,
        milestone: "1_week",
        occurredAt: "2025-02-02T08:00:00+08:00",
        renewalDate: null,
      });
      await insertTimeline(tx, companyId, "service_subscription_reminder_skipped", {
        subscriptionId: undated.id,
        milestone: "1_week",
      });

      // Dated rows whose only reliably keyed outbox proves the old build never
      // sent them: the hold must be skipped so retry eligibility survives.
      await insertLegacyEvent(tx, {
        subscriptionId: released.id,
        milestone: "1_week",
        occurredAt: "2024-08-31T09:00:00+08:00",
        renewalDate: "2024-08-31",
      });
      await insertLegacyEvent(tx, {
        subscriptionId: stranded.id,
        milestone: "1_month",
        occurredAt: "2023-09-30T09:00:00+08:00",
        renewalDate: "2023-09-30",
      });

      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("1_week"),
        idempotencyKey: trustedKey(dated.id, "2026-06-30", "1_week"),
        status: "sent",
        attemptCount: 1,
      });
      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("2_week"),
        idempotencyKey: trustedKey(dated.id, dated.renewalDate, "2_week"),
        status: "pending",
      });
      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("2_week"),
        idempotencyKey: trustedKey(undated.id, "2024-07-31", "2_week"),
        status: "sent",
        attemptCount: 1,
      });
      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("1_week"),
        idempotencyKey: trustedKey(released.id, "2024-08-31", "1_week"),
        status: "cancelled",
      });
      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("1_month"),
        idempotencyKey: trustedKey(stranded.id, "2023-09-30", "1_month"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        errorCode: "dispatch_stranded",
      });

      const [fixtureBaseline] = await tx<{ rows: string }[]>`
        select coalesce(
                 jsonb_agg(
                   jsonb_build_array(id, subscription_id, milestone, occurred_at, created_at, renewal_date)
                   order by id
                 )::text,
                 '[]'
               ) as rows
          from service_subscription_reminder_events
         where subscription_id in (
           ${dated.id}, ${undated.id}, ${released.id}, ${stranded.id}
         )
      `;
      const baselineRows = JSON.parse(fixtureBaseline.rows) as unknown[][];
      const baselineIds = baselineRows.map((row) => row[0] as string);
      const [fixtureOutbox] = await tx<{ count: number }[]>`
        select count(*)::int as count from notification_outbox where company_id = ${companyId}
      `;
      requireCheck(
        "historical fixtures seeded",
        baselineRows.length === 8 && fixtureOutbox.count === 5,
        `${baselineRows.length} legacy rows / ${fixtureOutbox.count} outbox rows`,
      );

      // Execute the guarded historical forward transaction body.
      try {
        await tx.unsafe(prepared.transactionBody);
      } catch (error) {
        report("historical forward transaction succeeds", false, errorMessage(error));
        throw error;
      }
      report("historical forward transaction succeeds", true, "");

      const [after] = await tx<{ count: number }[]>`
        select count(*)::int as count from schema_migrations
      `;
      requireCheck(
        "post-69 forward transaction records 0086",
        after.count === EXPECTED_PRODUCTION_LEDGER.length + 1,
        `${after.count} ledger rows (69 pinned + 0086)`,
      );

      const periods = await tx<
        { subscription_id: string; date: string; milestone: string; outcome: string }[]
      >`
        select subscription_id::text as subscription_id,
               renewal_date::text as date,
               milestone,
               outcome
          from service_subscription_reminder_periods
         where subscription_id in (${dated.id}, ${undated.id}, ${released.id}, ${stranded.id})
      `;
      const expectedPeriods: Record<string, string[]> = {
        [dated.id]: [
          "2024-06-30|1_month|legacy_hold",
          "2025-06-30|1_month|legacy_hold",
          "2026-06-30|1_week|queued",
          "2027-06-30|2_week|queued",
        ],
        [undated.id]: ["2024-07-31|2_week|queued", "2027-07-31|2_week|legacy_hold"],
        [released.id]: [],
        [stranded.id]: [],
      };
      for (const subscriptionId of Object.keys(expectedPeriods)) {
        const actual = periods
          .filter((row) => row.subscription_id === subscriptionId)
          .map((row) => `${row.date}|${row.milestone}|${row.outcome}`)
          .sort();
        requireCheck(
          `periods classified for ${subscriptionId === dated.id ? "dated" : subscriptionId === undated.id ? "undated" : subscriptionId === released.id ? "cancelled-release" : "stranded-release"} subscription`,
          JSON.stringify(actual) === JSON.stringify([...expectedPeriods[subscriptionId]].sort()),
          JSON.stringify(actual),
        );
      }

      // Baseline rows survive field-for-field, including created_at and a null
      // renewal_date.
      const [preserved] = await tx<{ rows: string }[]>`
        select coalesce(
                 jsonb_agg(
                   jsonb_build_array(id, subscription_id, milestone, occurred_at, created_at, renewal_date)
                   order by id
                 )::text,
                 '[]'
               ) as rows
          from service_subscription_reminder_events
         where id = any(${tx.array(baselineIds)}::uuid[])
      `;
      requireCheck(
        "pre-existing legacy rows preserved exactly (created_at and renewal_date included)",
        preserved.rows === fixtureBaseline.rows,
        `${baselineIds.length} rows compared`,
      );

      // New rows are exactly the mirror output for classified triples that had
      // no pre-existing row for that triple.
      const newRows = await tx<
        {
          subscription_id: string;
          date: string | null;
          milestone: string;
          occurred_at: string;
        }[]
      >`
        select subscription_id::text as subscription_id,
               renewal_date::text as date,
               milestone,
               occurred_at::text as occurred_at
          from service_subscription_reminder_events
         where id <> all(${tx.array(baselineIds)}::uuid[])
      `;
      const newTriples = newRows
        .map((row) => `${row.subscription_id}|${row.date}|${row.milestone}`)
        .sort();
      const expectedNewTriples = [
        `${dated.id}|2027-06-30|2_week`,
        `${undated.id}|2024-07-31|2_week`,
        `${undated.id}|2027-07-31|2_week`,
      ].sort();
      requireCheck(
        "new legacy rows are exactly the triple-mirrored classified periods",
        JSON.stringify(newTriples) === JSON.stringify(expectedNewTriples),
        JSON.stringify(newTriples),
      );
      const [tripleConflict] = await tx<{ count: number }[]>`
        select count(*)::int as count
          from service_subscription_reminder_events
         where subscription_id = ${released.id}
           and renewal_date = '2024-08-31'
           and milestone = '1_week'
      `;
      requireCheck(
        "reliably keyed cancelled outbox preserved retry eligibility (no period, no duplicate row)",
        tripleConflict.count === 1,
        `${tripleConflict.count} row(s) for the dated cancelled triple`,
      );

      const [mirrorMapping] = await tx<{ mismatches: number }[]>`
        select count(*)::int as mismatches
          from service_subscription_reminder_events e
         where not exists (
           select 1
             from pg_temp.forward_0086_baseline_events b
            where b.id = e.id
         )
           and not exists (
             select 1
               from service_subscription_reminder_periods p
              where p.subscription_id = e.subscription_id
                and p.renewal_date = e.renewal_date
                and p.milestone = e.milestone
                and p.created_at = e.occurred_at
           )
      `;
      requireCheck(
        "every new legacy row matches its classified period triple and occurred_at",
        mirrorMapping.mismatches === 0,
        `${mirrorMapping.mismatches} mismatches`,
      );

      // These ON COMMIT DROP tables would be absent in the next operator session.
      await tx.unsafe(
        "drop table pg_temp.forward_0086_baseline, pg_temp.forward_0086_baseline_events, pg_temp.reminder_outbox_evidence",
      );
      await tx.unsafe("savepoint fixture_rerun_refusal");
      let fixtureRefusal = "";
      try {
        await tx.unsafe(prepared.transactionBody);
      } catch (error) {
        fixtureRefusal = errorMessage(error);
      }
      await tx.unsafe("rollback to savepoint fixture_rerun_refusal");
      requireCheck(
        "fixture pass: re-run refused for existing 0086 objects",
        fixtureRefusal.includes("0086 objects already present"),
        fixtureRefusal,
      );

      // The installed triggers must keep the historical shape correct for new
      // writes: a trusted keyed outbox creates a dated period and its mirrored
      // dated row; a legacy-key payload write holds the current period.
      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("1_month"),
        idempotencyKey: trustedKey(dated.id, "2028-06-30", "1_month"),
        status: "pending",
      });
      const [triggered] = await tx<{ periods: number; events: number }[]>`
        select (select count(*)::int from service_subscription_reminder_periods
                 where subscription_id = ${dated.id}
                   and renewal_date = '2028-06-30'
                   and milestone = '1_month') as periods,
               (select count(*)::int from service_subscription_reminder_events
                 where subscription_id = ${dated.id}
                   and renewal_date = '2028-06-30'
                   and milestone = '1_month') as events
      `;
      requireCheck(
        "installed outbox trigger records a new dated period and mirrors its dated row",
        triggered.periods === 1 && triggered.events === 1,
        `${triggered.periods} period / ${triggered.events} legacy rows`,
      );

      await insertOutbox(tx, {
        companyId,
        notificationType: milestoneType("2_week"),
        idempotencyKey: legacyKey(companyId, "2_week"),
        status: "pending",
        payload: { subscriptionId: released.id, milestone: "2_week" },
      });
      const [legacyTriggered] = await tx<{ period_outcome: string | null; events: number }[]>`
        select (select outcome from service_subscription_reminder_periods
                 where subscription_id = ${released.id}
                   and renewal_date = ${released.renewalDate}::date
                   and milestone = '2_week' limit 1) as period_outcome,
               (select count(*)::int from service_subscription_reminder_events
                 where subscription_id = ${released.id}
                   and renewal_date = ${released.renewalDate}::date
                   and milestone = '2_week') as events
      `;
      requireCheck(
        "installed outbox trigger holds the current period for a legacy payload write and mirrors it by triple",
        legacyTriggered.period_outcome === "legacy_hold" && legacyTriggered.events === 1,
        `${legacyTriggered.period_outcome ?? "missing"} / ${legacyTriggered.events} legacy rows`,
      );

      throw ROLLED_BACK;
    });
  } catch (error) {
    if (error !== ROLLED_BACK) throw error;
  }

  const post = await captureState(sql);
  report(
    "rolled back: ledger restored exactly",
    post.ledgerRows === pre.ledgerRows,
    `${pre.ledgerRows} -> ${post.ledgerRows}`,
  );
  report(
    "rolled back: 0086 object state restored to pre-state",
    post.periodTable === pre.periodTable &&
      post.outboxTriggerFn === pre.outboxTriggerFn &&
      post.mirrorTriggerFn === pre.mirrorTriggerFn,
    `period table ${pre.periodTable ?? "absent"} -> ${post.periodTable ?? "absent"}`,
  );
  report(
    "rolled back: receipt table state restored",
    post.receiptTable === pre.receiptTable,
    `${pre.receiptTable ?? "absent"} -> ${post.receiptTable ?? "absent"}`,
  );
  report(
    "rolled back: subscription/outbox/reminder-event counts unchanged",
    post.outboxRows === pre.outboxRows &&
      post.subscriptionRows === pre.subscriptionRows &&
      post.reminderEventRows === pre.reminderEventRows,
    `${pre.subscriptionRows}/${pre.outboxRows}/${pre.reminderEventRows} -> ${post.subscriptionRows}/${post.outboxRows}/${post.reminderEventRows}`,
  );
  report(
    "rolled back: legacy reminder-event catalog restored",
    post.legacyCatalog === pre.legacyCatalog,
    `${pre.legacyCatalog.length} -> ${post.legacyCatalog.length} catalog chars`,
  );
  report(
    "migration artifact pins the canonical source SHA and the rehearsed historical variant SHA",
    prepared.manifest.migrationId === MIGRATION_ID &&
      prepared.manifest.migrationSha256 === SOURCE_MIGRATION_SHA256 &&
      prepared.manifest.historicalVariantSha256 === REHEARSED_HISTORICAL_VARIANT_SHA256,
    `${prepared.manifest.migrationSha256.slice(0, 12)}... / ${prepared.manifest.historicalVariantSha256.slice(0, 12)}...`,
  );
} catch (error) {
  console.error("REHEARSAL ERROR:", errorMessage(error));
  failures += 1;
} finally {
  await sql.end();
}

console.log("");
if (failures === 0) {
  console.log(
    "RESULT: the post-69 guarded historical forward transaction is verified on the historical schema fixture, and the rehearsal changed nothing.",
  );
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
