import { describe, expect, it } from "vitest";

import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { returnLabel } from "./return-label";

const id = "10000000-0000-0000-0000-000000000001";

describe("returnLabel", () => {
  it.each([
    ["/today?view=awaitingMyReview", "返回主頁"],
    ["/work-queue?group=overdue", "返回工作"],
    ["/clients?q=aurora", "返回客戶清單"],
    [`/clients/${id}`, "返回客戶"],
    ["/documents?caseId=x", "返回文件"],
    ["/payments", "返回付款"],
    ["/dashboard", "返回總覽"],
    ["/operations?tab=portfolio", "返回客戶組合"],
    ["/operations", "返回系統運作"],
    ["/annual-returns", "返回周年申報"],
    [`/annual-returns/${id}`, "返回周年申報案件"],
  ])("names where %s goes", (path, label) => {
    expect(returnLabel(path)).toBe(label);
  });

  it("falls back for anything unknown", () => {
    expect(returnLabel("/somewhere", "返回客戶清單")).toBe("返回客戶清單");
    expect(returnLabel("")).toBe("返回");
  });
});

describe("caseReturnPath covers every staff list and detail screen", () => {
  it.each([
    "/documents?caseId=abc",
    "/payments",
    "/dashboard",
    "/imports",
    "/whatsapp",
    "/whatsapp/automation",
    `/annual-returns/${id}`,
    `/incorporation/${id}?returnTo=%2Ftoday`,
    `/corporate-changes/${id}`,
  ])("keeps %s", (path) => {
    expect(caseReturnPath(path)).toBe(path);
  });

  it.each([
    "/settings",
    "/admin",
    "/portal",
    "/annual-returns/not-a-uuid",
    `/annual-returns/${id}/extra`,
    `//evil.example/annual-returns/${id}`,
    "https://evil.example/documents",
  ])("rejects %s", (path) => {
    expect(caseReturnPath(path)).toBe("/annual-returns");
  });
});
