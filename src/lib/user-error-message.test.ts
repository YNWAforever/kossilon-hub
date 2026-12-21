import { describe, expect, it } from "vitest";

import { GENERIC_ERROR_MESSAGE, userErrorMessage } from "./user-error-message";

describe("userErrorMessage", () => {
  it("maps authz prefixes and HTTP statuses", () => {
    expect(userErrorMessage(new Error("Forbidden: Admin access required."))).toBe(
      "你沒有權限進行此操作。如有需要，請聯絡管理員。",
    );
    expect(userErrorMessage(new Error("Unauthorized: verified session required."))).toBe(
      "登入狀態已失效，請重新登入。",
    );
    expect(userErrorMessage({ status: 403, message: "" })).toContain("沒有權限");
    expect(userErrorMessage({ statusCode: 401 })).toContain("登入狀態已失效");
  });

  it("translates a joined list of completion blockers", () => {
    const joined =
      "2 required checklist items are not verified. Payment must be marked as received. Filing reference is required.";
    expect(userErrorMessage(new Error(joined))).toBe(
      "尚有 2 項必要清單項目未核對。必須先將付款標記為已收款。必須先填寫遞交編號。",
    );
    expect(userErrorMessage(new Error("1 required checklist item is not verified."))).toBe(
      "尚有 1 項必要清單項目未核對。",
    );
  });

  it("maps missing-record and network failures", () => {
    expect(userErrorMessage(new Error("Annual return case not found."))).toContain(
      "找不到相關記錄",
    );
    expect(userErrorMessage(new TypeError("Failed to fetch"))).toContain("網絡連線中斷");
  });

  it("passes Chinese messages through unchanged", () => {
    expect(userErrorMessage(new Error("請重新預覽。"))).toBe("請重新預覽。");
  });

  it("never leaks unknown English text", () => {
    expect(userErrorMessage(new Error("DOCUMENTS_BUCKET requires a Workers R2 binding."))).toBe(
      GENERIC_ERROR_MESSAGE,
    );
    expect(userErrorMessage(new Error("Payment must be marked as received. Something odd."))).toBe(
      GENERIC_ERROR_MESSAGE,
    );
    expect(userErrorMessage(new Error("boom"), "未能儲存聯絡人。")).toBe("未能儲存聯絡人。");
    expect(userErrorMessage(null, "未能儲存。")).toBe("未能儲存。");
    expect(userErrorMessage(undefined)).toBe(GENERIC_ERROR_MESSAGE);
  });
});
