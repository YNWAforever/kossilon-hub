// @vitest-environment jsdom
import type { ReactNode } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  Link: ({
    children,
    to,
    params,
    search,
    ...props
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
    search?: Record<string, string>;
  }) => (
    <a
      href={to.replace("$id", params?.id ?? "")}
      data-search={JSON.stringify(search ?? {})}
      {...props}
    >
      {children}
    </a>
  ),
}));

import { CompanyWorkspaceShell } from "./company-workspace";

afterEach(cleanup);

function workspace() {
  return (
    <CompanyWorkspaceShell
      title="Guided Company Limited"
      crNumber="1234567"
      brNumber="12345678-000"
      statusLabel="有效"
      ownerName="Mei Lam"
      teamName="Filing Team"
      nextStep={{
        title: "繼續處理周年申報",
        description: "先核對缺少的文件。",
        dueLabel: "尚餘 4 日",
        urgency: "soon",
        steps: [
          { label: "確認公司資料", state: "done" },
          { label: "收集文件", state: "current" },
          { label: "完成及歸檔", state: "upcoming" },
        ],
        action: {
          label: "開啟下一個案件",
          target: { kind: "annual-return", id: "case-1", returnTo: "/clients/company-1" },
        },
      }}
      sections={[
        { key: "overview", label: "概覽", content: <p>Overview content</p> },
        { key: "filings", label: "周年申報", content: <p>Filings content</p> },
        { key: "documents", label: "文件", content: <p>Documents content</p> },
        { key: "payments", label: "付款", content: <p>Payments content</p> },
        { key: "changes", label: "公司變更", content: <p>Changes content</p> },
        { key: "history", label: "歷史", content: <p>History content</p> },
      ]}
    />
  );
}

describe("CompanyWorkspaceShell", () => {
  it("puts one next-step panel above six focused sections and mounts only the active section", () => {
    render(workspace());
    expect(screen.getByRole("heading", { level: 1, name: "Guided Company Limited" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "下一步" }).textContent).toContain(
      "繼續處理周年申報",
    );
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "概覽",
      "周年申報",
      "文件",
      "付款",
      "公司變更",
      "歷史",
    ]);
    expect(screen.getByRole("tablist", { name: "公司工作台分區" })).toBeTruthy();
    for (const tab of screen.getAllByRole("tab")) {
      const controls = tab.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      expect(document.getElementById(controls!)).toBeTruthy();
    }
    expect(screen.getByText("Overview content")).toBeTruthy();
    expect(screen.queryByText("Documents content")).toBeNull();
    expect(screen.getByRole("link", { name: /開啟下一個案件/ }).getAttribute("href")).toBe(
      "/annual-returns/case-1",
    );

    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(screen.getByText("Documents content")).toBeTruthy();
    expect(screen.queryByText("Overview content")).toBeNull();
    expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("true");
  });

  it("supports arrow-key section navigation and keeps status metadata", () => {
    render(workspace());
    const overview = screen.getByRole("tab", { name: "概覽" });
    overview.focus();
    fireEvent.keyDown(overview, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "周年申報" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("Filings content")).toBeTruthy();
    expect(screen.getByText("CR 1234567 · BR 12345678-000")).toBeTruthy();
  });
});
