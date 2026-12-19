// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
  }) => <a href={to.replace("$id", params?.id ?? "")}>{children}</a>,
}));

import {
  DemoClientDetail,
  DemoCorporateChangeDetailScreen,
  DemoCorporateChangeListScreen,
  DemoTodayScreen,
  DemoImportsScreen,
  DemoIncorporationDetailScreen,
  DemoIncorporationListScreen,
  DemoWorkQueueScreen,
} from "./demo-screens";

afterEach(cleanup);

describe("DemoTodayScreen and DemoClientDetail", () => {
  it("shows the simplified four-group action home with paused reminders and workspace links", () => {
    render(<DemoTodayScreen />);
    expect(screen.getByRole("heading", { level: 1, name: "今日工作" })).toBeTruthy();
    expect(screen.getByText(/所有提醒保持暫停/)).toBeTruthy();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "今天需要你",
      "等待客戶",
      "可準備交件",
      "需要管理層",
    ]);
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    const crestviewCard = screen.getByRole("article", {
      name: /Crestview Logistics Limited/,
    });
    expect(within(crestviewCard).getByRole("link", { name: "開始覆核" })).toBeTruthy();
    expect(within(crestviewCard).getByRole("link", { name: "公司檔案" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "等待客戶" }));
    expect(screen.getByText("Delta Bloom Ventures Limited")).toBeTruthy();
    expect(screen.getByRole("link", { name: "跟進文件" })).toBeTruthy();
  });

  it("shows the guided company workspace with one next step and focused sections", () => {
    const returnTo = "/today?view=awaitingMyReview&q=%E6%B5%B7%E6%B8%AF&sort=deadline";
    render(<DemoClientDetail clientId="c-crestview" returnTo={returnTo} />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Crestview Logistics Limited" }),
    ).toBeTruthy();
    expect(screen.getByRole("region", { name: "下一步" })).toBeTruthy();
    expect(screen.getByText(/提醒保持暫停/)).toBeTruthy();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "概覽",
      "周年申報",
      "文件",
      "付款",
      "公司變更",
      "歷史",
    ]);
    expect(screen.getByText("Samuel Cheng · +852 9555 1122")).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回今日工作" }).getAttribute("href")).toBe(returnTo);

    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(screen.getByText("Signed NAR1")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "公司變更" }));
    expect(screen.getByText(/更改註冊辦事處地址/)).toBeTruthy();
  });

  it("keeps registration work out of the annual-return section", () => {
    render(<DemoClientDetail clientId="c-summit" />);
    fireEvent.click(screen.getByRole("tab", { name: "周年申報" }));
    expect(screen.getByRole("link", { name: "開啟周年申報案件" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "開啟公司註冊" })).toBeNull();
  });
});

describe("DemoWorkQueueScreen", () => {
  it("starts on my work, then filters the team queue by search, SLA and priority with case links", () => {
    render(<DemoWorkQueueScreen />);

    expect(screen.getByRole("heading", { level: 1, name: "工作隊列" })).toBeTruthy();
    expect(screen.getByText(/以下是示範工作隊列/)).toBeTruthy();
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    expect(screen.queryByText("Aurora Trading Limited")).toBeNull();
    expect(screen.getByRole("link", { name: "內部覆核周年申報" }).getAttribute("href")).toBe(
      "/annual-returns/ar-crestview",
    );

    fireEvent.click(screen.getByRole("button", { name: "團隊隊列" }));
    expect(screen.getAllByText("Aurora Trading Limited").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "準備股份轉讓文件" }).getAttribute("href")).toBe(
      "/corporate-changes/cc-aurora-share",
    );

    fireEvent.change(screen.getByPlaceholderText("搜尋案件或工作類型"), {
      target: { value: "Delta" },
    });
    expect(screen.getByText("Delta Bloom Ventures Limited")).toBeTruthy();
    expect(screen.queryByText("Aurora Trading Limited")).toBeNull();

    fireEvent.change(screen.getByPlaceholderText("搜尋案件或工作類型"), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByLabelText("按 SLA 狀態篩選"), {
      target: { value: "breach" },
    });
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    expect(screen.queryByText("Delta Bloom Ventures Limited")).toBeNull();
    expect(screen.getByRole("link", { name: "追收 Signed NAR1" }).getAttribute("href")).toBe(
      "/annual-returns/ar-crestview",
    );

    fireEvent.change(screen.getByLabelText("按 SLA 狀態篩選"), {
      target: { value: "all" },
    });
    fireEvent.change(screen.getByLabelText("按優先次序篩選"), {
      target: { value: "high" },
    });
    expect(screen.queryByText("Harbour Pixel Studio Limited")).toBeNull();
    fireEvent.change(screen.getByLabelText("按優先次序篩選"), {
      target: { value: "all" },
    });
    fireEvent.change(screen.getByLabelText("按負責同事篩選"), {
      target: { value: "unassigned" },
    });
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();
    expect(within(screen.getByRole("article")).getByText("未分配")).toBeTruthy();
  });

  it("groups triage, summarizes page workload, and resets collapsible filters in one step", () => {
    render(<DemoWorkQueueScreen />);
    fireEvent.click(screen.getByRole("button", { name: "團隊隊列" }));

    expect(screen.getByRole("heading", { level: 2, name: "團隊分流" })).toBeTruthy();
    for (const label of ["收據或回件異常", "已逾時", "未分配", "等客戶回覆", "公司內部跟進"])
      expect(screen.getByRole("heading", { level: 2, name: label })).toBeTruthy();
    expect(screen.getByText(/此示範頁共 7 項 · 未分配 1 項/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "此示範頁工作量摘要" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /等客戶回覆/ }));
    expect(screen.getByRole("button", { name: /等客戶回覆/ }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByText("Delta Bloom Ventures Limited")).toBeTruthy();
    expect(screen.queryByText("Crestview Logistics Limited")).toBeNull();
    expect(screen.getByText("分流：等客戶回覆")).toBeTruthy();

    const advanced = screen.getByText("進階篩選").closest("details") as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    fireEvent.change(screen.getByLabelText("按優先次序篩選"), {
      target: { value: "high" },
    });
    expect(screen.getByText("優先次序：高")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重設篩選" }));
    expect(screen.queryByText("優先次序：高")).toBeNull();
    expect(screen.queryByText("分流：等客戶回覆")).toBeNull();
    expect(screen.getByRole("button", { name: "團隊隊列" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(screen.getByRole("heading", { level: 2, name: "收據或回件異常" })).toBeTruthy();
  });
});

describe("DemoIncorporationListScreen and detail", () => {
  it("filters the case list by search and status and links to a case detail", () => {
    render(<DemoIncorporationListScreen />);

    expect(screen.getByRole("heading", { level: 1, name: "公司註冊" })).toBeTruthy();
    expect(screen.getByText(/以下是示範公司註冊案件/)).toBeTruthy();
    expect(screen.getByText("Violet Harbour Technology Limited")).toBeTruthy();
    expect(screen.getByText("Amber Field Studio Limited")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /開始公司註冊/ })).toBeNull();

    const search = screen.getByLabelText("搜尋公司註冊案件");
    fireEvent.change(search, { target: { value: "Violet" } });
    expect(screen.getByText("Violet Harbour Technology Limited")).toBeTruthy();
    expect(screen.queryByText("Amber Field Studio Limited")).toBeNull();

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("按公司註冊狀態篩選"), {
      target: { value: "Ready to file" },
    });
    expect(screen.getByText("Amber Field Studio Limited")).toBeTruthy();
    expect(screen.queryByText("Violet Harbour Technology Limited")).toBeNull();
    expect(screen.getByRole("link", { name: "開啟" }).getAttribute("href")).toBe(
      "/incorporation/inc-amber-field",
    );
  });

  it("shows a read-only incorporation detail with checklist statuses and no advancing controls", () => {
    render(<DemoIncorporationDetailScreen caseId="inc-violet-harbour" />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Violet Harbour Technology Limited" }),
    ).toBeTruthy();
    expect(screen.getByText("待收文件")).toBeTruthy();
    expect(screen.getAllByText(/NNC1/).length).toBeGreaterThan(0);
    expect(screen.getByText(/示範模式不能推進狀態/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /推進至/ })).toBeNull();
  });
});

describe("DemoCorporateChangeListScreen and detail", () => {
  it("filters corporate changes by type and search and links to a change request", () => {
    render(<DemoCorporateChangeListScreen />);

    expect(screen.getByRole("heading", { level: 1, name: "公司變更" })).toBeTruthy();
    expect(screen.getByText(/以下是示範公司變更申請/)).toBeTruthy();
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    expect(screen.getByText("Delta Bloom Ventures Limited")).toBeTruthy();
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /新增申請/ })).toBeNull();

    fireEvent.change(screen.getByLabelText("按公司變更類別篩選"), {
      target: { value: "share_transfer" },
    });
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();
    expect(screen.queryByText("Delta Bloom Ventures Limited")).toBeNull();
    expect(screen.getByRole("link", { name: "Aurora Trading Limited" }).getAttribute("href")).toBe(
      "/corporate-changes/cc-aurora-share",
    );

    fireEvent.change(screen.getByLabelText("按公司變更類別篩選"), {
      target: { value: "all" },
    });
    fireEvent.change(screen.getByLabelText("搜尋公司變更申請"), {
      target: { value: "Harbour" },
    });
    expect(screen.getByText("Harbour Pixel Studio Limited")).toBeTruthy();
    expect(screen.queryByText("Crestview Logistics Limited")).toBeNull();
  });

  it("shows read-only corporate change detail and checklist without action buttons", () => {
    render(<DemoCorporateChangeDetailScreen requestId="cc-aurora-share" returnTo="/work-queue" />);

    expect(screen.getByRole("heading", { level: 1, name: "公司變更申請" })).toBeTruthy();
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();
    expect(screen.getAllByText("股份轉讓").length).toBeGreaterThan(0);
    expect(screen.getByText("HKD 4,500")).toBeTruthy();
    expect(screen.getByText("可遞交")).toBeTruthy();
    expect(screen.getByText("1,000 股")).toBeTruthy();
    expect(screen.getByText(/轉讓文書/)).toBeTruthy();
    expect(screen.getByText(/示範模式不能完成或取消申請/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "完成" })).toBeNull();
    expect(screen.queryByRole("button", { name: "取消申請" })).toBeNull();
    expect(screen.getByRole("link", { name: "返回" }).getAttribute("href")).toBe("/work-queue");
    expect(screen.getByRole("region", { name: "下一步" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "申請資料" }));
    expect(screen.getByText("Pacific Demo Holdings Limited")).toBeTruthy();
    expect(screen.getByText("HKD 100,000")).toBeTruthy();
    expect(screen.getByText("印花稅")).toBeTruthy();
  });
});

describe("DemoImportsScreen", () => {
  it("shows a labelled read-only preview that filters by disposition and search and links to client records", () => {
    render(<DemoImportsScreen />);

    expect(screen.getByRole("heading", { level: 1, name: "月表匯入" })).toBeTruthy();
    expect(screen.getByText(/以下是示範月表預覽/)).toBeTruthy();
    expect(
      screen.getByRole("heading", { name: "DEMO-NAR-Monthly-2026-08.xlsx · 8.2026" }),
    ).toBeTruthy();
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /套用/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /衝突/ }));
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    expect(screen.queryByText("Aurora Trading Limited")).toBeNull();
    expect(screen.getByText("另一個示範匯入已修改此公司。")).toBeTruthy();
    expect(screen.getByRole("link", { name: "查看示範客戶" }).getAttribute("href")).toBe(
      "/clients/c-crestview",
    );

    fireEvent.click(screen.getByRole("button", { name: /全部/ }));
    fireEvent.change(screen.getByLabelText("搜尋示範匯入列"), {
      target: { value: "Harbour" },
    });
    expect(screen.getByText("Harbour Pixel Studio Limited")).toBeTruthy();
    expect(screen.queryByText("Crestview Logistics Limited")).toBeNull();

    fireEvent.change(screen.getByLabelText("搜尋示範匯入列"), {
      target: { value: "zzz-no-match" },
    });
    expect(screen.getByText("沒有符合的示範匯入列。")).toBeTruthy();
  });
});
