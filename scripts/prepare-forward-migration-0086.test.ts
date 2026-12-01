import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ARTIFACT_PATH,
  EXPECTED_PRODUCTION_LEDGER,
  HISTORICAL_LEDGER,
  MIGRATION_ID,
  RECEIPTED_FORWARD_MIGRATIONS,
  RELEASE_RECEIPT,
  prepareForwardMigration0086,
  sha256Normalized,
} from "./prepare-forward-migration-0086";

// The migration reviewed and rehearsed by the Lead on PG17.11 (cases A-U). If the
// migration file changes, this pin and the committed artifact must be refreshed
// together, and the rehearsal rerun before the pin is trusted again.
const REHEARSED_MIGRATION_SHA256 =
  "ba2ce162be252b166ddc2fa92751f5cd9d4f04569f3f79e011e0ef32d0d6d072";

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

  it("hashes LF-normalized bytes so digests are checkout-independent", () => {
    expect(sha256Normalized("a\r\nb")).toBe(sha256Normalized("a\nb"));
    const prepared = prepareForwardMigration0086();
    expect(prepared.manifest.migrationSha256).toBe(REHEARSED_MIGRATION_SHA256);
    expect(sha256Normalized(read(`db/migrations/${MIGRATION_ID}`))).toBe(
      REHEARSED_MIGRATION_SHA256,
    );
  });

  it("requires the pinned ledger and receipt before any DDL", () => {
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
  });

  it("preserves legacy history while allowing mirrored rows for newly classified periods", () => {
    const { sql } = prepareForwardMigration0086();
    // Outbox rows are evidence and must not change.
    expect(sql).toContain("outbox row count changed; migration must not rewrite it");
    // Pre-existing legacy rows must survive unchanged.
    expect(sql).toContain("preexisting legacy reminder rows changed or removed");
    // New legacy rows are allowed, but only as mirror-trigger output for a period
    // this transaction classified (outbox row may survive without a legacy event).
    expect(sql).toContain("new legacy reminder rows do not map to a classified period");
    expect(sql).toContain("mirrored legacy rows (%) != newly classified period pairs (%)");
    // Structural identities are pinned precisely.
    expect(sql).toContain("legacy reminder-event unique key changed");
    expect(sql).toContain("service_subscription_reminder_eve_subscription_id_milestone_key");
    expect(sql).toContain("IN SHARE ROW EXCLUSIVE MODE");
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
