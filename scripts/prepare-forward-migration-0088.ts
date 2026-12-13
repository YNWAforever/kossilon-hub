// Offline only. No database driver or environment-supplied SQL is used here.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_PRODUCTION_LEDGER,
  MIGRATION_ID,
  RELEASE_RECEIPT,
  sha256Normalized,
} from "./prepare-forward-migration-0086.ts";
import { ID as PAUSE_ID } from "./prepare-forward-migration-0087.ts";

export const ID = "0088_portfolio_follow_ups.sql";
export const BODY = "f2e23d19a5b2b93ba47a91f8d0d29579d612131e1ec5238cd16c6f6ee1dd09aa";
export const ARTIFACT = "docs/releases/2026-12-14-forward-0088-historical.sql";
const file = (path: string) => new URL("../" + path, import.meta.url);
const before = [...EXPECTED_PRODUCTION_LEDGER, MIGRATION_ID, PAUSE_ID].sort();
const ledger = (ids: string[]) => `(SELECT count(*) FROM public.schema_migrations) <> ${ids.length}
     OR (SELECT encode(sha256(convert_to(string_agg(id, E'\\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex')
         FROM public.schema_migrations) IS DISTINCT FROM '${sha256Normalized(ids.join("\n"))}'`;

// Independently bind both values before execution. Do not derive either from
// the migration connection. Never bake a production branch or role into the file.
const target = `DO $target$
BEGIN
  IF current_database() <> 'neondb'
     OR current_setting('neon.project_id', true) IS DISTINCT FROM 'red-morning-00331124'
     OR coalesce(current_setting('kossilon.expected_branch', true), '') !~ '^br-[a-z0-9-]+$'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM current_setting('kossilon.expected_branch', true)
     OR current_setting('server_version_num')::int / 10000 <> 18
     OR current_schema() IS DISTINCT FROM 'public'
  THEN RAISE EXCEPTION '0088: unexpected target or missing branch binding'; END IF;
END
$target$;`;

const lock = `DO $admission$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0088: migration lock busy'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles r
      WHERE r.rolname::text=current_setting('kossilon.expected_app_role',true) AND r.rolcanlogin
        AND has_schema_privilege(r.oid,'public','USAGE')
        AND has_table_privilege(r.oid,'public.schema_migrations','SELECT')
        AND has_table_privilege(r.oid,'public.companies','SELECT')
        AND has_table_privilege(r.oid,'public.annual_return_cases','SELECT')
        AND has_table_privilege(r.oid,'public.staff_profiles','SELECT'))
  THEN RAISE EXCEPTION '0088: missing or ineligible application role'; END IF;
END
$admission$;`;

const lineage = `(SELECT array_agg(attname::text ORDER BY attnum) FROM pg_attribute
        WHERE attrelid='public.schema_migrations'::regclass AND attnum>0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id','applied_at']
     OR (SELECT count(*) FROM public.schema_release_receipts) <> 1
     OR NOT EXISTS (SELECT FROM public.schema_release_receipts WHERE id='${RELEASE_RECEIPT.id}'
          AND payload_sha256='${RELEASE_RECEIPT.payloadSha256}')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.service_subscription_reminder_period_uidx')
          AND indrelid='public.service_subscription_reminder_events'::regclass AND indisunique AND indisvalid AND indisready)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_activation_id'
          AND atttypid='uuid'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     OR NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.companies'::regclass AND attname='reminder_revision'
          AND atttypid='bigint'::regtype AND NOT attisdropped AND attnotnull AND atthasdef)
     OR to_regprocedure('public.cancel_unstarted_company_reminders(uuid)') IS NULL
     OR EXISTS (
       SELECT FROM (VALUES
         ('public.notification_outbox','notification_outbox_service_subscription_period',5,'public.record_service_subscription_reminder_period()'),
         ('public.service_subscription_reminder_periods','service_subscription_reminder_period_mirror',5,'public.mirror_service_subscription_reminder_event()'),
         ('public.companies','guard_company_reminders',19,'public.guard_company_reminders()'),
         ('public.company_contacts','pause_after_primary_change',29,'public.pause_after_primary_change()')
       ) required(rel,name,kind,fn)
       WHERE NOT EXISTS (SELECT FROM pg_trigger t
         WHERE t.tgrelid=to_regclass(required.rel) AND t.tgname=required.name AND t.tgtype=required.kind
           AND t.tgenabled='O' AND NOT t.tgisinternal AND t.tgfoid=to_regprocedure(required.fn))
     )`;

const quiet = `(SELECT count(*) FROM public.companies) <> 3
     OR EXISTS (SELECT FROM public.companies WHERE reminder_activation_id IS NOT NULL OR reminder_revision IS DISTINCT FROM 0)
     OR EXISTS (SELECT FROM public.company_contacts)
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status IN ('pending','processing')
          OR dispatch_started_attempt IS NOT NULL OR (status='failed' AND attempt_count<max_attempts)
          OR (channel='email' AND status='sent'))`;

// These are small pilot tables. No row material or customer fingerprints
// leave the transaction. The original ledger timestamps are protected too.
const protectedTables = [
  "companies",
  "company_contacts",
  "notification_outbox",
  "annual_return_cases",
  "service_subscriptions",
  "timeline_events",
  "annual_return_reminder_events",
  "service_subscription_reminder_periods",
  "schema_release_receipts",
  "schema_migrations",
];
const snapshot = `encode(sha256(convert_to(jsonb_build_array(
    ${protectedTables.map((table) => `(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.${table} t${table === "schema_migrations" ? ` WHERE id<>'${ID}'` : ""})`).join(",\n    ")}
  )::text, 'UTF8')), 'hex')`;

const pre = `DO $pre$
BEGIN
  IF ${ledger(before)} OR ${lineage}
  THEN RAISE EXCEPTION '0088: incorrect ledger, receipt or prior safeguards'; END IF;
  IF to_regclass('public.portfolio_follow_up_events') IS NOT NULL
     OR to_regtype('public.portfolio_follow_up_events') IS NOT NULL
  THEN RAISE EXCEPTION '0088: follow-up object already exists'; END IF;
  IF ${quiet}
  THEN RAISE EXCEPTION '0088: paused pilot baseline changed'; END IF;
  PERFORM set_config('kossilon.before_0088', ${snapshot}, true);
END
$pre$;`;

const post = `DO $post$
DECLARE
  events oid := 'public.portfolio_follow_up_events'::regclass;
  app oid := (SELECT oid FROM pg_roles WHERE rolname::text=current_setting('kossilon.expected_app_role',true) AND rolcanlogin);
BEGIN
  IF ${ledger([...before, ID])} OR ${lineage}
  THEN RAISE EXCEPTION '0088: final ledger, receipt or prior safeguards changed'; END IF;
  IF ${quiet} OR ${snapshot} IS DISTINCT FROM current_setting('kossilon.before_0088',true)
  THEN RAISE EXCEPTION '0088: protected rows changed'; END IF;
  IF EXISTS (SELECT FROM public.portfolio_follow_up_events)
     OR (SELECT array_agg(attname::text||':'||format_type(atttypid,atttypmod)||CASE WHEN attnotnull THEN '!' ELSE '?' END ORDER BY attnum)
         FROM pg_attribute WHERE attrelid=events AND attnum>0 AND NOT attisdropped)
       IS DISTINCT FROM ARRAY['id:uuid!','team_id:uuid!','company_id:uuid!','subject_kind:text!','subject_id:uuid!',
        'renewal_date:date?','revision:integer!','actor_id:uuid!','assignee_id:uuid!','action:text!','status:text!',
        'due_date:date!','pending:boolean!','requested_by:uuid?','note:text?','created_at:timestamp with time zone!']
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid=events AND contype='c' AND convalidated) <> 10
     OR (SELECT count(*) FROM pg_constraint WHERE conrelid=events AND contype='f' AND convalidated) <> 5
     OR NOT EXISTS (SELECT FROM pg_index WHERE indrelid=events AND indisprimary AND indisvalid AND indisready AND indkey::text='1')
     OR NOT EXISTS (SELECT FROM pg_index WHERE indrelid=events AND indisunique AND indnullsnotdistinct
          AND indisvalid AND indisready AND indpred IS NULL AND indkey::text='3 2 4 5 6 7')
     OR EXISTS (SELECT FROM pg_trigger WHERE tgrelid=events AND NOT tgisinternal)
  THEN RAISE EXCEPTION '0088: unexpected event table or revision constraints'; END IF;
  IF app IS NULL OR NOT has_table_privilege(app,events,'SELECT') OR NOT has_table_privilege(app,events,'INSERT')
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid=events AND relkind='r' AND NOT relrowsecurity
       AND relowner=(SELECT relowner FROM pg_class WHERE oid='public.companies'::regclass))
     OR EXISTS (SELECT FROM pg_class c CROSS JOIN LATERAL aclexplode(coalesce(c.relacl,acldefault('r',c.relowner))) a
       WHERE c.oid=events AND a.grantee<>c.relowner AND
         (a.grantee<>app OR a.privilege_type NOT IN ('SELECT','INSERT') OR a.is_grantable))
  THEN RAISE EXCEPTION '0088: unexpected owner or privileges'; END IF;
END
$post$;`;

export function prepare0088(raw = readFileSync(file("db/migrations/" + ID), "utf8")) {
  if (sha256Normalized(raw) !== BODY) throw new Error("0088 source digest changed");
  const body = raw
    .replaceAll("\r\n", "\n")
    .trimEnd()
    .split(
      /\n(?=create table portfolio_follow_up_events|revoke all on portfolio_follow_up_events)/,
    );
  if (body.length !== 3) throw new Error("Unexpected 0088 statement boundaries");
  const statements = [
    "SET LOCAL lock_timeout = '5s';",
    "SET LOCAL statement_timeout = '30s';",
    "SET LOCAL search_path = public, pg_temp;",
    target,
    lock,
    "LOCK TABLE public.teams, public.users, public.companies IN SHARE ROW EXCLUSIVE MODE;",
    `LOCK TABLE ${protectedTables
      .filter((t) => t !== "companies")
      .map((t) => "public." + t)
      .join(", ")} IN SHARE MODE;`,
    pre,
    ...body,
    `INSERT INTO public.schema_migrations(id) VALUES ('${ID}');`,
    post,
  ];
  const sql = ["BEGIN;", ...statements, "COMMIT;", ""].join("\n");
  return { sql, statements, sha256: sha256Normalized(sql) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = prepare0088();
  if (process.argv.includes("--write")) writeFileSync(file(ARTIFACT), plan.sql);
  if (readFileSync(file(ARTIFACT), "utf8") !== plan.sql) throw Error("Stale 0088 artifact");
  if (process.argv.includes("--statements")) process.stdout.write(JSON.stringify(plan.statements));
  else
    console.log(
      `0088 verified. Package ${plan.sha256}, source ${BODY}, ${plan.statements.length} statements.`,
    );
}
