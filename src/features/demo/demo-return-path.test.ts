import { describe, expect, it } from "vitest";

import { demoCaseReturnPath, demoClientCaseReturnPath } from "./demo-return-path";

describe("demo return paths", () => {
  it("keeps the strict production return paths and fallback", () => {
    expect(demoCaseReturnPath("/today?view=awaitingMyReview", "/incorporation")).toBe(
      "/today?view=awaitingMyReview",
    );
    expect(demoCaseReturnPath("/clients", "/incorporation")).toBe("/clients");
    expect(demoCaseReturnPath("https://external.invalid/private", "/incorporation")).toBe(
      "/incorporation",
    );
    expect(demoCaseReturnPath("/clients/not-a-uuid", "/corporate-changes")).toBe(
      "/corporate-changes",
    );
  });

  it("accepts exact demos client workspace paths without allowing nested traversal", () => {
    expect(demoCaseReturnPath("/clients/c-crestview")).toBe("/clients/c-crestview");
    expect(demoCaseReturnPath("/clients/c-crestview?returnTo=%2Ftoday")).toBe(
      "/clients/c-crestview?returnTo=%2Ftoday",
    );
    expect(demoCaseReturnPath("/clients/c-crestview/extra", "/work-queue")).toBe("/work-queue");
    expect(demoCaseReturnPath("//clients/c-crestview", "/work-queue")).toBe("/work-queue");
    expect(demoCaseReturnPath("/clients/c-crestview\\..\\admin", "/work-queue")).toBe(
      "/work-queue",
    );
  });

  it("builds a nested company return target for case links", () => {
    expect(demoClientCaseReturnPath("c-crestview", "/today")).toContain(
      "/clients/c-crestview?returnTo=",
    );
    expect(decodeURIComponent(demoClientCaseReturnPath("c-crestview", "/today"))).toBe(
      "/clients/c-crestview?returnTo=/today",
    );
    expect(demoClientCaseReturnPath("c-crestview", "/clients")).toBe("/clients/c-crestview");
    expect(demoClientCaseReturnPath("../admin", "/today")).toBe("/clients");
  });
});
