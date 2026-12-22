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

  it.each([
    [
      "Only assigned staff, reviewers, team managers, or admins can update this case.",
      "只有負責同事、覆核人、團隊經理或管理員可以更新此案件。",
    ],
    [
      "Only admins, team managers, or assigned reviewers can complete annual return cases.",
      "只有管理員、團隊經理或案件覆核人可以完成案件。",
    ],
    ["Inactive users cannot update annual return cases.", "此帳戶已停用，不能更新案件。"],
    [
      "This company already has a case for 2026. Complete it before opening the next annual return.",
      "此客戶已有未完成的周年申報案件，請先完成該案件，再開立下一年度。",
    ],
    ["This company already has a case for 2026.", "此客戶已有同一年度的周年申報案件。"],
    ["Actual positive fee and invoice reference are required.", "請輸入大於 0 的費用及發票編號。"],
    ["Annual return case note cannot be empty.", "請先輸入備註內容。"],
    ["Annual return case note cannot exceed 2000 characters.", "備註不能超過 2000 字。"],
    [
      "Verified checklist items require a document.",
      "須先有屬於此案件並已核對的文件，才可核對此項。",
    ],
    [
      "Payment received requires a payment proof document.",
      "須先在付款頁記錄及批准涵蓋全數發票金額的付款憑證，才可標記為已付款。",
    ],
    ["Filing receipt has already been accepted.", "此案件已登記遞交回條，不能更改。"],
    [
      "Filing proof requires a same-case verified filing confirmation document.",
      "回條文件須屬於此案件並已核對。",
    ],
    ["Document has already been reviewed.", "文件已由其他同事覆核，請重新載入。"],
    [
      "Document was submitted for a different checklist item.",
      "此文件是為另一清單項目提交，請選擇相應項目。",
    ],
    ["Checklist evidence requires a checklist item.", "請先選擇此文件對應的清單項目。"],
    [
      "Document safety is unverified, so it cannot be approved or rejected until a genuine scan completes.",
      "文件尚未完成安全掃描，暫不能覆核。",
    ],
    ["Document version changed or was superseded.", "文件已有新版本，請重新載入。"],
    [
      "Manual submission time must follow approval and cannot be in the future.",
      "實際提交時間須在套件批准之後，且不能遲於現在。",
    ],
    [
      "Case evidence changed or current preview is missing. Refresh before approval/preparation.",
      "案件資料已更新，請重新載入後再批准或準備套件。",
    ],
    ["Approved document version changed.", "已批准的文件有新版本，請重新覆核套件。"],
    [
      "Approval version changed; refresh preview.",
      "案件資料剛有更新，已重新載入套件。請核對後再批准。",
    ],
    [
      "Package evidence changed or is not ready for approval.",
      "套件資料已更改或仍有事項未處理，請核對後再批准。",
    ],
    [
      "An existing package is outstanding. Reconcile or withdraw it first.",
      "已有未完成的套件，請先核對回件或撤回該套件。",
    ],
    [
      "Approved package is stale. Re-review current evidence and approve again.",
      "已批准的套件不再符合現時資料，請重新覆核及批准。",
    ],
    ["Package needs human reconciliation before release.", "套件交件結果未明，請先人手核對。"],
    [
      "Export the approved package before recording manual submission.",
      "請先匯出已批准的套件，再記錄人工提交。",
    ],
    ["Only a current unsubmitted package can be withdrawn.", "只可撤回現時仍未提交的套件。"],
    [
      "Unmatched manifest needs investigation; it cannot be reconciled as matching.",
      "回件清單與套件不符，請先查明原因。",
    ],
    ["Owner and reviewer must be different users.", "負責同事及覆核人不能是同一人。"],
    ["Assignment version changed. Refresh preview.", "分配資料已更新，請重新載入。"],
    ["Staff user is inactive, inconsistent or ineligible.", "所選同事已停用或不符合資格。"],
    [
      "A recovery is already pending or received; review that attempt first.",
      "已有補傳正在處理，請先覆核該次補傳。",
    ],
    [
      "Object is present; review its evidence before recovery.",
      "檔案仍然存在，請先核對，毋須補傳。",
    ],
    [
      "Checklist items cannot change after the request is Completed or Cancelled.",
      "申請已完成或取消，不能再更改清單。",
    ],
    [
      "Cannot transfer more shares than the transferor holds.",
      "轉讓股數不能多於轉讓人持有的股數。",
    ],
    ["Closed work items cannot be assigned.", "已完結的工作不能再分配。"],
    ["Queue changed; refresh this list before continuing.", "清單已更新，請重新載入後再繼續。"],
    ["Escalation was already acknowledged.", "此升級提示已由其他同事確認。"],
    ["Work item has no active escalation to acknowledge.", "此工作項目沒有待確認的升級提示。"],
    [
      "An override reason is required for a non-top or overloaded recommendation.",
      "選擇非首選或工作量已滿的同事時，請填寫原因。",
    ],
  ])("explains %s", (message, expected) => {
    expect(userErrorMessage(new Error(message))).toBe(expected);
  });
});
