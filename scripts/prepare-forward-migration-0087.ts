// Offline only. The operator supplies the target branch independently of the
// SQL connection. Never infer the intended target from the connected session.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_PRODUCTION_LEDGER,
  MIGRATION_ID,
  RELEASE_RECEIPT,
  sha256Normalized,
} from "./prepare-forward-migration-0086.ts";

export const ID = "0087_company_reminder_activation.sql";
export const BODY = "22bb43fc4e30dee6adbe7f773f37730b78dd97d71a4fcbfa7c5357cf09c9e8bb";
export const ARTIFACT = "docs/releases/2026-12-13-forward-0087-historical.sql";
const file = (path: string) => new URL("../" + path, import.meta.url);
const before = [...EXPECTED_PRODUCTION_LEDGER, MIGRATION_ID];
const ledger = (ids: string[]) => `(SELECT count(*) FROM schema_migrations) <> ${ids.length}
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\\n' ORDER BY id COLLATE "C"), 'UTF8')), 'hex')
         FROM schema_migrations) IS DISTINCT FROM '${sha256Normalized(ids.join("\n"))}'`;

const identity = `DO $target$
BEGIN
  IF current_database() <> 'neondb'
     OR current_setting('neon.project_id', true) IS DISTINCT FROM 'red-morning-00331124'
     OR coalesce(current_setting('kossilon.expected_branch', true), '') !~ '^br-[a-z0-9-]+$'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM current_setting('kossilon.expected_branch', true)
  THEN RAISE EXCEPTION '0087: unexpected target or missing explicit branch binding'; END IF;
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0087: another migration is active'; END IF;
END
$target$;`;

// Keep row fingerprints inside the transaction. No addresses, IDs, message
// contents or hashes of client data are returned to the operator.
const queue = `(SELECT md5(string_agg(to_jsonb(o)::text, E'\\n' ORDER BY o.id)) FROM notification_outbox o)`;
const quiet = `EXISTS (SELECT FROM company_contacts)
     OR (SELECT count(*) FROM companies) <> 3
     OR (SELECT count(*) FROM notification_outbox) <> 4
     OR EXISTS (SELECT FROM notification_outbox WHERE dispatch_started_attempt IS NOT NULL
                OR status IN ('pending','processing') OR (status='failed' AND attempt_count<max_attempts))`;
const lineage = `(SELECT count(*) FROM schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM schema_release_receipts WHERE id='${RELEASE_RECEIPT.id}'
                    AND payload_sha256='${RELEASE_RECEIPT.payloadSha256}')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
                    AND indrelid='service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='notification_outbox'::regclass
                    AND tgname='notification_outbox_service_subscription_period' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='record_service_subscription_reminder_period()'::regprocedure)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='service_subscription_reminder_periods'::regclass
                    AND tgname='service_subscription_reminder_period_mirror' AND tgtype=5 AND tgenabled='O'
                    AND tgfoid='mirror_service_subscription_reminder_event()'::regprocedure)`;

const pre = `DO $pre$
BEGIN
  IF (SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
      WHERE attrelid='schema_migrations'::regclass AND attnum>0 AND NOT attisdropped)
      IS DISTINCT FROM ARRAY['id','applied_at'] OR ${ledger(before)}
     OR ${lineage}
  THEN RAISE EXCEPTION '0087: historical ledger, receipt or 0086 objects differ'; END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND NOT attisdropped
             AND attname IN ('reminder_activation_id','reminder_revision'))
     OR EXISTS (SELECT FROM pg_proc WHERE pronamespace='public'::regnamespace
                AND proname IN ('cancel_unstarted_company_reminders','guard_company_reminders','pause_after_primary_change'))
     OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid IN ('companies'::regclass,'company_contacts'::regclass)
                AND tgname IN ('guard_company_reminders','pause_after_primary_change'))
  THEN RAISE EXCEPTION '0087: unexpected pre-existing objects'; END IF;
  IF ${quiet}
  THEN RAISE EXCEPTION '0087: contacts, portfolio or outbox differ from the paused pilot'; END IF;
  PERFORM set_config('kossilon.queue_before', ${queue}, true);
END
$pre$;`;

const post = `DO $post$
BEGIN
  IF ${ledger([...before, ID])}
     OR ${lineage}
  THEN RAISE EXCEPTION '0087: ledger or renewal history check failed'; END IF;
  IF ${quiet}
     OR ${queue} IS DISTINCT FROM current_setting('kossilon.queue_before')
     OR EXISTS (SELECT FROM companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
  THEN RAISE EXCEPTION '0087: pause or outbox invariant failed'; END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND attname='reminder_activation_id'
                 AND atttypid='uuid'::regtype AND NOT attnotnull AND NOT atthasdef AND NOT attisdropped)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='companies'::regclass AND attname='reminder_revision'
                 AND atttypid='bigint'::regtype AND attnotnull AND atthasdef AND NOT attisdropped)
     OR to_regprocedure('public.cancel_unstarted_company_reminders(uuid)') IS NULL
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='companies'::regclass AND tgenabled='O'
                 AND tgname='guard_company_reminders' AND tgtype=19 AND tgfoid='guard_company_reminders()'::regprocedure)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='company_contacts'::regclass AND tgenabled='O'
                 AND tgname='pause_after_primary_change' AND tgtype=29 AND tgfoid='pause_after_primary_change()'::regprocedure)
  THEN RAISE EXCEPTION '0087: missing or disabled pause controls'; END IF;
END
$post$;`;

export function prepare0087(raw = readFileSync(file("db/migrations/" + ID), "utf8")) {
  if (sha256Normalized(raw) !== BODY) throw new Error("0087 source digest changed");
  // Explicit boundaries in this frozen file preserve every dollar-quoted
  // function as a single statement for transaction APIs.
  const body = raw
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split(
      /\n(?=alter table companies|-- Only scheduled customer|select cancel_unstarted_company_reminders|create function guard_company_reminders|create trigger guard_company_reminders|-- All contact write paths|create trigger pause_after_primary_change)/,
    );
  if (body.length !== 8) throw new Error("Unexpected 0087 statement boundaries");
  const statements = [
    "SET LOCAL lock_timeout = '5s';",
    "SET LOCAL statement_timeout = '30s';",
    "SET LOCAL search_path = public, pg_temp;",
    identity,
    "LOCK TABLE schema_migrations, schema_release_receipts, companies, company_contacts, notification_outbox IN SHARE ROW EXCLUSIVE MODE;",
    pre,
    ...body,
    `INSERT INTO schema_migrations(id) VALUES ('${ID}');`,
    post,
  ];
  const sql = ["BEGIN;", ...statements, "COMMIT;", ""].join("\n");
  return { sql, statements, sha256: sha256Normalized(sql) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = prepare0087();
  if (process.argv.includes("--write")) writeFileSync(file(ARTIFACT), plan.sql);
  if (readFileSync(file(ARTIFACT), "utf8") !== plan.sql) throw new Error("Stale 0087 artifact");
  if (process.argv.includes("--statements")) process.stdout.write(JSON.stringify(plan.statements));
  else
    console.log(
      `0087 verified. Package ${plan.sha256}, source ${BODY}, ${plan.statements.length} statements.`,
    );
}
