import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Normalized } from "./prepare-forward-migration-0086";
import { ARTIFACT, BODY, ID, prepare0087 } from "./prepare-forward-migration-0087";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");

describe("paused-only 0087 release", () => {
  it("ships the pinned migration verbatim in one transaction with intact function bodies", () => {
    const raw = read("db/migrations/" + ID);
    const { sql, statements } = prepare0087();
    expect(sha256Normalized(raw)).toBe(BODY);
    expect(prepare0087(raw.replaceAll("\n", "\r\n")).sql).toBe(sql);
    expect(() => prepare0087(raw + "-- unreviewed\n")).toThrow(/digest/);
    expect(sql).toBe(read(ARTIFACT));
    expect(sha256Normalized(sql)).toBe(
      "c6176ae4c0c93b7d89274dab7a15ecc346f117e3b146fa7b20c122dd601e3d1f",
    );
    expect(sql).toBe(["BEGIN;", ...statements, "COMMIT;", ""].join("\n"));
    expect(sql).toContain(raw);
    expect(statements.filter((s) => s.includes("create function "))).toHaveLength(3);
    expect(
      statements.every((s) => s.trimEnd().endsWith(";") && !/^(begin|commit|rollback);/i.test(s)),
    ).toBe(true);
  });

  it("requires the named branch, the 70-ID receipt lineage and a quiet queue before DDL", () => {
    const { sql } = prepare0087();
    const ddl = sql.indexOf("alter table companies");
    for (const check of [
      "neon.project_id",
      "neon.branch_id",
      "kossilon.expected_branch",
      "current_database()",
      "98bec31abe23fd3f6edabb10070767d4ac2056171ed4dd43b15c09356aff4a6f",
      "kossilon-historical-release-20261002",
      "LOCK TABLE",
      "dispatch_started_attempt IS NOT NULL",
      "EXISTS (SELECT FROM company_contacts)",
    ]) {
      expect(sql.slice(0, ddl)).toContain(check);
    }
    expect(sql.slice(ddl)).toContain(
      "68b0766f436d7fd06ce93d36f5f520adc00ad065fc9c980c7a53ae71eea5d16d",
    );
    expect(sql.indexOf("INSERT INTO schema_migrations")).toBeGreaterThan(
      sql.lastIndexOf("create trigger "),
    );
    expect(sql).not.toMatch(/(?:insert into|update|delete from)\s+company_contacts\b/i);
  });
});
