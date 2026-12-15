import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("guided migration server boundary", () => {
  const source = readFileSync(new URL("./migration-server.ts", import.meta.url), "utf8");
  it("strictly validates source, selected lines, token and explicit confirmation", () => {
    expect(source).toContain("previewInput = z.object({ source: guidedMigrationSource }).strict()");
    expect(source).toContain(".validator(previewInput)");
    expect(source).toContain(".validator(applyInput)");
    expect(source).toContain("confirmed: z.literal(true)");
    expect(source).toContain("new Set(lines).size === lines.length");
  });
  it("gates on the current live-production Admin, disables caching and never returns caught details", () => {
    expect(source).toContain("requireStaffActor(getRequest())");
    expect(source).toContain('actor.role !== "Admin"');
    expect(source).toContain('currentDataMode() !== "production"');
    expect(source).toContain('currentProviderMode() !== "live"');
    expect(source).toContain('setResponseHeader("Cache-Control", "private, no-store")');
    expect(source).not.toContain("error.message");
    expect(source).not.toContain("String(error");
  });
});
