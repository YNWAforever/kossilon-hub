import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sha256Normalized } from "./prepare-forward-migration-0086";
import { ARTIFACT, BODY, ID, prepare0088 } from "./prepare-forward-migration-0088";

const read = (path: string) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
describe("historical 0088 production package", () => {
  it("ships the reviewed table exactly once, including its ACL, as a single transaction", () => {
    const raw = read("db/migrations/" + ID);
    const { sql, statements, sha256 } = prepare0088();
    expect(sha256Normalized(raw)).toBe(BODY);
    expect(BODY).toBe("f2e23d19a5b2b93ba47a91f8d0d29579d612131e1ec5238cd16c6f6ee1dd09aa");
    expect(prepare0088(raw.replaceAll("\n", "\r\n")).sql).toBe(sql);
    expect(() => prepare0088(raw.replace("revoke all", "grant all"))).toThrow(/digest/);
    expect(sql).toBe(read(ARTIFACT));
    expect(sha256).toBe("845af61e0382ff48fc9fdff259a7dd5a51b2d1fddf6ff5547ed94d609d3a710b");
    expect(sql).toBe(["BEGIN;", ...statements, "COMMIT;", ""].join("\n"));
    expect(sql).toContain(raw);
    expect(statements.filter((s) => s.startsWith("create table "))).toHaveLength(1);
    expect(statements.every((s) => s.endsWith(";") && !/^(begin|commit|rollback);/i.test(s))).toBe(
      true,
    );
    expect(sql.indexOf("revoke all")).toBeLessThan(
      sql.indexOf("INSERT INTO public.schema_migrations"),
    );
    expect(sql).not.toMatch(
      /(?:insert into|update|delete from|truncate|alter table)\s+(?:public\.)?(?:company_contacts|notification_outbox|companies|annual_return_cases|timeline_events)\b/i,
    );
  });
  it("requires external identity bindings and the exact historical ledger before any DDL", () => {
    const { sql } = prepare0088();
    const before = sql.slice(0, sql.indexOf("create table portfolio_follow_up_events"));
    expect(before.indexOf("neon.branch_id")).toBeLessThan(before.indexOf("LOCK TABLE"));
    for (const term of [
      "neon.project_id",
      "neon.branch_id",
      "kossilon.expected_branch",
      "kossilon.expected_app_role",
      "current_database()",
      "pg_try_advisory_xact_lock",
      "68b0766f436d7fd06ce93d36f5f520adc00ad065fc9c980c7a53ae71eea5d16d",
      "kossilon-historical-release-20261002",
      "guard_company_reminders",
      "pause_after_primary_change",
      "dispatch_started_attempt",
      "reminder_activation_id",
      "reminder_revision",
      "company_contacts",
      "service_subscription_reminder_period_uidx",
      "to_regclass('public.portfolio_follow_up_events')",
    ])
      expect(before).toContain(term);
    expect(sql).not.toMatch(
      /SET (?:LOCAL )?kossilon\.expected_|SET (?:LOCAL )?neon\.|(?:postgres|postgresql):\/\//i,
    );
    const post = sql.slice(sql.indexOf("INSERT INTO public.schema_migrations"));
    for (const term of [
      "842d810fce8322d81d42ae68a0466751aebaae020734178be67ad18431907498",
      "has_table_privilege",
      "indnullsnotdistinct",
      "aclexplode",
      "kossilon.before_0088",
      "notification_outbox",
      "current_setting('kossilon.expected_app_role'",
    ])
      expect(post).toContain(term);
  });
});
