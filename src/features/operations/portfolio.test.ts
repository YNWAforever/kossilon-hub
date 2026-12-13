import { describe, it, expect } from "vitest";
import { portfolioInput, portfolioScope, portfolioReturnPath, portfolioSearch } from "./portfolio";
import { defaultParseSearch } from "@tanstack/react-router";

const user = {
  active: true,
  authUserId: "internal",
  userId: "20000000-0000-0000-0000-000000000002",
  teamId: "10000000-0000-0000-0000-000000000001",
  role: "Staff" as const,
};
describe("portfolio request", () => {
  it("scopes the counts and items to verified staff even when a company is selected", () => {
    expect(portfolioScope(user)).toEqual({ visibleToUserId: user.userId, teamId: user.teamId });
    expect(portfolioScope({ ...user, role: "Manager" })).toEqual({ teamId: user.teamId });
    expect(portfolioScope({ ...user, role: "Admin" })).toEqual({});
    for (const actor of [
      { ...user, role: "Client" as const },
      { ...user, active: false },
      { ...user, teamId: null },
      { ...user, role: "Admin" as const, userId: null },
    ]) {
      expect(() => portfolioScope(actor)).toThrow(/Forbidden/);
    }
  });
  it("rejects authority fields, bad filters and unbounded queries", () => {
    expect(portfolioInput.parse({})).toEqual({ filter: "overview", page: 1, q: "" });
    for (const invalid of [
      { teamId: user.teamId },
      { actor: user },
      { includeFixtures: true },
      { page: 0 },
      { page: 2.5 },
      { companyId: "*" },
      { q: "x".repeat(201) },
      { filter: "send" },
    ]) {
      expect(portfolioInput.safeParse(invalid).success).toBe(false);
    }
  });
  it("round trips typed filters and numeric CR searches without carrying arbitrary redirect inputs", () => {
    const input = { q: "0012345", filter: "stalled" as const, page: 3 };
    const path = portfolioReturnPath(input);
    expect(path.startsWith("/operations?")).toBe(true);
    expect(portfolioSearch(defaultParseSearch(path.slice(path.indexOf("?"))))).toEqual({
      view: "portfolio",
      ...input,
    });
    expect(portfolioSearch({ view: "admin", returnTo: "//example.test" })).toEqual({});
  });
});
