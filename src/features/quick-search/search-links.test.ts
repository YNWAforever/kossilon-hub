import { describe, expect, it } from "vitest";

import { buildDocumentSearchHref, buildQuickSearchHref } from "./search-links";

const productionClientId = "10000000-0000-4000-8000-000000000001";

describe("quick search links", () => {
  it("preserves the exact case return context in demo and production", () => {
    const today = "/today?view=awaitingMyReview&q=%E6%B5%B7%E6%B8%AF&sort=deadline";
    const demoHref = buildQuickSearchHref("annual-return", "ar-delta", {
      currentHref: today,
      dataMode: "demo",
    });
    expect(new URL(demoHref, "https://local.test").pathname).toBe("/annual-returns/ar-delta");
    expect(new URL(demoHref, "https://local.test").searchParams.get("returnTo")).toBe(today);

    const productionHref = buildQuickSearchHref("corporate-change", "change-1", {
      currentHref: `/clients/${productionClientId}?returnTo=%2Ftoday`,
      dataMode: "production",
    });
    expect(new URL(productionHref, "https://local.test").searchParams.get("returnTo")).toBe(
      `/clients/${productionClientId}?returnTo=%2Ftoday`,
    );
  });

  it("preserves demo client workspaces for demo cases while keeping production strict", () => {
    const demoClientHref = `/clients/c-crestview?returnTo=${encodeURIComponent("/today")}`;
    const demoCaseHref = buildQuickSearchHref("incorporation", "inc-violet-harbour", {
      currentHref: demoClientHref,
      dataMode: "demo",
    });
    expect(new URL(demoCaseHref, "https://local.test").searchParams.get("returnTo")).toBe(
      demoClientHref,
    );

    const productionCaseHref = buildQuickSearchHref("incorporation", "inc-1", {
      currentHref: "/clients/c-crestview",
      dataMode: "production",
    });
    expect(new URL(productionCaseHref, "https://local.test").searchParams.has("returnTo")).toBe(
      false,
    );
  });

  it("builds company, page and document folder links without widening return targets", () => {
    expect(
      buildQuickSearchHref("company", "c-crestview", {
        currentHref: "/today?view=chaseToday",
        dataMode: "demo",
      }),
    ).toBe("/clients/c-crestview?returnTo=%2Ftoday%3Fview%3DchaseToday");
    // Search from 文件 keeps 文件 as the Back target (it used to be dropped).
    expect(
      buildQuickSearchHref("company", productionClientId, {
        currentHref: "/documents?q=proof",
        dataMode: "production",
      }),
    ).toBe(`/clients/${productionClientId}?returnTo=%2Fdocuments%3Fq%3Dproof`);
    expect(
      buildQuickSearchHref("company", productionClientId, {
        currentHref: "/settings",
        dataMode: "production",
      }),
    ).toBe(`/clients/${productionClientId}`);
    expect(
      buildQuickSearchHref("page", "/corporate-changes", {
        currentHref: "/today",
        dataMode: "demo",
      }),
    ).toBe("/corporate-changes");
    expect(
      buildQuickSearchHref("page", "//evil.example", {
        currentHref: "/today",
        dataMode: "demo",
      }),
    ).toBe("/today");

    const documentHref = buildDocumentSearchHref({
      caseId: "ar-delta",
      fileName: "fps receipt.pdf",
    });
    const url = new URL(documentHref, "https://local.test");
    expect(url.pathname).toBe("/documents");
    expect(url.searchParams.get("caseId")).toBe("ar-delta");
    expect(url.searchParams.get("q")).toBe("fps receipt.pdf");
  });
});
