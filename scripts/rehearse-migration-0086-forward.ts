// Synthetic post-69 gate for docs/releases/2026-12-02-forward-0086-historical.sql.
//
// Proves the generated guarded forward transaction works against the guarded
// transaction's expected pre-state: a 69-ID `schema_migrations` ledger (66
// historical IDs + 0083-0085) and the 2026-10-02 release receipt. Everything,
// including the synthetic ledger, the receipt row and the migration itself, runs
// inside ONE transaction that is always rolled back, so the target database keeps
// its schema and rows (transient catalog/statistics counters may move).
//
// Usage (requires a migrated database; seeded or not):
//   $env:REHEARSAL_DATABASE_URL = "postgres://.../disposable"
//   node --experimental-strip-types scripts/rehearse-migration-0086-forward.ts
//
// If 0086 objects already exist (for example a fresh db:migrate checkout applies
// 0086), the script drops them INSIDE the same always-rolled-back transaction to
// simulate the forward transaction's pre-state. The rollback restores them, so
// the schema and rows return to their pre-state either way; no persistent object
// is left dropped or changed.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import {
  EXPECTED_PRODUCTION_LEDGER,
  MIGRATION_ID,
  RELEASE_RECEIPT,
  prepareForwardMigration0086,
} from "./prepare-forward-migration-0086.ts";

const connectionString = process.env.REHEARSAL_DATABASE_URL;
if (!connectionString) {
  console.error("REHEARSAL_DATABASE_URL is required.");
  process.exit(2);
}

const normalize = (body: string) => body.replaceAll("\r\n", "\n");
const receiptManifest = JSON.parse(
  normalize(
    readFileSync(
      fileURLToPath(
        new URL(
          "../docs/audit-remediation/releases/2026-10-02-historical-release-manifest.json",
          import.meta.url,
        ),
      ),
      "utf8",
    ),
  ),
) as Record<string, unknown>;
const prepared = prepareForwardMigration0086();
const sql = postgres(connectionString, { max: 1, ssl: false, onnotice: () => {} });

let failures = 0;
const report = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name} - ${detail}`);
  if (!ok) failures += 1;
};
const ROLLED_BACK = Symbol("rolled-back");

type PreexistingState = {
  ledgerRows: number;
  receiptTable: string | null;
  periodTable: string | null;
  outboxTriggerFn: string | null;
  mirrorTriggerFn: string | null;
  outboxRows: number;
  reminderEventRows: number;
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
      reminder_event_rows: number;
    }[]
  >`
    select (select count(*) from schema_migrations)::int as ledger_rows,
           to_regclass('schema_release_receipts')::text as receipt_table,
           to_regclass('service_subscription_reminder_periods')::text as period_table,
           to_regprocedure('record_service_subscription_reminder_period()')::text as outbox_trigger_fn,
           to_regprocedure('mirror_service_subscription_reminder_event()')::text as mirror_trigger_fn,
           (select count(*) from notification_outbox)::int as outbox_rows,
           (select count(*) from service_subscription_reminder_events)::int as reminder_event_rows
  `;
  return {
    ledgerRows: row.ledger_rows,
    receiptTable: row.receipt_table,
    periodTable: row.period_table,
    outboxTriggerFn: row.outbox_trigger_fn,
    mirrorTriggerFn: row.mirror_trigger_fn,
    outboxRows: row.outbox_rows,
    reminderEventRows: row.reminder_event_rows,
  };
}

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
      if (has0086) {
        // Simulate the forward transaction's pre-state inside the always-rolled-back
        // transaction. These drops are transactional and undone by the rollback, so a
        // database that already has 0086 applied (a fresh db:migrate checkout does)
        // is still safe to rehearse against; the rollback restores it.
        await tx.unsafe(
          "drop trigger if exists notification_outbox_service_subscription_period on notification_outbox",
        );
        await tx.unsafe("drop table if exists service_subscription_reminder_periods cascade");
        await tx.unsafe("drop function if exists record_service_subscription_reminder_period()");
        await tx.unsafe("drop function if exists mirror_service_subscription_reminder_event()");
      }

      // Synthetic production ledger: exactly the pinned 69 IDs.
      await tx.unsafe("delete from schema_migrations");
      await tx`
        insert into schema_migrations ${tx(EXPECTED_PRODUCTION_LEDGER.map((id) => ({ id })))}
      `;
      const [ledger] = await tx<{ count: number }[]>`
        select count(*)::int as count from schema_migrations
      `;
      report(
        "synthetic ledger pinned to 69 IDs",
        ledger.count === EXPECTED_PRODUCTION_LEDGER.length,
        `${ledger.count} rows`,
      );

      // Exact receipt, created only inside this transaction.
      await tx.unsafe(`
        create table if not exists schema_release_receipts (
          id text primary key,
          payload_sha256 text not null check (length(payload_sha256) = 64),
          manifest jsonb not null,
          executed_at timestamptz not null default now()
        );
      `);
      await tx`
        insert into schema_release_receipts (id, payload_sha256, manifest)
        values (${RELEASE_RECEIPT.id}, ${RELEASE_RECEIPT.payloadSha256}, ${tx.json(receiptManifest)})
        on conflict (id) do nothing
      `;

      // Deterministic pre-existing evidence that exercises the wrapper's mirror
      // checks: a synthetic company/subscription created inside this rolled-back
      // transaction gets an outbox reminder row for 2_week while having no legacy
      // reminder event for that milestone. The migration must classify a period
      // AND the mirror trigger must add the legacy row; the wrapper's preservation
      // checks must accept exactly that new row. A seeded CI database has no
      // eligible subscriptions, so the fixture creates its own.
      const [fixtureUser] = await tx<{ id: string }[]>`
        select id from users order by id limit 1
      `;
      const [fixtureTeam] = await tx<{ id: string }[]>`
        select id from teams order by id limit 1
      `;
      if (!fixtureUser || !fixtureTeam) {
        throw new Error("The mirror fixture needs a seeded database (one user and one team).");
      }
      const stamp = Date.now().toString().slice(-7);
      const [fixtureCompany] = await tx<{ id: string }[]>`
        insert into companies (
          company_name, cr_number, br_number, incorporation_date,
          annual_return_basis_date, registered_office, company_secretary,
          assigned_owner_id, assigned_team_id
        ) values (
          ${`Forward 0086 rehearsal ${stamp}`}, ${`R${stamp}`}, ${`B${stamp}`},
          '2020-01-01', '2026-01-01', 'Rehearsal address',
          'Kossilon Corporate Services Limited', ${fixtureUser.id}, ${fixtureTeam.id}
        )
        returning id
      `;
      const [mirrorSubscription] = await tx<{ id: string; renewal_date: string }[]>`
        insert into service_subscriptions (company_id, service_type, fee, renewal_date)
        values (${fixtureCompany.id}, 'secretary', 2800, '2027-06-30')
        returning id, renewal_date::text as renewal_date
      `;
      const mirrorKey = `service-subscription-reminder:${mirrorSubscription.id}:${mirrorSubscription.renewal_date}:2_week:whatsapp:+85290000000`;
      await tx`
        insert into notification_outbox (
          company_id, channel, notification_type, idempotency_key, recipient,
          payload, status, attempt_count, max_attempts, next_attempt_at
        ) values (
          ${fixtureCompany.id}, 'whatsapp', 'service_subscription_reminder_2_week',
          ${mirrorKey}, '+85290000000',
          ${tx.json({ subscriptionId: mirrorSubscription.id, milestone: "2_week" })},
          'pending', 0, 5, now()
        )
      `;
      report(
        "mirror fixture seeded (synthetic subscription; outbox reminder with no legacy event)",
        true,
        `${mirrorSubscription.id} / 2_week`,
      );

      // Execute the guarded forward transaction body (no BEGIN/COMMIT of its own).
      await tx.unsafe(prepared.transactionBody);

      const [after] = await tx<{ count: number }[]>`
        select count(*)::int as count from schema_migrations
      `;
      report(
        "post-69 forward transaction records 0086",
        after.count === EXPECTED_PRODUCTION_LEDGER.length + 1,
        `${after.count} ledger rows (69 pinned + 0086)`,
      );
      const [objects] = await tx<
        {
          period_table: string | null;
          triggers: number;
          receipt_id: string | null;
          receipt_sha: string | null;
        }[]
      >`
        select to_regclass('service_subscription_reminder_periods')::text as period_table,
               (select count(*)::int from pg_trigger
                 where tgname in ('notification_outbox_service_subscription_period',
                                  'service_subscription_reminder_period_mirror')
                   and tgenabled = 'O') as triggers,
               (select id from schema_release_receipts order by executed_at desc limit 1) as receipt_id,
               (select payload_sha256 from schema_release_receipts order by executed_at desc limit 1) as receipt_sha
      `;
      report(
        "0086 objects created inside the transaction",
        objects.period_table !== null,
        objects.period_table ?? "null",
      );
      report("both triggers enabled", objects.triggers === 2, `${objects.triggers} enabled`);
      report(
        "receipt unchanged",
        objects.receipt_id === RELEASE_RECEIPT.id &&
          objects.receipt_sha === RELEASE_RECEIPT.payloadSha256,
        `${objects.receipt_id ?? "missing"}`,
      );

      // The forward gate must have exercised the mirror path end to end: the
      // fixture became a classified period and the mirror trigger added the one
      // legacy event row that was missing. The wrapper's own preservation checks
      // passed inside transactionBody, so this asserts the fixture was real.
      const [mirrored] = await tx<{ periods: number; events: number }[]>`
        select (select count(*)::int from service_subscription_reminder_periods
                 where subscription_id = ${mirrorSubscription.id}
                   and milestone = '2_week') as periods,
               (select count(*)::int from service_subscription_reminder_events
                 where subscription_id = ${mirrorSubscription.id}
                   and milestone = '2_week') as events
      `;
      report(
        "mirror checks exercised: classified period mirrored to one legacy event",
        mirrored.periods === 1 && mirrored.events === 1,
        `${mirrored.periods} period rows / ${mirrored.events} legacy rows`,
      );

      // These ON COMMIT DROP tables would be absent in the next operator session.
      await tx.unsafe(
        `drop table pg_temp.forward_0086_baseline, pg_temp.forward_0086_baseline_events, pg_temp.reminder_outbox_evidence`,
      );
      let refusal = "";
      try {
        await tx.unsafe(prepared.transactionBody);
      } catch (error) {
        refusal = error instanceof Error ? error.message : String(error);
      }
      report(
        "re-run refused for existing 0086 objects",
        refusal.includes("0086 objects already present"),
        refusal.split("\n")[0]?.slice(0, 110) ?? "",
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
    "rolled back: outbox and reminder-event counts unchanged",
    post.outboxRows === pre.outboxRows && post.reminderEventRows === pre.reminderEventRows,
    `${pre.outboxRows}/${pre.reminderEventRows} -> ${post.outboxRows}/${post.reminderEventRows}`,
  );
  report(
    "migration artifact pins the rehearsed SHA",
    prepared.manifest.migrationId === MIGRATION_ID &&
      prepared.manifest.migrationSha256 ===
        "ba2ce162be252b166ddc2fa92751f5cd9d4f04569f3f79e011e0ef32d0d6d072",
    prepared.manifest.migrationSha256,
  );
} catch (error) {
  console.error("REHEARSAL ERROR:", error instanceof Error ? error.message : error);
  failures += 1;
} finally {
  await sql.end();
}

console.log("");
if (failures === 0) {
  console.log(
    "RESULT: the post-69 guarded forward transaction is safe, and the rehearsal changed nothing.",
  );
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
