import { describe, expect, it } from "vitest";

import { allowedQuickPages, searchQuickPages } from "./pages";

describe("quick search pages", () => {
  it("shows role-allowed destinations with Admin tools available only to Admin", () => {
    expect(searchQuickPages("whatsapp", "Admin").map((page) => page.id)).toEqual([
      "/whatsapp",
      "/whatsapp/automation",
    ]);
    expect(searchQuickPages("設定", "Admin").map((page) => page.id)).toEqual(["/settings"]);
    expect(searchQuickPages("設定", "Staff")).toEqual([]);
    expect(searchQuickPages("月表", "Manager")).toEqual([]);
    expect(searchQuickPages("總覽", "Manager").map((page) => page.id)).toEqual(["/dashboard"]);
    expect(allowedQuickPages("Client").map((page) => page.id)).toEqual(["/documents", "/portal"]);
  });

  it("respects hidden capability paths and returns concise empty-query suggestions", () => {
    expect(
      searchQuickPages("whatsapp", "Admin", {
        hiddenTo: new Set(["/whatsapp", "/whatsapp/automation"]),
      }),
    ).toEqual([]);
    expect(searchQuickPages("", "Staff", { limit: 2 }).map((page) => page.id)).toEqual([
      "/today",
      "/clients",
    ]);
    expect(allowedQuickPages("Staff").map((page) => page.id)).not.toContain("/admin");
  });

  it("matches multiple tokens, descriptions, English keywords and paths", () => {
    expect(searchQuickPages("公司 變更", "Admin").map((page) => page.id)).toContain(
      "/corporate-changes",
    );
    expect(searchQuickPages("SLA", "Admin").map((page) => page.id)).toContain("/work-queue");
    expect(searchQuickPages("clients", "Admin").map((page) => page.id)).toContain("/clients");
    expect(searchQuickPages("NAR1", "Admin").map((page) => page.id)).toContain("/annual-returns");
    expect(searchQuickPages("/documents", "Admin").map((page) => page.id)).toContain("/documents");
  });
});
