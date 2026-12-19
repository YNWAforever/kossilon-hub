// Offline preparation only. No database driver, credentials or provider calls.
// The generated artifact is a single guarded transaction for the paused
// production shadow. Applying it is a separate, explicitly authorized rollout.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  EXPECTED_PRODUCTION_LEDGER,
  MIGRATION_ID as ID86,
  sha256Normalized,
} from "./prepare-forward-migration-0086.ts";
import { ID as ID87 } from "./prepare-forward-migration-0087.ts";
import { ID as ID88 } from "./prepare-forward-migration-0088.ts";

const file = (path: string) => new URL("../" + path, import.meta.url);
export const ARTIFACT = "docs/releases/2026-12-18-forward-0089-0097-production.sql";
export const BODY_HASHES = Object.freeze({
  "0089_tenant_trust.sql": "944b89f8554ac58f08c9d161b3d21c17247e057a16aeae67a85b0e1cdd6229b5",
  "0090_guided_firm_migration.sql":
    "d762c4d15154b8835b78974a86ff876bfba5b786cdc801c47c8bffc5db8de5db",
  "0091_client_response_requests.sql":
    "a95b5d6e03ebbc4e1518d33c268101fcf4e07fa32c111bf9014b93e685e1a77a",
  "0092_pilot_scorecard.sql": "2ae398ad7bac4d10bc3129216ef52b0ee77fcee0673e8c4569e26871bc0eea62",
  "0093_pilot_activation_controls.sql":
    "7c42c449c7349c6102e773eacdff262a8e6f62ed28691fe983f0ac1f5964923d",
  "0094_pilot_live_email_readiness.sql":
    "61c07a588f0b2080dfa9ea8f0676744ab5ec952d9dd2e97c04b5b8e8f3ed8ef5",
  "0095_commercial_control_plane.sql":
    "e4cf37ae0a1eb3544975efd22482093658bdfb6ebc12f5fc93056d5fbbc30f6b",
  "0096_mock_checkout.sql": "70edda3b0f4137884b2b35b7bf77b2bf7e2df34d4310a046780f7d64ae4091d5",
  "0097_provider_checkout.sql": "be9c7826056065358c3ebb1ee3b2d554dc073a785a84ef5832f1d59aa18296b5",
} as const);
export const MIGRATION_IDS = Object.freeze(Object.keys(BODY_HASHES).sort());
export const BASE_LEDGER_COUNT = 72;
export const BASE_LEDGER_SHA256 =
  "842d810fce8322d81d42ae68a0466751aebaae020734178be67ad18431907498";
export const FINAL_LEDGER_COUNT = 81;
export const FINAL_LEDGER_SHA256 =
  "598a1bbcfa348d0ea41e1ede6ca7b2ddde8c523c9a1904f662a92789ce36683b";
export const NEW_TABLES = Object.freeze([
  "trust_workspace",
  "trust_recovery_receipts",
  "trust_tenant_events",
  "trust_review_resolutions",
  "portfolio_import_batches",
  "client_response_requests",
  "pilot_scorecard",
  "pilot_scorecard_audit",
  "pilot_activation_approvals",
  "pilot_email_simulations",
  "staff_identity_invitations",
  "pilot_live_email_approvals",
  "pilot_live_email_messages",
  "pilot_live_email_events",
  "pilot_live_email_suppressions",
  "commercial_subscriptions",
  "commercial_subscription_events",
  "commercial_invoices",
  "commercial_payment_records",
  "commercial_credit_notes",
  "commercial_collection_events",
  "commercial_usage_snapshots",
  "commercial_checkout_sessions",
  "commercial_checkout_receipts",
  "commercial_checkout_exceptions",
] as const);

export const BASE_LEDGER_IDS = Object.freeze(
  [...EXPECTED_PRODUCTION_LEDGER, ID86, ID87, ID88].sort(),
);
const BASE_LEDGER = [...BASE_LEDGER_IDS];
const FINAL_LEDGER = [...BASE_LEDGER, ...MIGRATION_IDS].sort();
if (
  BASE_LEDGER.length !== BASE_LEDGER_COUNT ||
  FINAL_LEDGER.length !== FINAL_LEDGER_COUNT ||
  sha256Normalized(BASE_LEDGER.join("\n")) !== BASE_LEDGER_SHA256 ||
  sha256Normalized(FINAL_LEDGER.join("\n")) !== FINAL_LEDGER_SHA256
) {
  throw new Error("Pinned 0089-0097 ledger boundary changed");
}

const target = `DO $target$
BEGIN
  IF current_database() <> 'neondb'
     OR current_setting('neon.project_id', true) IS DISTINCT FROM 'red-morning-00331124'
     OR coalesce(current_setting('kossilon.expected_branch', true), '') !~ '^br-[a-z0-9-]+$'
     OR current_setting('neon.branch_id', true) IS DISTINCT FROM current_setting('kossilon.expected_branch', true)
     OR current_setting('server_version_num')::int / 10000 <> 18
     OR current_schema() IS DISTINCT FROM 'public'
  THEN RAISE EXCEPTION '0089-0097: unexpected target or missing branch binding'; END IF;
END
$target$;`;

const admission = `DO $admission$
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('kossilon:schema-migrations'))
  THEN RAISE EXCEPTION '0089-0097: migration lock busy'; END IF;
  IF NOT has_schema_privilege(current_user, 'public', 'CREATE')
  THEN RAISE EXCEPTION '0089-0097: executing role cannot create in public'; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles r
      WHERE r.rolname::text=current_setting('kossilon.expected_app_role',true) AND r.rolcanlogin
        AND has_schema_privilege(r.oid,'public','USAGE')
        AND has_table_privilege(r.oid,'public.schema_migrations','SELECT')
        AND has_table_privilege(r.oid,'public.companies','SELECT')
        AND has_table_privilege(r.oid,'public.annual_return_cases','SELECT')
        AND has_table_privilege(r.oid,'public.staff_profiles','SELECT'))
  THEN RAISE EXCEPTION '0089-0097: missing or ineligible application role'; END IF;
END
$admission$;`;

const newTableSql = NEW_TABLES.map((name) => `'public.${name}'::regclass`).join(",");
const newTableNames = NEW_TABLES.map((name) => `('${name}')`).join(",");
const markerAndTriggers = `(SELECT count(*) FROM public.schema_release_receipts) = 1
     AND EXISTS (SELECT FROM public.schema_release_receipts WHERE id='kossilon-historical-release-20261002'
          AND payload_sha256='e685b365b785afada3745c60e4c9eb5b7de0153c5780be0b18e0122902d7b480')
     AND EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.notification_outbox'::regclass AND attname='dispatch_started_attempt'
          AND atttypid='integer'::regtype AND NOT attisdropped AND NOT attnotnull AND NOT atthasdef)
     AND EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.notification_outbox_dispatch_marker_idx')
          AND indrelid='public.notification_outbox'::regclass AND indisvalid AND indisready AND indisunique = false)
     AND NOT EXISTS (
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
     OR (SELECT count(*) FROM public.annual_return_cases) <> 3
     OR (SELECT count(*) FROM public.notification_outbox) <> 4
     OR EXISTS (SELECT FROM public.notification_outbox WHERE status <> 'cancelled'
          OR dispatch_started_attempt IS NOT NULL OR attempt_count <> 0 OR sent_at IS NOT NULL)`;

const protectedTables = [
  "companies",
  "company_contacts",
  "notification_outbox",
  "annual_return_cases",
  "service_subscriptions",
  "timeline_events",
  "users",
  "teams",
  "schema_release_receipts",
];
const snapshot = `encode(sha256(convert_to(jsonb_build_array(
    ${protectedTables.map((table) => `(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text COLLATE "C") FROM public.${table} t)`).join(",\n    ")}
  )::text, 'UTF8')), 'hex')`;
const ledgerCheck = (
  count: number,
  hash: string,
) => `(SELECT count(*) FROM public.schema_migrations) = ${count}
     AND (SELECT encode(sha256(convert_to(string_agg(id, E'\\n' ORDER BY id COLLATE "C"),'UTF8')), 'hex') FROM public.schema_migrations) = '${hash}'`;

const pre = `DO $pre$
BEGIN
  IF NOT (${ledgerCheck(BASE_LEDGER_COUNT, BASE_LEDGER_SHA256)})
  THEN RAISE EXCEPTION '0089-0097: incorrect starting ledger'; END IF;
  IF NOT (${markerAndTriggers})
  THEN RAISE EXCEPTION '0089-0097: receipt, dispatch marker or prior safeguards differ'; END IF;
  IF ${quiet}
  THEN RAISE EXCEPTION '0089-0097: paused pilot baseline changed'; END IF;
  IF EXISTS (SELECT FROM (VALUES ${newTableNames}) AS candidate(name)
        WHERE to_regclass('public.' || name) IS NOT NULL)
     OR to_regprocedure('public.protect_held_outbox()') IS NOT NULL
     OR EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.notification_outbox'::regclass AND t.tgname='protect_held_outbox')
  THEN RAISE EXCEPTION '0089-0097: target object already exists'; END IF;
  PERFORM set_config('kossilon.h4f_before', ${snapshot}, true);
END
$pre$;`;

const post = `DO $post$
DECLARE
  app oid := (SELECT oid FROM pg_roles WHERE rolname::text=current_setting('kossilon.expected_app_role',true) AND rolcanlogin);
  company_owner oid := (SELECT relowner FROM pg_class WHERE oid='public.companies'::regclass);
  table_name text;
  relation_owner oid;
  rows bigint;
  function_acl_count integer;
  provider_columns text;
BEGIN
  IF NOT (${ledgerCheck(FINAL_LEDGER_COUNT, FINAL_LEDGER_SHA256)})
  THEN RAISE EXCEPTION '0089-0097: final ledger mismatch'; END IF;
  IF NOT (${markerAndTriggers}) OR ${quiet} OR ${snapshot} IS DISTINCT FROM current_setting('kossilon.h4f_before', true)
  THEN RAISE EXCEPTION '0089-0097: protected data or prior safeguards changed'; END IF;
  IF (SELECT count(*) FROM pg_class WHERE oid IN (${newTableSql}) AND relkind='r' AND relpersistence='p') <> ${NEW_TABLES.length}
  THEN RAISE EXCEPTION '0089-0097: expected new tables missing'; END IF;
  IF (SELECT count(*) FROM pg_index i WHERE i.indrelid = ANY(ARRAY[${newTableSql}]) AND i.indisvalid AND i.indisready) <> 79
     OR EXISTS (SELECT FROM pg_index i WHERE i.indrelid = ANY(ARRAY[${newTableSql}]) AND NOT (i.indisvalid AND i.indisready))
  THEN RAISE EXCEPTION '0089-0097: unexpected new index layout'; END IF;
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid=to_regprocedure('public.protect_held_outbox()')
        AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog'])
  THEN RAISE EXCEPTION '0089-0097: held-outbox protection function differs'; END IF;
  SELECT count(*) INTO function_acl_count FROM pg_proc p,
    LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    WHERE p.oid=to_regprocedure('public.protect_held_outbox()') AND a.grantee=0;
  IF function_acl_count <> 0 OR NOT has_function_privilege(app, to_regprocedure('public.protect_held_outbox()'), 'EXECUTE')
  THEN RAISE EXCEPTION '0089-0097: protection function privileges differ'; END IF;
  IF NOT EXISTS (SELECT FROM pg_trigger t WHERE t.tgrelid='public.notification_outbox'::regclass
        AND t.tgname='protect_held_outbox' AND t.tgenabled='O' AND NOT t.tgisinternal
        AND t.tgfoid=to_regprocedure('public.protect_held_outbox()'))
  THEN RAISE EXCEPTION '0089-0097: held-outbox trigger missing'; END IF;
  SELECT string_agg(attname || ':' || format_type(atttypid,atttypmod) || ':' || attnotnull::text || ':' || coalesce(pg_get_expr(adbin,adrelid),'NONE'), '|' ORDER BY attname)
    INTO provider_columns
    FROM pg_attribute LEFT JOIN pg_attrdef ON adrelid=attrelid AND adnum=attnum
    WHERE attrelid='public.commercial_checkout_sessions'::regclass
      AND attname IN ('provider_mode','provider_session_id','provider_payment_id','provider_synced_at');
  IF provider_columns IS DISTINCT FROM 'provider_mode:text:true:''mock''::text|provider_payment_id:text:false:NONE|provider_session_id:text:false:NONE|provider_synced_at:timestamp with time zone:false:NONE'
     OR (SELECT count(*) FROM pg_attribute WHERE attrelid='public.commercial_checkout_receipts'::regclass AND attnum>0 AND NOT attisdropped
         AND attname IN ('provider_mode','verification_method') AND attnotnull
         AND pg_get_expr((SELECT adbin FROM pg_attrdef WHERE adrelid=attrelid AND adnum=attnum),attrelid) IN ('''mock''::text','''mock_simulation''::text')) <> 2
  THEN RAISE EXCEPTION '0089-0097: provider checkout columns differ'; END IF;
  FOREACH table_name IN ARRAY ARRAY[${NEW_TABLES.map((name) => `'${name}'`).join(",")}]
  LOOP
    EXECUTE format('SELECT count(*) FROM public.%I', table_name) INTO rows;
    IF rows <> 0 THEN RAISE EXCEPTION '0089-0097: new table is not empty'; END IF;
    SELECT relowner INTO relation_owner FROM pg_class WHERE oid=('public.' || table_name)::regclass;
    IF relation_owner <> company_owner OR NOT has_table_privilege(app, ('public.' || table_name)::regclass, 'SELECT')
    THEN RAISE EXCEPTION '0089-0097: new table owner or application access differs'; END IF;
    IF EXISTS (SELECT FROM pg_class c,
         LATERAL aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
         WHERE c.oid=('public.' || table_name)::regclass
           AND (a.grantee=0 OR a.is_grantable OR a.grantee NOT IN (c.relowner, app)))
    THEN RAISE EXCEPTION '0089-0097: unexpected new table privileges'; END IF;
  END LOOP;
END
$post$;`;

export function prepareForwardMigration0089to0097(raw: Partial<Record<string, string>> = {}) {
  const bodies = MIGRATION_IDS.map((id) => {
    const source = raw[id] ?? readFileSync(file("db/migrations/" + id), "utf8");
    if (sha256Normalized(source) !== BODY_HASHES[id])
      throw new Error("0089-0097 migration source digest changed: " + id);
    const normalized = source.replaceAll("\r\n", "\n").trimEnd();
    return { id, normalized };
  });
  const statements = [
    "SET LOCAL lock_timeout = '5s';",
    "SET LOCAL statement_timeout = '60s';",
    "SET LOCAL search_path = public, pg_temp;",
    target,
    admission,
    `LOCK TABLE ${protectedTables.map((table) => "public." + table).join(", ")} IN SHARE ROW EXCLUSIVE MODE;`,
    pre,
    ...bodies.flatMap(({ id, normalized }) => [
      normalized,
      `INSERT INTO public.schema_migrations(id) VALUES ('${id}');`,
    ]),
    post,
  ];
  if (statements.some((statement) => /^(begin|commit|rollback);/i.test(statement)))
    throw new Error("Unexpected transaction control statement inside package");
  const sql = ["BEGIN;", ...statements, "COMMIT;", ""].join("\n");
  return { sql, statements, sha256: sha256Normalized(sql) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const plan = prepareForwardMigration0089to0097();
  if (process.argv.includes("--write")) writeFileSync(file(ARTIFACT), plan.sql);
  if (readFileSync(file(ARTIFACT), "utf8") !== plan.sql) throw Error("Stale 0089-0097 artifact");
  if (process.argv.includes("--statements")) process.stdout.write(JSON.stringify(plan.statements));
  else
    console.log(
      `0089-0097 verified. Package ${plan.sha256}, ${plan.statements.length} statements.`,
    );
}
