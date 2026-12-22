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

  it("shows only the Chinese text of a validation issue list, never its JSON", () => {
    const issues = [
      { code: "custom", message: "請輸入獲委任人士的姓名。", path: ["newOfficerName"] },
      { code: "custom", message: "請輸入獲委任人士的姓名。", path: ["other"] },
      { code: "too_small", message: "String must contain at least 1 character(s)", path: ["x"] },
    ];
    expect(userErrorMessage(new Error(JSON.stringify(issues, null, 2)))).toBe(
      "請輸入獲委任人士的姓名。",
    );
    expect(userErrorMessage(new Error(JSON.stringify([issues[2]])), "未能儲存。")).toBe(
      "未能儲存。",
    );
  });

  it.each([
    ["Unsupported extension for signed_form documents.", "不支援"],
    ["Content type does not match the file extension.", "格式"],
    ["Document size must be between 1 and 10485760 bytes.", "10 MB"],
    ["Uploaded checksum does not match intent.", "重新上載"],
    ["Case does not belong to the company.", "不屬於"],
    ["Checklist item does not belong to the case.", "不屬於"],
    ["Officer has already ceased; the recorded cessation date is kept.", "已離任"],
    ["Payment already reviewed", "已覆核"],
    ["A different Admin must review the payment", "另一位管理員"],
    ["Payment reference already used", "付款參考編號"],
    ["Credit exceeds available invoice balance", "尚欠餘額"],
    ["Received date cannot be in the future", "收款日期"],
    ["Invoice has active payments or credit notes", "不能作廢"],
    ["Invoice balance unavailable", "餘額"],
    [
      "Stripe checkout cs_test_123 was created for a superseded reservation and could not be expired; expire it in the Stripe dashboard.",
      "cs_test_123",
    ],
  ])("tells the user what to fix for %s", (message, expected) => {
    expect(userErrorMessage(new Error(message))).toContain(expected);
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

  it("keeps the Chinese reasons of a refused case step and drops the English lead-in", () => {
    expect(
      userErrorMessage(
        new Error("Cannot prepare/approve annual return case: 尚欠文件。 款項未清。"),
      ),
    ).toBe("未能更新案件：尚欠文件。 款項未清。");
    expect(
      userErrorMessage(
        new Error("Cannot complete annual return case: Filing reference is required."),
      ),
    ).toBe("未能更新案件：必須先填寫遞交編號。");
    expect(userErrorMessage(new Error("Completed annual return cases are locked."))).toBe(
      "案件已完成並鎖定，不能再更改。",
    );
  });
});
