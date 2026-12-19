import { beforeEach, describe, expect, it } from "vitest";

import { resetAnnualReturnCasesForTest } from "@/lib/annual-return-store";
import { resetClientPortalStoreForTest } from "@/lib/client-portal-store";

import { resolveDemoQuickSearchRecent, searchDemoRecords } from "./demo-quick-search";

const context = { currentHref: "/today", dataMode: "demo" as const };

beforeEach(() => {
  resetAnnualReturnCasesForTest();
  resetClientPortalStoreForTest();
});

describe("demo quick search", () => {
  it("returns typed fixture records across companies, cases and documents", () => {
    const groups = searchDemoRecords("Aurora", context);

    expect(groups.company[0]).toMatchObject({
      kind: "company",
      title: "Aurora Trading Limited",
      status: "有效",
      ownerName: "Mandy Lee",
    });
    expect(groups.company[0]?.nextStep).toBeTruthy();
    expect(groups["annual-return"][0]).toMatchObject({
      kind: "annual-return",
      title: "Aurora Trading Limited",
    });
    expect(groups["annual-return"][0]?.nextStep).toBeTruthy();
    expect(groups["corporate-change"]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "corporate-change",
          title: "Aurora Trading Limited",
          subtitle: "股份轉讓",
          ownerName: "Amy Chan",
        }),
      ]),
    );
    expect(groups["corporate-change"][0]?.nextStep).toBeTruthy();
    expect(groups.company[0]?.href).toBe("/clients/c-aurora?returnTo=%2Ftoday");

    const documents = searchDemoRecords("signed-nar1", context).document;
    expect(documents.length).toBeGreaterThan(0);
    const rejectedNar1 = documents.find((document) => document.title === "signed-nar1.pdf");
    expect(rejectedNar1).toMatchObject({
      kind: "document",
      title: "signed-nar1.pdf",
      status: "已退回",
    });
    expect(rejectedNar1?.subtitle).toContain("Delta Bloom Ventures Limited");
    expect(rejectedNar1?.href).toContain("/documents?caseId=ar-delta");
  });

  it("matches CR numbers, service labels and document filenames", () => {
    expect(searchDemoRecords("DEMO-CR-1004", context).company[0]?.title).toBe(
      "Harbour Pixel Studio Limited",
    );
    expect(
      searchDemoRecords("股份轉讓", context)["corporate-change"].map((item) => item.title),
    ).toContain("Aurora Trading Limited");
    expect(searchDemoRecords("updated-scr", context).document.length).toBeGreaterThan(0);
    expect(searchDemoRecords("zzz-no-such-record", context).company).toEqual([]);
    expect(
      Object.values(searchDemoRecords("   ", context)).every((results) => results.length === 0),
    ).toBe(true);
  });

  it("resolves recent route identifiers without storing labels", () => {
    expect(
      resolveDemoQuickSearchRecent({ kind: "company", id: "c-crestview" }, context),
    ).toMatchObject({
      title: "Crestview Logistics Limited",
      href: "/clients/c-crestview?returnTo=%2Ftoday",
    });
    expect(
      resolveDemoQuickSearchRecent({ kind: "annual-return", id: "ar-delta" }, context),
    ).toMatchObject({
      title: "Delta Bloom Ventures Limited",
    });
    expect(
      resolveDemoQuickSearchRecent({ kind: "incorporation", id: "inc-violet-harbour" }, context),
    ).toMatchObject({ title: "Violet Harbour Technology Limited" });
    expect(
      resolveDemoQuickSearchRecent({ kind: "corporate-change", id: "cc-aurora-share" }, context),
    ).toMatchObject({ title: "Aurora Trading Limited", subtitle: "股份轉讓" });
    expect(resolveDemoQuickSearchRecent({ kind: "company", id: "missing" }, context)).toBeNull();
    expect(resolveDemoQuickSearchRecent({ kind: "page", id: "/today" }, context)).toBeNull();
  });
});
