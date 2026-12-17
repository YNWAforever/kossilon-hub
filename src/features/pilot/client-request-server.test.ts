import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("client request server boundary", () => {
  const source = readFileSync(new URL("./client-request-server.ts", import.meta.url), "utf8");
  it("strictly validates create, revoke, token and response inputs", () => {
    for (const fragment of [
      ".validator(createClientResponseRequestSchema)",
      ".validator(revokeInput)",
      ".validator(tokenInput)",
      ".validator(submitClientResponseSchema)",
      "z.strictObject({ token: clientResponseTokenSchema })",
      "z.strictObject({ id: z.uuid() })",
    ])
      expect(source).toContain(fragment);
  });
  it("keeps staff operations Admin-only and public responses no-store with generic failures", () => {
    expect(source).toContain("requireStaffActor(getRequest())");
    expect(source).toContain('actor.role !== "Admin"');
    expect(source).toContain('currentDataMode() !== "production"');
    expect(source).toContain('setResponseHeader("Cache-Control", "private, no-store")');
    expect(source).toContain('setResponseHeader("Referrer-Policy", "no-referrer")');
    expect(source).not.toContain("error.message");
    expect(source).not.toContain("String(error");
  });
});
