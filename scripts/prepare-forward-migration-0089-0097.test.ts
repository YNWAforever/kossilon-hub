import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Normalized } from "./prepare-forward-migration-0086.ts";
import {
  ARTIFACT,
  BASE_LEDGER_SHA256,
  BODY_HASHES,
  FINAL_LEDGER_SHA256,
  MIGRATION_IDS,
  NEW_TABLES,
  prepareForwardMigration0089to0097,
} from "./prepare-forward-migration-0089-0097.ts";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

describe("guarded production schema readiness package 0089-0097", () => {
  it("pins all nine reviewed migration sources and emits one immutable transaction", () => {
    expect(MIGRATION_IDS).toEqual([
      "0089_tenant_trust.sql",
      "0090_guided_firm_migration.sql",
      "0091_client_response_requests.sql",
      "0092_pilot_scorecard.sql",
      "0093_pilot_activation_controls.sql",
      "0094_pilot_live_email_readiness.sql",
      "0095_commercial_control_plane.sql",
      "0096_mock_checkout.sql",
      "0097_provider_checkout.sql",
    ]);
    expect(MIGRATION_IDS.map((id) => BODY_HASHES[id as keyof typeof BODY_HASHES])).toEqual([
      "944b89f8554ac58f08c9d161b3d21c17247e057a16aeae67a85b0e1cdd6229b5",
      "d762c4d15154b8835b78974a86ff876bfba5b786cdc801c47c8bffc5db8de5db",
      "a95b5d6e03ebbc4e1518d33c268101fcf4e07fa32c111bf9014b93e685e1a77a",
      "2ae398ad7bac4d10bc3129216ef52b0ee77fcee0673e8c4569e26871bc0eea62",
      "7c42c449c7349c6102e773eacdff262a8e6f62ed28691fe983f0ac1f5964923d",
      "61c07a588f0b2080dfa9ea8f0676744ab5ec952d9dd2e97c04b5b8e8f3ed8ef5",
      "e4cf37ae0a1eb3544975efd22482093658bdfb6ebc12f5fc93056d5fbbc30f6b",
      "70edda3b0f4137884b2b35b7bf77b2bf7e2df34d4310a046780f7d64ae4091d5",
      "be9c7826056065358c3ebb1ee3b2d554dc073a785a84ef5832f1d59aa18296b5",
    ]);
    const plan = prepareForwardMigration0089to0097();
    expect(plan.sha256).toBe("28eb4fa5c522f15d7da5a7c26981cac8301245f449ab22dc1dbd9c655c0a82ca");
    expect(plan.sql).toBe(read(ARTIFACT));
    expect(plan.sql).toBe(["BEGIN;", ...plan.statements, "COMMIT;", ""].join("\n"));
    expect(plan.statements).toHaveLength(26);
    expect(plan.sql.match(/^BEGIN;$/gm)).toHaveLength(1);
    expect(plan.sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(plan.statements.every((statement) => statement.endsWith(";"))).toBe(true);
    expect(BASE_LEDGER_SHA256).toBe(
      "842d810fce8322d81d42ae68a0466751aebaae020734178be67ad18431907498",
    );
    expect(FINAL_LEDGER_SHA256).toBe(
      "598a1bbcfa348d0ea41e1ede6ca7b2ddde8c523c9a1904f662a92789ce36683b",
    );
  });

  it("contains every reviewed migration body exactly once and no destructive DML", () => {
    const { sql, statements } = prepareForwardMigration0089to0097();
    for (const id of MIGRATION_IDS) {
      const raw = read("db/migrations/" + id).replaceAll("\r\n", "\n");
      expect(sha256Normalized(raw)).toBe(BODY_HASHES[id as keyof typeof BODY_HASHES]);
      const body = raw.trimEnd();
      expect(sql.split(body)).toHaveLength(2);
      expect(statements).toContain(`INSERT INTO public.schema_migrations(id) VALUES ('${id}');`);
    }
    expect(sql).not.toMatch(/\b(?:delete from|truncate|drop table|drop column)\b/i);
    expect(sql).not.toMatch(
      /\b(?:insert into|update)\s+(?:public\.)?(?:companies|company_contacts|notification_outbox|annual_return_cases|pilot_scorecard|commercial_invoices)\b/i,
    );
    expect(NEW_TABLES).toHaveLength(25);
    expect(new Set(NEW_TABLES).size).toBe(25);
  });

  it("binds the transaction to the intended Neon project, verified branch and admitted database roles before DDL", () => {
    const { sql } = prepareForwardMigration0089to0097();
    const before = sql.slice(0, sql.indexOf("create table trust_workspace"));
    expect(before).toContain("red-morning-00331124");
    expect(before).toContain("kossilon.expected_branch");
    expect(before).toContain("kossilon.expected_app_role");
    expect(before).toContain("pg_try_advisory_xact_lock");
    expect(before).toContain("kossilon:schema-migrations");
    expect(before).toContain("incorrect starting ledger");
    expect(before).toContain("paused pilot baseline changed");
    expect(before).toContain("target object already exists");
    expect(before).toContain("LOCK TABLE");
    expect(before.indexOf("neon.branch_id")).toBeLessThan(before.indexOf("LOCK TABLE"));
  });

  it("verifies ledger, data preservation, empty new tables, protection function, grants and final checkout layout after applying", () => {
    const { sql } = prepareForwardMigration0089to0097();
    const after = sql.slice(sql.lastIndexOf("DO $post$"));
    for (const expected of [
      "final ledger mismatch",
      "protected data or prior safeguards changed",
      "expected new tables missing",
      "unexpected new index layout",
      "held-outbox protection function differs",
      "protection function privileges differ",
      "held-outbox trigger missing",
      "provider checkout columns differ",
      "new table is not empty",
      "new table owner or application access differs",
      "unexpected new table privileges",
    ])
      expect(after).toContain(expected);
    expect(after).toContain("''mock''::text");
    expect(after).toContain("''mock_simulation''::text");
    expect(after).toContain("<> 79");
  });

  it("fails closed when any reviewed migration source byte changes", () => {
    for (const id of MIGRATION_IDS) {
      const raw = read("db/migrations/" + id);
      expect(
        () => prepareForwardMigration0089to0097({ [id]: raw + "\n-- unreviewed edit" }),
        id,
      ).toThrow(/source digest changed/);
    }
  });

  it("normalizes Windows line endings without changing reviewed digests or package identity", () => {
    const raw = Object.fromEntries(
      MIGRATION_IDS.map((id) => [id, read("db/migrations/" + id).replaceAll("\n", "\r\n")]),
    );
    expect(prepareForwardMigration0089to0097(raw).sql).toBe(
      prepareForwardMigration0089to0097().sql,
    );
  });
});
