import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  earliestMissingLabel,
  EXPECTED_MIGRATIONS,
  FORWARD_REPAIRED_MIGRATIONS,
  HISTORICAL_MIGRATIONS,
  HISTORICAL_RELEASE_MIGRATIONS,
  HISTORICAL_RELEASE_RECEIPT,
  operationalMigrations,
  ROLLOUT_OPTIONAL_MIGRATIONS,
  schemaHealthOf,
  SUBSCRIPTION_REMINDER_PERIODS_MIGRATION,
  type SchemaLedger,
} from "./schema-health";

const MIGRATIONS_DIR = fileURLToPath(new URL("../../../db/migrations", import.meta.url));

function migrationFilesOnDisk(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function ledger(applied: readonly string[]): SchemaLedger {
  return { present: true, applied };
}

describe("EXPECTED_MIGRATIONS tracks db/migrations", () => {
  it("permits an 0088 workspace to serve core reads and writes during the separate trust rollout", () => {
    const id = "0089_tenant_trust.sql";
    expect(EXPECTED_MIGRATIONS).toContain(id);
    const before = ledger(EXPECTED_MIGRATIONS.filter((name) => name !== id));
    expect(schemaHealthOf({ expected: operationalMigrations(before), ledger: before }).state).toBe(
      "current",
    );
    expect(operationalMigrations(ledger(EXPECTED_MIGRATIONS))).toContain(id);
  });
  it.each([
    "0090_guided_firm_migration.sql",
    "0091_client_response_requests.sql",
    "0092_pilot_scorecard.sql",
    "0093_pilot_activation_controls.sql",
    "0094_pilot_live_email_readiness.sql",
    "0095_commercial_control_plane.sql",
    "0096_mock_checkout.sql",
    "0097_provider_checkout.sql",
    "0098_close_stale_annual_return_work_items.sql",
    "0099_chunked_upload_staging.sql",
    "0100_checkout_expiry_and_reversals.sql",
    "0101_notification_email_suppressions.sql",
    "0102_dispute_won_restores_balance.sql",
    "0103_checkout_after_reversal.sql",
    "0104_upload_object_cleanup.sql",
    "0105_document_maintenance_jobs.sql",
  ])("keeps %s rollout-optional until its feature is enabled", (id) => {
    expect(ROLLOUT_OPTIONAL_MIGRATIONS).toContain(id);
    const before = ledger(EXPECTED_MIGRATIONS.filter((name) => name !== id));
    expect(schemaHealthOf({ expected: operationalMigrations(before), ledger: before }).state).toBe(
      "current",
    );
    expect(operationalMigrations(ledger(EXPECTED_MIGRATIONS))).toContain(id);
  });
  /**
   * A traversal that found nothing would make every assertion below vacuous,
   * which is how this kind of check rots into a test that cannot fail.
   */
  it("finds the migrations it is meant to police", () => {
    expect(migrationFilesOnDisk().length).toBeGreaterThan(30);
  });

  /**
   * Both directions, and in order.
   *
   * A file on disk missing from the constant shrinks what the drift check covers
   * -- silently, and in the direction that matters, because the newest migration
   * is exactly the one a database is most likely not to have. A name in the
   * constant with no file makes the check report a permanent false `behind`
   * nobody can clear.
   */
  it("matches the directory exactly, in order", () => {
    // Compared against a SORTED listing, which pins the order as well as the
    // contents: db-migrate.ts does readdir().filter(.sql).sort() and applies in
    // that order, so a constant ordered any other way would name the wrong
    // migration as "the earliest one missing". A separate "is it sorted" test
    // would add nothing -- this assertion already fails if it is not.
    expect([...EXPECTED_MIGRATIONS]).toEqual(migrationFilesOnDisk());
  });
});

describe("schemaHealthOf", () => {
  /**
   * The state that must never be mistaken for health.
   *
   * An empty database and a database somebody built by hand from a schema dump
   * are indistinguishable from here. The second may hold every table this code
   * needs, so the honest answer is that nothing is known -- not that everything
   * is missing, and certainly not that everything is fine.
   */
  it("treats a missing ledger as unknown, not as zero applied", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: { present: false, applied: [] },
    });

    expect(health.state).toBe("no-ledger");
    expect(health.appliedCount).toBeNull();
    // Not 33 "missing": nothing was compared.
    expect(health.missing).toEqual([]);
    expect(health.summary).not.toContain("一致");
    expect(health.summary).toContain("不代表結構正常");
  });

  it("does not report an empty ledger and a missing ledger the same way", () => {
    const noLedger = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: { present: false, applied: [] },
    });
    const emptyLedger = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: ledger([]),
    });

    expect(noLedger.state).toBe("no-ledger");
    expect(emptyLedger.state).toBe("behind");
    expect(noLedger.appliedCount).toBeNull();
    expect(emptyLedger.appliedCount).toBe(0);
  });

  /**
   * This repository's actual situation at the time of writing: everything up to
   * `0022` applied, `0023`-`0033` merged to main and applied to no real
   * database.
   */
  it("names the earliest missing migration when the database is behind", () => {
    // Derived, not counted by hand. `toHaveLength(11)` and `toBe(22)` would
    // start failing the day migration 0034 lands, for a reason that has nothing
    // to do with what this test is about.
    const applied = EXPECTED_MIGRATIONS.filter((id) => id < "0023");
    const unapplied = EXPECTED_MIGRATIONS.filter((id) => id >= "0023");
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: ledger(applied) });

    expect(health.state).toBe("behind");
    expect(health.missing).toEqual(unapplied);
    expect(health.missing[0]).toBe("0023_document_scan_jobs_and_quarantine_retention.sql");
    expect(health.ahead).toEqual([]);
    expect(health.appliedCount).toBe(applied.length);
    expect(health.summary).toContain("0023_document_scan_jobs_and_quarantine_retention.sql");
  });

  it("reports a gap in the middle, not only a truncated tail", () => {
    const applied = EXPECTED_MIGRATIONS.filter(
      (id) => id !== "0015_officers_and_shareholdings.sql",
    );
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: ledger(applied) });

    expect(health.state).toBe("behind");
    expect(health.missing).toEqual(["0015_officers_and_shareholdings.sql"]);
  });

  /**
   * The opposite emergency, and it must not be answered with "run the
   * migrator". The schema is newer than the code; migrating forward cannot help
   * and rolling back usually is not possible.
   */
  it("separates a database that is ahead from one that is behind", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: ledger([...EXPECTED_MIGRATIONS, "0034_something_newer.sql"]),
    });

    expect(health.state).toBe("ahead");
    expect(health.missing).toEqual([]);
    expect(health.ahead).toEqual(["0034_something_newer.sql"]);
    expect(health.summary).toContain("不要執行遷移");
  });

  it("reports divergence when it is both behind and ahead", () => {
    const applied = [
      ...EXPECTED_MIGRATIONS.filter((id) => id !== "0033_maintenance_runs.sql"),
      "0034_something_newer.sql",
    ];
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: ledger(applied) });

    expect(health.state).toBe("diverged");
    expect(health.missing).toEqual(["0033_maintenance_runs.sql"]);
    expect(health.ahead).toEqual(["0034_something_newer.sql"]);
  });

  it("is current only when every expected migration is recorded", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: ledger([...EXPECTED_MIGRATIONS]),
    });

    expect(health.state).toBe("current");
    expect(health.missing).toEqual([]);
    expect(health.ahead).toEqual([]);
    expect(health.appliedCount).toBe(EXPECTED_MIGRATIONS.length);
  });

  it("does not depend on the order the ledger returns rows in", () => {
    const shuffled = [...EXPECTED_MIGRATIONS].reverse();
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: ledger(shuffled) });

    expect(health.state).toBe("current");
  });

  it("counts distinct ids, so a duplicated ledger row cannot inflate the total", () => {
    const applied = [...EXPECTED_MIGRATIONS, "0033_maintenance_runs.sql"];
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: ledger(applied) });

    expect(health.state).toBe("current");
    expect(health.appliedCount).toBe(EXPECTED_MIGRATIONS.length);
  });
});

describe("reviewed historical lineage", () => {
  /**
   * The reconciled production ledger records only the 66 historical IDs; the
   * package proves the 16 forward candidates with one release receipt and never
   * inserts them into `schema_migrations`.
   */
  const productionLedger: SchemaLedger = ledger([
    ...EXPECTED_MIGRATIONS.filter((id) => id < "0034"),
    ...HISTORICAL_MIGRATIONS,
    "0083_request_access_requests.sql",
    "0084_request_access_onboarding_completion.sql",
    "0085_proactive_scheduler_jobs.sql",
    // The reconciled lineage after the reminder-period rollout. Kept in this
    // fixture so the historical-lineage tests are about history, not about the
    // release currently rolling out; the rollout itself is covered separately.
    "0086_subscription_reminder_periods.sql",
    "0087_company_reminder_activation.sql",
    "0088_portfolio_follow_ups.sql",
    "0089_tenant_trust.sql",
    // The reconciled lineage once the pilot-control migrations have landed.
    "0090_guided_firm_migration.sql",
    "0091_client_response_requests.sql",
    "0092_pilot_scorecard.sql",
    "0093_pilot_activation_controls.sql",
    "0094_pilot_live_email_readiness.sql",
    "0095_commercial_control_plane.sql",
    "0096_mock_checkout.sql",
    "0097_provider_checkout.sql",
    "0098_close_stale_annual_return_work_items.sql",
    "0099_chunked_upload_staging.sql",
    "0100_checkout_expiry_and_reversals.sql",
    "0101_notification_email_suppressions.sql",
    "0102_dispute_won_restores_balance.sql",
    "0103_checkout_after_reversal.sql",
    "0104_upload_object_cleanup.sql",
    "0105_document_maintenance_jobs.sql",
  ]);
  const receipt = {
    id: HISTORICAL_RELEASE_RECEIPT.id,
    payloadSha256: HISTORICAL_RELEASE_RECEIPT.payloadSha256,
  };

  it("treats the reconciled production lineage as current, not diverged", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: productionLedger,
      releaseReceipt: receipt,
    });

    expect(health.state).toBe("current");
    expect(health.missing).toEqual([]);
    expect(health.ahead).toEqual([]);
    expect(health.historicalCount).toBe(HISTORICAL_MIGRATIONS.length);
    expect(health.repairedCount).toBe(Object.keys(FORWARD_REPAIRED_MIGRATIONS).length);
    expect(health.receiptedCount).toBe(HISTORICAL_RELEASE_MIGRATIONS.length);
    expect(health.summary).toContain("歷史遷移");
    expect(health.summary).toContain("發布回條");
  });

  it("does not call the lineage current without the release receipt", () => {
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: productionLedger });

    expect(health.state).toBe("behind");
    expect(health.missing).toContain("0034_notification_outbox_dispatch_marker.sql");
    expect(health.missing).toContain("0082_case_template_snapshots.sql");
    expect(health.missing).toHaveLength(1 + HISTORICAL_RELEASE_MIGRATIONS.length);
  });

  it("still reports an unknown extra migration as ahead", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: ledger([...productionLedger.applied, "0099_something_newer.sql"]),
      releaseReceipt: receipt,
    });

    expect(health.state).toBe("ahead");
    expect(health.ahead).toEqual(["0099_something_newer.sql"]);
  });

  it("still reports a genuinely missing expected migration as behind", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: productionLedger,
      releaseReceipt: receipt,
      releaseMigrations: HISTORICAL_RELEASE_MIGRATIONS.filter(
        (id) => id !== "0082_case_template_snapshots.sql",
      ),
    });

    expect(health.state).toBe("behind");
    expect(health.missing).toEqual(["0082_case_template_snapshots.sql"]);
  });

  it("does not let the forward-repair alias hide a real gap", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: productionLedger,
      releaseReceipt: receipt,
      releaseMigrations: HISTORICAL_RELEASE_MIGRATIONS.filter(
        (id) => id !== "0067_repair_outbox_dispatch_marker.sql",
      ),
    });

    expect(health.missing).toEqual([
      "0034_notification_outbox_dispatch_marker.sql",
      "0067_repair_outbox_dispatch_marker.sql",
    ]);
    expect(health.state).toBe("behind");
  });

  it("can be disabled to check strict history", () => {
    const health = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: productionLedger,
      historical: [],
      forwardRepaired: {},
      releaseReceipt: null,
      releaseMigrations: [],
    });

    expect(health.state).toBe("diverged");
    expect(health.ahead).toHaveLength(HISTORICAL_MIGRATIONS.length);
    expect(health.missing).toHaveLength(1 + HISTORICAL_RELEASE_MIGRATIONS.length);
  });
});

describe("earliestMissingLabel", () => {
  /**
   * The regression this function exists for. `missing[0] ?? "—"` gave the same
   * em dash for both of these, and they are opposite facts.
   */
  it("does not show a fully migrated database and an unreadable one the same way", () => {
    const current = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: { present: true, applied: [...EXPECTED_MIGRATIONS] },
    });
    const noLedger = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: { present: false, applied: [] },
    });

    expect(earliestMissingLabel(current)).toBe("—");
    expect(earliestMissingLabel(noLedger)).toBe("無法判斷");
    expect(earliestMissingLabel(noLedger)).not.toBe(earliestMissingLabel(current));
  });

  it("names the migration when one is actually missing", () => {
    const behind = schemaHealthOf({
      expected: EXPECTED_MIGRATIONS,
      ledger: { present: true, applied: EXPECTED_MIGRATIONS.filter((id) => id < "0023") },
    });

    expect(earliestMissingLabel(behind)).toBe(
      "0023_document_scan_jobs_and_quarantine_retention.sql",
    );
  });
});

describe("rollout-optional migrations keep both builds writable", () => {
  const beforeReminderPeriods = ledger(
    EXPECTED_MIGRATIONS.filter((id) => id !== SUBSCRIPTION_REMINDER_PERIODS_MIGRATION),
  );
  const afterReminderPeriods = ledger([...EXPECTED_MIGRATIONS]);

  it("keeps the reminder-period migration in the manifest and on disk", () => {
    expect(EXPECTED_MIGRATIONS).toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
    expect(migrationFilesOnDisk()).toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
    expect(ROLLOUT_OPTIONAL_MIGRATIONS).toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
  });

  /**
   * Deploy order for a rollout migration is code first, migrate second. In that
   * window the new build's write gate must not refuse every write because the
   * migration it lists has not been run yet.
   */
  it("does not demand a migration the database has not recorded", () => {
    const expected = operationalMigrations(beforeReminderPeriods);

    expect(expected).not.toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
    expect(schemaHealthOf({ expected, ledger: beforeReminderPeriods }).state).toBe("current");
  });

  it("requires the migration once the ledger records it, and still fails closed on unknown IDs", () => {
    const expected = operationalMigrations(afterReminderPeriods);
    expect(expected).toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
    expect(schemaHealthOf({ expected, ledger: afterReminderPeriods }).state).toBe("current");

    const unknown = ledger([...EXPECTED_MIGRATIONS, "0099_something_newer.sql"]);
    expect(
      schemaHealthOf({ expected: operationalMigrations(unknown), ledger: unknown }).ahead,
    ).toEqual(["0099_something_newer.sql"]);
  });

  it("still reports an unapplied rollout migration honestly to the drift check", () => {
    const health = schemaHealthOf({ expected: EXPECTED_MIGRATIONS, ledger: beforeReminderPeriods });

    expect(health.state).toBe("behind");
    expect(health.missing).toEqual([SUBSCRIPTION_REMINDER_PERIODS_MIGRATION]);
  });
});

describe("0086 subscription reminder period migration", () => {
  const migrationSql = readFileSync(
    new URL("../../../db/migrations/0086_subscription_reminder_periods.sql", import.meta.url),
    "utf8",
  ).toLowerCase();
  const compact = migrationSql.replace(/\s+/g, " ");

  it("keys history by subscription, renewal period and milestone", () => {
    expect(compact).toContain("create table if not exists service_subscription_reminder_periods");
    expect(compact).toContain("primary key (subscription_id, renewal_date, milestone)");
    expect(compact).toContain("outcome text not null check (outcome in ('queued', 'legacy_hold'))");
  });

  it("records old-build writes and keeps the legacy event table populated", () => {
    expect(compact).toContain(
      "create or replace function record_service_subscription_reminder_period",
    );
    expect(compact).toContain("after insert on notification_outbox");
    expect(compact).toContain(
      "create or replace function mirror_service_subscription_reminder_event",
    );
    expect(compact).toContain("insert into service_subscription_reminder_events");
    expect(compact).toContain("on conflict (subscription_id, milestone) do nothing");
  });

  it("trusts a deterministic key only when it binds to the row's company and type", () => {
    expect(compact).toContain("strict_subscription_reminder_date");
    expect(compact).toContain("s.company_id = o.company_id");
    expect(compact).toContain(
      "o.notification_type = 'service_subscription_reminder_' || split_part(o.idempotency_key, ':', 4)",
    );
    // A legacy-key row is recovered only from an explicit strict UUID payload.
    expect(compact).toContain("o.payload->>'subscriptionid' ~ '^[0-9a-f]{8}-");
    expect(compact).not.toContain("from length('service_subscription_reminder_') + 1");
  });

  it("treats retryable failures as in flight and terminal unknowns as ambiguous", () => {
    // Retryable: attempts left and no transport marker => the dispatcher will
    // try again, so the old reminder is still 'queued'.
    expect(compact).toContain("attempt_count < evidence.max_attempts");
    // Ambiguous terminals are recognised by the recorded code, not by the
    // marker alone (the dispatcher clears the marker after recording it).
    expect(compact).toContain("last_error_code = 'dispatch_outcome_unknown'");
    expect(compact).toContain("dispatch_started_attempt is not null");
    expect(compact).toContain("redacted_at is not null");
    // Provable non-delivery is released, never counted or held.
    expect(compact).toContain("then 'released'");
  });

  it("holds a period only when it is the current one", () => {
    expect(compact).toContain("key_renewal_date = current_renewal_date");
    expect(compact).toContain("'legacy_hold'");
    // Legacy-key rows carry no period, so they are held against the current one.
    expect(compact).toContain("key_renewal_date is null");
  });

  it("holds legacy event-only history unless a skip proves it never sent", () => {
    expect(compact).toContain("from service_subscription_reminder_events e");
    expect(compact).toContain("'service_subscription_reminder_skipped'");
    expect(compact).toContain("'service_subscription_reminder_sent'");
    expect(compact).toContain("'service_subscription_reminder_queued'");
    // The event-only arm must be explained by a period row or an outbox row.
    expect(compact).toContain("from service_subscription_reminder_periods p");
    expect(compact).toContain("from notification_outbox o");
  });

  it("is replay-safe and never rewrites or deletes history", () => {
    expect(compact).toContain("on conflict (subscription_id, renewal_date, milestone) do nothing");
    expect(compact).toContain("drop trigger if exists");
    expect(compact).not.toContain("drop table");
    expect(compact).not.toMatch(
      /delete from (notification_outbox|service_subscription_reminder_events)/,
    );
    expect(compact).not.toMatch(
      /(update|alter table) (notification_outbox|service_subscription_reminder_events)/,
    );
  });

  it("is mirrored in the canonical schema snapshot", () => {
    const schemaSql = readFileSync(
      new URL("../../../src/server/db/schema.sql", import.meta.url),
      "utf8",
    ).toLowerCase();

    expect(schemaSql).toContain("create table if not exists service_subscription_reminder_periods");
    expect(schemaSql).toContain(
      "create or replace function record_service_subscription_reminder_period",
    );
    expect(schemaSql).toContain(
      "create or replace function mirror_service_subscription_reminder_event",
    );
    expect(schemaSql).toContain("create trigger notification_outbox_service_subscription_period");
    // The snapshot carries the same trust rule as the migration: the trigger
    // binds the key to the row's own company and requires an exact type match.
    expect(schemaSql).toContain("s.company_id = new.company_id");
    expect(schemaSql).toContain("'legacy_hold'");
    expect(schemaSql).toContain("[0-9a-f]{8}-[0-9a-f]{4}");
  });
});
