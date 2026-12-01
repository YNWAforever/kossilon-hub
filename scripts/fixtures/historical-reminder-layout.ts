import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { EXPECTED_PRODUCTION_LEDGER, RELEASE_RECEIPT } from "../prepare-forward-migration-0086.ts";

/** Construct the observed pre-0086 ledger and event layout in a disposable fixture. */
export async function installHistoricalReminderFixture(tx: postgres.TransactionSql) {
  const manifest = JSON.parse(
    readFileSync(
      new URL(
        "../../docs/audit-remediation/releases/2026-10-02-historical-release-manifest.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  await tx`drop trigger if exists notification_outbox_service_subscription_period on notification_outbox`;
  await tx`drop table if exists service_subscription_reminder_periods`;
  await tx`drop function if exists record_service_subscription_reminder_period()`;
  await tx`drop function if exists mirror_service_subscription_reminder_event()`;
  await tx`alter table service_subscription_reminder_events
    drop constraint if exists service_subscription_reminder_eve_subscription_id_milestone_key,
    add column if not exists renewal_date date`;
  await tx`create unique index if not exists service_subscription_reminder_period_uidx
    on service_subscription_reminder_events (subscription_id, renewal_date, milestone)
    where renewal_date is not null`;
  await tx`delete from schema_migrations`;
  await tx`insert into schema_migrations ${tx(EXPECTED_PRODUCTION_LEDGER.map((id) => ({ id })))}`;
  await tx`create table if not exists schema_release_receipts (
    id text primary key, payload_sha256 text not null check(length(payload_sha256) = 64),
    manifest jsonb not null, executed_at timestamptz not null default now()
  )`;
  await tx`insert into schema_release_receipts (id, payload_sha256, manifest)
    values (${RELEASE_RECEIPT.id}, ${RELEASE_RECEIPT.payloadSha256}, ${tx.json(manifest)})
    on conflict (id) do nothing`;
}

// The forward rehearsal rolls this fixture back. CI also installs it in its own
// dedicated service to exercise application transactions from separate connections.
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const url = new URL(process.env.REHEARSAL_DATABASE_URL ?? "");
  if (
    process.env.GITHUB_ACTIONS !== "true" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.pathname !== "/historical_test"
  ) {
    throw new Error(
      "The persistent fixture requires the dedicated local CI historical_test database.",
    );
  }
  const sql = postgres(url.href, { max: 1, ssl: false });
  try {
    await sql.begin(async (tx) => {
      const [target] =
        await tx`select current_database() as name, current_setting('server_version_num')::int as version`;
      if (target.name !== "historical_test" || Math.floor(target.version / 10000) !== 18) {
        throw new Error("Expected the PostgreSQL 18 historical_test fixture.");
      }
      await installHistoricalReminderFixture(tx);
    });
  } finally {
    await sql.end();
  }
}
