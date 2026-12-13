// Disposable PostgreSQL 18 only. The Neon identity statement must refuse
// this target. Test the remaining SQL under the local fixture checks below.
// The exact unmodified package must also be exercised on an isolated Neon child.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import postgres from "postgres";
import { installHistoricalReminderFixture } from "./fixtures/historical-reminder-layout.ts";
import { prepareForwardMigration0086 } from "./prepare-forward-migration-0086.ts";
import { ID as PAUSE_ID, prepare0087 } from "./prepare-forward-migration-0087.ts";
import { ARTIFACT, ID, prepare0088 } from "./prepare-forward-migration-0088.ts";
import { readSchemaCatalog } from "../src/features/operations/schema-catalog.ts";
import { operationalMigrations, schemaHealthOf } from "../src/features/operations/schema-health.ts";

const url = new URL(process.env.REHEARSAL_DATABASE_URL ?? "");
assert(
  ["localhost", "127.0.0.1"].includes(url.hostname) &&
    url.pathname === "/historical_test" &&
    ["postgres:", "postgresql:"].includes(url.protocol) &&
    !url.search &&
    !url.hash,
  "Requires a disposable localhost historical_test database",
);
const pkg = prepare0088();
assert.equal(pkg.sql, readFileSync(new URL("../" + ARTIFACT, import.meta.url), "utf8"));
const [lockTimeout, statementTimeout, searchPath, target, ...guarded] = pkg.statements;
assert(target.startsWith("DO $target$") && guarded[0].startsWith("DO $admission$"));
const sql = postgres(url.href, { max: 1, ssl: false, onnotice: () => {} });
const rollback = new Error("End of local rehearsal");

async function verify(tx: postgres.TransactionSql, installed: boolean) {
  const { ledger, facts, releaseReceipt } = await readSchemaCatalog(tx);
  assert.equal(ledger.applied.length, installed ? 72 : 71);
  assert.equal(ledger.applied.includes(ID), installed);
  assert.equal(
    schemaHealthOf({ expected: operationalMigrations(ledger), ledger, releaseReceipt }).state,
    "current",
  );
  assert(facts.length > 0 && facts.every((x) => x.present));
  const [row] =
    await tx`select to_regclass('public.portfolio_follow_up_events') is not null as present`;
  assert.equal(row.present, installed);
}
try {
  const [db] =
    await sql`select current_database() as db,current_setting('server_version_num')::int/10000 as major,
    current_setting('neon.branch_id',true) as branch, current_setting('neon.project_id',true) as project,
    (select count(*)::int from companies where data_origin='fixture') as fixtures,
    (select count(*)::int from companies) as companies,
    (select count(*)::int from company_contacts) as contacts,
    (select count(*)::int from notification_outbox) as messages,
    (select count(*)::int from schema_migrations) as ledger`;
  assert.deepEqual(
    { ...db },
    {
      db: "historical_test",
      major: 18,
      branch: null,
      project: null,
      fixtures: 3,
      companies: 3,
      contacts: 0,
      messages: 0,
      ledger: 54,
    },
  );
  try {
    await sql.begin(async (tx) => {
      for (const s of [lockTimeout, statementTimeout, searchPath]) await tx.unsafe(s);
      await assert.rejects(
        tx.savepoint((t) => t.unsafe(target)),
        /unexpected target/,
      );
      await installHistoricalReminderFixture(tx);
      await tx.unsafe(prepareForwardMigration0086().transactionBody);
      prepare0087(); // Validate the prior canonical migration digest before using the local fixture.
      await tx.unsafe(
        readFileSync(new URL("../db/migrations/" + PAUSE_ID, import.meta.url), "utf8"),
      );
      await tx`insert into schema_migrations(id) values (${PAUSE_ID})`;
      // Already-settled, redacted in-app fixtures. No recipient or dispatch.
      await tx`insert into notification_outbox(company_id,channel,notification_type,idempotency_key,status,redacted_at)
       select (select id from companies order by id limit 1),'in_app','local_rehearsal',gen_random_uuid()::text,'cancelled',now()
       from generate_series(1,4)`;
      await verify(tx, false);
      await assert.rejects(
        tx.savepoint((t) => t.unsafe(guarded[0])),
        /ineligible application role/,
      );
      await tx`select set_config('kossilon.expected_app_role', current_user::text,true)`;
      const apply = async (t: postgres.TransactionSql, corrupt = false) => {
        for (const s of guarded) {
          if (corrupt && s.startsWith("DO $post$"))
            await t`select set_config('kossilon.before_0088','tampered',true)`;
          await t.unsafe(s);
        }
      };
      await assert.rejects(
        tx.savepoint(async (t) => {
          await t`insert into schema_migrations(id) values ('unexpected.sql')`;
          await apply(t);
        }),
        /incorrect ledger/,
      );
      await assert.rejects(
        tx.savepoint(async (t) => {
          await t`insert into notification_outbox(company_id,channel,notification_type,idempotency_key,status,redacted_at)
         select id,'in_app','extra_rehearsal',gen_random_uuid()::text,'cancelled',now() from companies limit 1`;
          await apply(t);
        }),
        /paused pilot baseline changed/,
      );
      await assert.rejects(
        tx.savepoint(async (t) => {
          await t`create table public.portfolio_follow_up_events (unexpected int)`;
          await apply(t);
        }),
        /object already exists/,
      );
      await assert.rejects(
        tx.savepoint((t) => apply(t, true)),
        /protected rows changed/,
      );
      await verify(tx, false);
      await apply(tx);
      await verify(tx, true);
      await assert.rejects(
        tx.savepoint((t) => apply(t)),
        /incorrect ledger/,
      );
      await verify(tx, true);
      throw rollback;
    });
  } catch (error) {
    if (error !== rollback) throw error;
  }
  const [after] = await sql`select (select count(*)::int from schema_migrations) as ledger,
   to_regclass('public.portfolio_follow_up_events') is null as absent,
   (select count(*)::int from notification_outbox) as messages`;
  assert.deepEqual({ ...after }, { ledger: 54, absent: true, messages: 0 });
  console.log(
    "PASS 0088 local PG18 historical ledger, access, drift, conflicts, postcondition rollback, application compatibility, repeat refusal and fixture cleanup",
  );
} finally {
  await sql.end();
}
