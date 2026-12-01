import { describe, expect, it } from "vitest";
import { assertApplicationWriteSchema, ApplicationSchemaError } from "./application-schema";
import {
  EXPECTED_MIGRATIONS,
  HISTORICAL_MIGRATIONS,
  HISTORICAL_RELEASE_RECEIPT,
  ONBOARDING_COMPLETION_MIGRATION,
  SUBSCRIPTION_REMINDER_PERIODS_MIGRATION,
} from "@/features/operations/schema-health";
import { schemaCatalogDouble } from "@/test/schema-catalog-double";
describe("UC189 shared application schema error", () => {
  const historicalLedger = {
    present: true as const,
    applied: [
      ...EXPECTED_MIGRATIONS.filter((id) => id < "0034"),
      ...HISTORICAL_MIGRATIONS,
      "0083_request_access_requests.sql",
      "0085_proactive_scheduler_jobs.sql",
    ],
  };
  it("admits the reconciled historical lineage when the release receipt and facts hold", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.ledger = historicalLedger;
    state.receipt = {
      id: HISTORICAL_RELEASE_RECEIPT.id,
      payloadSha256: HISTORICAL_RELEASE_RECEIPT.payloadSha256,
    };

    await expect(assertApplicationWriteSchema(sql)).resolves.toBeUndefined();
  });
  it("admits only the reviewed additive onboarding migration on the historical lineage", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.ledger = {
      ...historicalLedger,
      applied: [...historicalLedger.applied, ONBOARDING_COMPLETION_MIGRATION],
    };
    state.receipt = {
      id: HISTORICAL_RELEASE_RECEIPT.id,
      payloadSha256: HISTORICAL_RELEASE_RECEIPT.payloadSha256,
    };
    await expect(assertApplicationWriteSchema(sql)).resolves.toBeUndefined();
    state.ledger = { ...state.ledger, applied: [...state.ledger.applied, "0099_unknown.sql"] };
    await expect(assertApplicationWriteSchema(sql)).rejects.toBeInstanceOf(ApplicationSchemaError);
  });

  it("refuses the historical ledger when the release receipt is missing", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.ledger = historicalLedger;
    state.receipt = null;

    await expect(assertApplicationWriteSchema(sql)).rejects.toBeInstanceOf(ApplicationSchemaError);
  });
  /**
   * Rollout compatibility: the reminder-period migration is applied by an
   * operator after this build is live, so the write gate must not refuse every
   * write in the deploy→migrate window. The migration still stays in
   * EXPECTED_MIGRATIONS for the drift screen and the runner.
   */
  it("admits a database that predates the rollout reminder-period migration", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.ledger = historicalLedger;
    state.receipt = {
      id: HISTORICAL_RELEASE_RECEIPT.id,
      payloadSha256: HISTORICAL_RELEASE_RECEIPT.payloadSha256,
    };

    expect(historicalLedger.applied).not.toContain(SUBSCRIPTION_REMINDER_PERIODS_MIGRATION);
    await expect(assertApplicationWriteSchema(sql)).resolves.toBeUndefined();
  });
  it("admits the same lineage once the reminder-period migration is recorded", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.ledger = {
      ...historicalLedger,
      applied: [...historicalLedger.applied, SUBSCRIPTION_REMINDER_PERIODS_MIGRATION],
    };
    state.receipt = {
      id: HISTORICAL_RELEASE_RECEIPT.id,
      payloadSha256: HISTORICAL_RELEASE_RECEIPT.payloadSha256,
    };

    await expect(assertApplicationWriteSchema(sql)).resolves.toBeUndefined();
  });
  it("replaces private SQL failures with a retryable, non-secret error", async () => {
    const { state, sql } = schemaCatalogDouble();
    state.readFailure = true;
    const error: unknown = await assertApplicationWriteSchema(sql).catch((error) => error);
    expect(error).toBeInstanceOf(ApplicationSchemaError);
    expect(error).toMatchObject({ statusCode: 503, code: "SCHEMA_WRITE_BLOCKED" });
    expect(String(error)).not.toContain("private database");
    expect(JSON.stringify(error)).not.toContain("credential");
  });
  it("allows a verified catalog then refuses changed facts on the next invocation", async () => {
    const { state, sql } = schemaCatalogDouble();
    await assertApplicationWriteSchema(sql);
    state.index = false;
    await expect(assertApplicationWriteSchema(sql)).rejects.toBeInstanceOf(ApplicationSchemaError);
  });
});
