import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { COMPANY_REMINDER_NOTIFICATION_TYPES } from "./reminders";

describe("trust server boundary", () => {
  const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");

  it("requires an explicit typed confirmation for the global pause", () => {
    expect(source).toContain('z.strictObject({ confirm: z.literal("pause-all") })');
    expect(source).toContain(".validator(pauseAllInput)");
  });

  it("derives the actor from the request, requires a live-production Admin and closes the repository", () => {
    const gate = source.indexOf("requireStaffActor(getRequest())");
    const repository = source.indexOf("createTrustRepository()");
    expect(gate).toBeGreaterThan(-1);
    expect(repository).toBeGreaterThan(gate);
    expect(source).toContain("actor.active");
    expect(source).toContain('actor.role !== "Admin"');
    expect(source).toContain('currentDataMode() !== "production"');
    expect(source).toContain('currentProviderMode() !== "live"');
    expect(source).toContain("await repo.close()");
  });

  it("does not return raw caught errors to the browser", () => {
    expect(source).toContain("} catch {");
    expect(source).not.toContain("error.message");
    expect(source).not.toContain("String(error");
  });
});

describe("company reminder kill-switch vocabulary", () => {
  it("matches the exact scheduled customer reminder types cancelled by migration 0087", () => {
    const migration = readFileSync(
      new URL("../../../db/migrations/0087_company_reminder_activation.sql", import.meta.url),
      "utf8",
    );
    const block = migration.slice(
      migration.indexOf("create function cancel_unstarted_company_reminders"),
      migration.indexOf("select cancel_unstarted_company_reminders(null)"),
    );
    expect([...COMPANY_REMINDER_NOTIFICATION_TYPES].sort()).toEqual(
      [
        "annual_return_reminder_1_month",
        "annual_return_reminder_2_week",
        "annual_return_reminder_1_week",
        "service_subscription_reminder_1_month",
        "service_subscription_reminder_2_week",
        "service_subscription_reminder_1_week",
      ].sort(),
    );
    for (const type of COMPANY_REMINDER_NOTIFICATION_TYPES) expect(block).toContain(`'${type}'`);
  });
});
