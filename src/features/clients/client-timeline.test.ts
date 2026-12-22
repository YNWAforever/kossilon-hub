import { describe, expect, it } from "vitest";
import { describeClientTimeline } from "./client-timeline";

describe("client timeline wording", () => {
  it.each([
    ["Client Harbour Ltd added to the register.", "已將 Harbour Ltd 加入客戶名冊。"],
    ["Updated registeredOffice, status.", "已更新註冊辦事處、狀態。"],
    ["Added contact Ivy Wong (主要聯絡人).", "已新增聯絡人 Ivy Wong（主要聯絡人）。"],
    ["Updated contact Ivy Wong (Director).", "已更新聯絡人 Ivy Wong（Director）。"],
    ["Removed contact Ivy Wong (Director).", "已移除聯絡人 Ivy Wong（Director）。"],
    ["Appointed Lee Siu Ming as director.", "已委任 Lee Siu Ming 為董事。"],
    ["Updated details for Lee Siu Ming (secretary).", "已更新 Lee Siu Ming（公司秘書）的資料。"],
    ["Ceased Lee Siu Ming as director.", "已終止 Lee Siu Ming 的董事任職。"],
    [
      "Recorded shareholding for Lee Siu Ming (1000 Ordinary shares).",
      "已記錄 Lee Siu Ming 的股權（1000 股 Ordinary）。",
    ],
    ["Ceased shareholding for Lee Siu Ming.", "已終止 Lee Siu Ming 的股權。"],
    ["Recorded significant controller Lee Siu Ming.", "已記錄重要控制人 Lee Siu Ming。"],
    [
      "Updated particulars for significant controller Lee Siu Ming.",
      "已更新重要控制人 Lee Siu Ming 的資料。",
    ],
    ["Ceased significant controller Lee Siu Ming.", "已終止重要控制人 Lee Siu Ming。"],
    [
      "Recorded inspection request from Inspector Wong (Companies Registry).",
      "已記錄 Inspector Wong（Companies Registry）的查閱要求。",
    ],
    ["Resolved inspection request from Inspector Wong.", "已處理 Inspector Wong 的查閱要求。"],
  ])("%s", (stored, shown) => {
    expect(describeClientTimeline(stored)).toBe(shown);
  });

  it("shows anything it does not recognise exactly as stored", () => {
    expect(describeClientTimeline("已收妥文件。")).toBe("已收妥文件。");
    expect(describeClientTimeline("Updated somethingNew.")).toBe("Updated somethingNew.");
  });
});
