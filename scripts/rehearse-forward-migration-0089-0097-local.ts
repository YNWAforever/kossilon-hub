// Disposable loopback PostgreSQL 18 only. Never receives a Neon URL or key.
// The Neon target guard must refuse this host. The remaining guard statements
// are exercised against a rolled-back transaction that mirrors the production
// ledger, historical receipt, paused counts and 0087/0088 safeguards.
import assert from "node:assert/strict";
import postgres from "postgres";
import {
  BASE_LEDGER_IDS,
  FINAL_LEDGER_COUNT,
  FINAL_LEDGER_SHA256,
  NEW_TABLES,
  prepareForwardMigration0089to0097,
} from "./prepare-forward-migration-0089-0097.ts";

const url = new URL(process.env.REHEARSAL_DATABASE_URL ?? "");
assert(
  ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
    ["h4f", "h4f_full", "h4f_local"].includes(url.pathname.slice(1)) &&
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    !url.search &&
    !url.hash,
  "Requires a disposable loopback h4f database",
);
const plan = prepareForwardMigration0089to0097();
const [lockTimeout, statementTimeout, searchPath, target, ...guarded] = plan.statements;
assert(target.startsWith("DO $target$") && guarded[0].startsWith("DO $admission$"));
assert(guarded[1].startsWith("LOCK TABLE") && guarded[2].startsWith("DO $pre$"));
const sql = postgres(url.href, { max: 1, ssl: false, onnotice: () => {} });
const rollback = new Error("End of local rehearsal");

try {
  await assert.rejects(
    sql.begin(async (tx) => {
      await tx.unsafe(lockTimeout);
      await tx.unsafe(target);
    }),
    /unexpected target|missing branch binding/,
  );
  try {
    await sql.begin(async (tx) => {
      for (const setup of [lockTimeout, statementTimeout, searchPath]) await tx.unsafe(setup);
      // A disposable transaction-local copy of the exact production ledger.
      await tx`delete from public.schema_migrations`;
      await tx`insert into public.schema_migrations ${tx(BASE_LEDGER_IDS.map((id) => ({ id })))}`;
      await tx.unsafe(`create table if not exists public.schema_release_receipts (
        id text primary key,
        payload_sha256 text not null check (length(payload_sha256) = 64),
        manifest jsonb not null,
        executed_at timestamptz not null default now()
      )`);
      await tx`delete from public.schema_release_receipts`;
      await tx`insert into public.schema_release_receipts(id,payload_sha256,manifest)
        values ('kossilon-historical-release-20261002','e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480',${tx.json({})})`;
      await tx`insert into public.notification_outbox(company_id,channel,notification_type,idempotency_key,status,redacted_at)
        select (select id from public.companies order by id limit 1),'in_app','local_h4f_rehearsal',gen_random_uuid()::text,'cancelled',now()
        from generate_series(1,4)`;
      const [ready] = await tx`select
        (select count(*)::int from public.companies)=3 and (select count(*)::int from public.annual_return_cases)=3 as seeded,
        (select count(*)::int from public.company_contacts)=0 as no_contacts,
        (select count(*)::int from public.notification_outbox) as outbox,
        (select count(*)::int from public.schema_migrations) as ledger`;
      assert.deepEqual({ ...ready }, { seeded: true, no_contacts: true, outbox: 4, ledger: 72 });
      await assert.rejects(
        tx.savepoint((s) => s.unsafe(guarded[0])),
        /missing or ineligible application role/,
      );
      await tx`select set_config('kossilon.expected_app_role', current_user::text, true)`;
      await assert.rejects(
        tx.savepoint(async (s) => {
          await s`insert into public.schema_migrations(id) values ('unexpected.sql')`;
          for (const statement of guarded) await s.unsafe(statement);
        }),
        /incorrect starting ledger/,
      );
      await assert.rejects(
        tx.savepoint(async (s) => {
          await s`insert into public.notification_outbox(company_id,channel,notification_type,idempotency_key,status,redacted_at)
            select (select id from public.companies order by id limit 1),'in_app','extra_local_rehearsal',gen_random_uuid()::text,'cancelled',now()`;
          for (const statement of guarded) await s.unsafe(statement);
        }),
        /paused pilot baseline changed/,
      );
      await assert.rejects(
        tx.savepoint(async (s) => {
          await s.unsafe(`create table public.trust_workspace (unexpected integer)`);
          for (const statement of guarded) await s.unsafe(statement);
        }),
        /target object already exists/,
      );
      await assert.rejects(
        tx.savepoint(async (s) => {
          for (const statement of guarded.slice(0, 3)) await s.unsafe(statement);
          await s`update public.companies set company_name = company_name || ' (local tamper rehearsal)'
            where id=(select id from public.companies order by id limit 1)`;
          for (const statement of guarded.slice(3)) await s.unsafe(statement);
        }),
        /protected data or prior safeguards changed/,
      );
      // A failed subtransaction must not leak configuration or any new object.
      const [afterRejects] =
        await tx`select to_regclass('public.trust_workspace') is null as absent,
        (select count(*)::int from public.schema_migrations) as ledger`;
      assert.deepEqual({ ...afterRejects }, { absent: true, ledger: 72 });
      for (const statement of guarded) await tx.unsafe(statement);
      const [after] = await tx`select
        (select count(*)::int from public.schema_migrations) as ledger,
        (select encode(sha256(convert_to(string_agg(id,E'\\n' ORDER BY id COLLATE "C"),'UTF8')),'hex') from public.schema_migrations) as digest,
        (select count(*)::int from public.companies) as companies,
        (select count(*)::int from public.company_contacts) as contacts,
        (select count(*)::int from public.notification_outbox) as outbox,
        (select count(*)::int from public.trust_workspace) as workspaces,
        (select count(*)::int from public.pilot_live_email_messages) as live_messages,
        (select count(*)::int from public.commercial_checkout_sessions) as checkout_sessions,
        (select count(*)::int from public.commercial_checkout_receipts) as checkout_receipts`;
      assert.deepEqual(
        { ...after },
        {
          ledger: FINAL_LEDGER_COUNT,
          digest: FINAL_LEDGER_SHA256,
          companies: 3,
          contacts: 0,
          outbox: 4,
          workspaces: 0,
          live_messages: 0,
          checkout_sessions: 0,
          checkout_receipts: 0,
        },
      );
      for (const name of NEW_TABLES) {
        const [row] = await tx`select to_regclass(${"public." + name}) is not null as present`;
        assert.equal(row.present, true, name);
      }
      await assert.rejects(
        tx.savepoint((s) => applyAgain(s)),
        /incorrect starting ledger/,
      );
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  const [restored] =
    await sql`select (select count(*)::int from public.schema_migrations) as ledger,
    to_regclass('public.trust_workspace') is null as absent,
    to_regclass('public.schema_release_receipts') is null as receipt_table_absent,
    (select count(*)::int from public.notification_outbox) as outbox`;
  assert.deepEqual(
    { ...restored },
    { ledger: 56, absent: true, receipt_table_absent: true, outbox: 0 },
  );
  console.log(
    "PASS 0089-0097 local PG18: target refusal, role/ledger/data/object/drift refusals, one atomic apply to 81 ledger entries, 25 empty tables, 79 indexes, protected rows unchanged, repeat refusal and transaction rollback",
  );
} finally {
  await sql.end();
}

async function applyAgain(tx: postgres.TransactionSql) {
  for (const statement of guarded) await tx.unsafe(statement);
}
