import { defaultParseSearch } from "@tanstack/react-router";
import { describe, expect, it } from "vitest";
import { boardSearchFromUrl } from "@/features/annual-return/board-filters";
import { dailyViewSearch } from "@/features/annual-return/daily-view-state";
import { clientRegisterSearch } from "@/features/clients/register-view-state";
import { portfolioSearch } from "@/features/operations/portfolio";
import { searchTextFromUrl } from "./search-text-from-url";

// The router reads `?q=1200001` as a number. That is what a typed or shared link
// to a CR or BR number looks like, and it failed the 客戶 page with a 500.
describe("an all-digit search term in a link", () => {
  const link = defaultParseSearch("?q=1200001&view=portfolio");

  it("is a number by the time a page sees it", () => {
    expect(link).toMatchObject({ q: 1200001 });
  });

  it.each([
    ["客戶", () => clientRegisterSearch(link).q],
    ["周年申報", () => boardSearchFromUrl(link).q],
    ["主頁", () => dailyViewSearch(link).q],
    ["系統運作", () => (portfolioSearch(link) as { q?: string }).q],
  ])("still searches on %s", (_page, read) => {
    expect(read()).toBe("1200001");
  });

  it("leaves repeated or structured values for the page to refuse", () => {
    expect(searchTextFromUrl(["a", "b"])).toEqual(["a", "b"]);
    expect(searchTextFromUrl(undefined)).toBeUndefined();
    expect(searchTextFromUrl("Harbour")).toBe("Harbour");
  });
});
