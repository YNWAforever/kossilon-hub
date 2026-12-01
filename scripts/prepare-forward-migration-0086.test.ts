import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ARTIFACT_PATH,
  EXPECTED_PRODUCTION_LEDGER,
  HISTORICAL_LEDGER,
  HISTORICAL_TRANSFORMATIONS,
  MIGRATION_ID,
  RECEIPTED_FORWARD_MIGRATIONS,
  RELEASE_RECEIPT,
  SOURCE_MIGRATION_SHA256,
  prepareForwardMigration0086,
  sha256Normalized,
  transformHistoricalMigrationBody,
} from "./prepare-forward-migration-0086";

// The canonical fresh migration is frozen and was reviewed/rehearsed by the Lead
// on PG17.11 (cases A-U). The historical production package executes a narrow,
// pinned transformation of this exact source; if the canonical file changes, this
// pin, the transformation and the committed artifact must be refreshed together
// and both rehearsals rerun before the package is trusted again.
const REHEARSED_MIGRATION_SHA256 = SOURCE_MIGRATION_SHA256;
const REHEARSED_HISTORICAL_VARIANT_SHA256 =
  "aa30e6184e6437dc1decd3c281c7f26dc4edb32cd7ae7e03e03274861fc98463";

const read = (path: string) =>
  readFileSync(new URL(path, new URL("../", import.meta.url)), "utf8").replaceAll("\r\n", "\n");

describe("forward 0086 historical transaction package", () => {
  it("pins the exact 69-ID post-0085 production ledger", () => {
    expect(HISTORICAL_LEDGER).toHaveLength(66);
    expect(EXPECTED_PRODUCTION_LEDGER).toHaveLength(69);
    expect(EXPECTED_PRODUCTION_LEDGER).toEqual([...EXPECTED_PRODUCTION_LEDGER].sort());
    expect(new Set(EXPECTED_PRODUCTION_LEDGER).size).toBe(69);
    for (const id of RECEIPTED_FORWARD_MIGRATIONS) {
      expect(EXPECTED_PRODUCTION_LEDGER).toContain(id);
    }
    expect(EXPECTED_PRODUCTION_LEDGER[0]).toBe("0001_annual_return_control_center.sql");
    expect(EXPECTED_PRODUCTION_LEDGER.at(-1)).toBe("0085_proactive_scheduler_jobs.sql");
  });

  it("keeps the canonical fresh migration file frozen and unchanged", () => {
    const canonical = read(`db/migrations/${MIGRATION_ID}`);
    expect(sha256Normalized(canonical)).toBe(REHEARSED_MIGRATION_SHA256);
    // The fresh 0018 layout still has the canonical two-column unique key.
    const freshLegacyTable = read("db/migrations/0018_recurring_service_subscriptions.sql");
    expect(freshLegacyTable).toMatch(
      /create table if not exists service_subscription_reminder_events[\s\S]*?unique \(subscription_id, milestone\)/,
    );
    // ...and the canonical mirror function still conflicts on that two-column key.
    expect(canonical).toContain("on conflict (subscription_id, milestone) do nothing;");
    // The historical variant exists only in the generated artifact, never on disk.
    expect(canonical).not.toContain("renewal_date is not null) do nothing");
  });

  it("hashes LF-normalized bytes so digests are checkout-independent", () => {
    expect(sha256Normalized("a\r\nb")).toBe(sha256Normalized("a\nb"));
    const prepared = prepareForwardMigration0086();
    expect(prepared.manifest.migrationSha256).toBe(REHEARSED_MIGRATION_SHA256);
    expect(sha256Normalized(read(`db/migrations/${MIGRATION_ID}`))).toBe(
      REHEARSED_MIGRATION_SHA256,
    );
    expect(prepared.manifest.historicalVariantSha256).not.toBe(prepared.manifest.migrationSha256);
    expect(prepared.manifest.historicalVariantSha256).toBe(REHEARSED_HISTORICAL_VARIANT_SHA256);
    expect(prepared.manifest.historicalTransformations).toEqual([
      "mirror-by-reminder-period-triple",
      "dated-event-only-backfill",
    ]);
    expect(prepared.manifest.historicalVariantSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(sha256Normalized(prepared.transactionBody)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("applies the two pinned narrow transformations exactly once to the frozen source", () => {
    expect(HISTORICAL_TRANSFORMATIONS.map((t) => t.id)).toEqual([
      "mirror-by-reminder-period-triple",
      "dated-event-only-backfill",
    ]);
    const canonical = read(`db/migrations/${MIGRATION_ID}`);
    for (const transformation of HISTORICAL_TRANSFORMATIONS) {
      const first = canonical.indexOf(transformation.find);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(canonical.indexOf(transformation.find, first + 1)).toBe(-1);
    }
    const variant = transformHistoricalMigrationBody(canonical);
    expect(variant).not.toBe(canonical);
    expect(sha256Normalized(variant)).toBe(
      prepareForwardMigration0086().manifest.historicalVariantSha256,
    );
  });

  it("requires the pinned ledger, receipt and historical catalog before any DDL", () => {
    const { sql } = prepareForwardMigration0086();
    expect(sql.startsWith("-- 0086 forward migration")).toBe(true);
    expect(sql).toContain("\nBEGIN;\n");
    expect(sql.trimEnd().endsWith("COMMIT;")).toBe(true);
    expect(sql).toContain("expected_ledger jsonb :=");
    expect(sql).toContain(RELEASE_RECEIPT.id);
    expect(sql).toContain(RELEASE_RECEIPT.payloadSha256);
    expect(sql).toContain("ledger is not the pinned post-0085 set (69 IDs)");
    expect(sql).toContain("forward 0086: 0086 objects already present; refuse to re-run");
    expect(sql).toContain("create table if not exists service_subscription_reminder_periods");
    expect(sql).toContain("INSERT INTO schema_migrations");
    expect(sql).toContain(
      "schema_migrations shape is not the verified (id, applied_at) historical target",
    );
    expect(sql).toContain("INSERT INTO schema_migrations (id) VALUES");
    expect(sql).not.toContain("INSERT INTO schema_migrations (id, sha256)");
    expect(sql).not.toContain("attname = 'sha256'");
    expect(sql).not.toContain("recorded ledger digest");
    // Check executable markers, not prose comments: the transformed mirror target
    // and the historical catalog guard must actually be present.
    expect(sql).toMatch(/where renewal_date is not null\s+do nothing/);
    expect(sql).toContain("service_subscription_reminder_period_uidx");
  });

  it("pins the live six-column legacy event catalog and partial unique index", () => {
    const { sql } = prepareForwardMigration0086();
    expect(sql).toContain(
      "expected the six historical columns (id, subscription_id, milestone, occurred_at, created_at, renewal_date)",
    );
    expect(sql).toContain("gen_random_uuid()");
    expect(sql).toContain("RENEWAL_DATE IS NOT NULL");
    expect(sql).toContain("service_subscription_reminder_period_uidx");
    expect(sql).toContain("historical legacy unique index changed");
    expect(sql).toContain("legacy reminder-event primary key changed");
    expect(sql).toContain("unexpected two-column legacy unique key present");
    expect(sql).toContain("unexpected triggers on the legacy reminder-event table");
    expect(sql).toContain("IN SHARE ROW EXCLUSIVE MODE");
    expect(sql).not.toContain("legacy reminder-event unique key changed");
    expect(sql).not.toContain("service_subscription_reminder_eve_subscription_id_milestone_key");
  });

  it("preserves legacy history while allowing triple-mirrored rows only", () => {
    const { sql } = prepareForwardMigration0086();
    // Outbox rows are evidence and must not change.
    expect(sql).toContain("outbox row count changed; migration must not rewrite it");
    // Pre-existing legacy rows, including created_at and nullable renewal_date,
    // must survive field-for-field.
    expect(sql).toContain("preexisting legacy reminder rows changed or removed");
    expect(sql).toContain("e.created_at IS DISTINCT FROM b.created_at");
    expect(sql).toContain("e.renewal_date IS DISTINCT FROM b.renewal_date");
    // New legacy rows are allowed, but only as mirror-trigger output for a period
    // this transaction classified, by subscription + renewal period + milestone.
    expect(sql).toContain("new legacy reminder rows do not map to a classified period triple");
    expect(sql).toContain("mirrored legacy rows (%) != newly classified period triples (%)");
    expect(sql).toContain("on conflict (subscription_id, renewal_date, milestone)");
    expect(sql).toContain("where renewal_date is not null");
    // The variant carries dated history and keeps undated rows on the current
    // period unless that current period is itself explained.
    expect(sql).toContain("coalesce(e.renewal_date, s.renewal_date)");
    expect(sql).toContain("p.renewal_date = s.renewal_date");
    expect(sql).toContain("Prior-year keyed outbox");
    // Structural identities of the created period table stay pinned precisely.
    expect(sql).toContain("period table primary key changed");
    expect(sql).toContain("period table subscription foreign key changed");
    expect(sql).toContain("period milestone check changed");
    expect(sql).toContain("period outcome check changed");
    expect(sql).toContain("outbox trigger identity or state changed");
    expect(sql).toContain("mirror trigger identity or state changed");
    expect(sql).not.toMatch(/drop table/i);
    expect(sql).not.toMatch(
      /\bdelete from (notification_outbox|service_subscription_reminder_events)\b/i,
    );
    expect(sql).not.toMatch(
      /\bupdate (notification_outbox|service_subscription_reminder_events)\b/i,
    );
  });

  it("keeps dated release/retry evidence tied to the exact period via reviewed evidence tuples", () => {
    const { sql } = prepareForwardMigration0086();
    // The historical backfill reuses reminder_outbox_evidence (built from the
    // reviewed trusted_key/legacy classification CASE) instead of repeating the
    // regexp, tenant joins and status policy.
    expect(sql).toContain("from reminder_outbox_evidence ev");
    expect(sql).toContain("bool_and(ev.classification = 'released')");
    expect(sql).toContain("ev.key_renewal_date = e.renewal_date");
    expect(sql).toContain("ev.key_renewal_date = s.renewal_date");
  });

  it("ships a committed artifact identical to the generator output", () => {
    const committed = read(ARTIFACT_PATH);
    expect(committed).toBe(prepareForwardMigration0086().sql);
  });

  it("keeps an embeddable transaction body without BEGIN/COMMIT", () => {
    const { transactionBody } = prepareForwardMigration0086();
    expect(transactionBody).not.toMatch(/^\s*begin;/im);
    expect(transactionBody).not.toMatch(/^\s*commit;/im);
    expect(transactionBody).toContain("INSERT INTO schema_migrations");
    expect(transactionBody).toContain(
      "create table if not exists service_subscription_reminder_periods",
    );
  });

  it("is deterministic", () => {
    expect(prepareForwardMigration0086().sql).toBe(prepareForwardMigration0086().sql);
  });
});
