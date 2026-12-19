// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CaseInlineActionPanel,
  CaseMetaItem,
  CaseNextActionToggle,
  CaseWorkspaceShell,
} from "./case-workspace";

afterEach(cleanup);

function Workspace() {
  const [open, setOpen] = useState(false);
  return (
    <CaseWorkspaceShell
      title="Guided Case Limited"
      subtitle="周年申報"
      backHref="/today?view=needs"
      backLabel="返回今日工作"
      meta={
        <>
          <CaseMetaItem label="狀態">待覆核</CaseMetaItem>
          <CaseMetaItem label="負責同事">Mei Lam</CaseMetaItem>
        </>
      }
      steps={[
        { label: "收集文件", state: "done" },
        { label: "核對文件", state: "current" },
        { label: "準備交件", state: "upcoming" },
      ]}
      nextStep={{
        title: "核對已收到的文件",
        description: "先處理尚未完成覆核的一項文件。",
        dueLabel: "尚餘 4 日",
        urgency: "soon",
        action: <CaseNextActionToggle open={open} onToggle={() => setOpen((value) => !value)} />,
        actionPanel: open ? (
          <CaseInlineActionPanel
            title="處理下一步"
            description="直接在這一區完成下一個動作。"
            onClose={() => setOpen(false)}
          >
            <p>下一步內容</p>
          </CaseInlineActionPanel>
        ) : undefined,
      }}
      sections={[
        { key: "work", label: "現在要做", content: <p>Work content</p> },
        { key: "details", label: "案件資料", content: <p>Details content</p> },
        { key: "records", label: "紀錄", content: <p>Records content</p> },
      ]}
    />
  );
}

describe("CaseWorkspaceShell", () => {
  it("shows the next step, summary, valid tabs and context-preserving back link", () => {
    render(<Workspace />);

    expect(screen.getByRole("heading", { level: 1, name: "Guided Case Limited" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回今日工作" }).getAttribute("href")).toBe(
      "/today?view=needs",
    );
    const summary = screen.getByRole("region", { name: "案件摘要" });
    expect(summary.textContent).toContain("待覆核");
    expect(summary.textContent).toContain("Mei Lam");
    expect(screen.getByRole("region", { name: "下一步" }).textContent).toContain(
      "核對已收到的文件",
    );
    expect(screen.getByText("Work content")).toBeTruthy();
    expect(screen.queryByText("Details content")).toBeNull();
    expect(screen.getByRole("tablist", { name: "案件分區" })).toBeTruthy();
    for (const tab of screen.getAllByRole("tab")) {
      const controls = tab.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      expect(document.getElementById(controls!)).toBeTruthy();
    }
    const toggleControls = screen
      .getByRole("button", { name: "處理下一步" })
      .getAttribute("aria-controls");
    expect(toggleControls).toBe("case-next-action");
    expect(document.getElementById("case-next-action")?.hasAttribute("hidden")).toBe(true);
  });

  it("opens and closes the inline next-step panel from the primary action", () => {
    render(<Workspace />);

    const toggle = screen.getByRole("button", { name: "處理下一步" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(screen.getByRole("button", { name: "收起下一步" }).getAttribute("aria-expanded")).toBe(
      "true",
    );
    const panel = screen.getByRole("region", { name: "下一步操作" });
    expect(within(panel).getByText("下一步內容")).toBeTruthy();
    fireEvent.click(within(panel).getByRole("button", { name: "收起" }));
    expect(screen.queryByRole("region", { name: "下一步操作" })).toBeNull();
    expect(document.getElementById("case-next-action")?.hasAttribute("hidden")).toBe(true);
  });

  it("supports arrow-key tab navigation", () => {
    render(<Workspace />);
    const work = screen.getByRole("tab", { name: "現在要做" });
    work.focus();
    fireEvent.keyDown(work, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "案件資料" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("Details content")).toBeTruthy();
    fireEvent.keyDown(screen.getByRole("tab", { name: "案件資料" }), { key: "End" });
    expect(screen.getByText("Records content")).toBeTruthy();
  });

  it("keeps the toggle callback wired without duplicating state", () => {
    const onToggle = vi.fn();
    render(<CaseNextActionToggle open={false} onToggle={onToggle} />);
    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
