// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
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

import { DemoImportsScreen, DemoWorkQueueScreen } from "./demo-screens";

afterEach(cleanup);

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
    expect(screen.getByText("Aurora Trading Limited")).toBeTruthy();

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
