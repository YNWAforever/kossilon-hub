import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("pilot scorecard server boundary", () => {
  const source = readFileSync(new URL("./scorecard-server.ts", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../routes/pilot.tsx", import.meta.url), "utf8");
  it("validates writes and restricts reads and writes to a current live-production Admin", () => {
    expect(source).toContain(".validator(pilotScorecardWriteSchema)");
    expect(source).toContain("requireStaffActor(getRequest())");
    expect(source).toContain('actor.role !== "Admin"');
    expect(source).toContain('currentDataMode() !== "production"');
    expect(source).toContain('currentProviderMode() !== "live"');
    expect(source).toContain('setResponseHeader("Cache-Control", "private, no-store")');
    expect(source).not.toContain("error.message");
    expect(source).not.toContain("String(error");
  });
  it("keeps the control centre Admin-only in production and never presents a deployment control", () => {
    expect(route).toContain("<PageHeader");
    expect(route).toContain('dataMode === "production"');
    expect(route).toContain('actor?.role === "Admin"');
    expect(route).not.toContain("deploy(");
    expect(route).not.toContain("sendEmail");
  });
});
