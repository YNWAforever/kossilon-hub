// @vitest-environment jsdom
import { useState, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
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

import {
  ACTION_GROUP_DEFINITIONS,
  type ActionGroupKey,
  type ActionGroupModel,
} from "./action-model";
import { ActionHome } from "./action-home";

afterEach(cleanup);

function Harness() {
  const [active, setActive] = useState<ActionGroupKey>("needs-you");
  const groups: ActionGroupModel[] = ACTION_GROUP_DEFINITIONS.map((definition) => ({
    ...definition,
    items: [
      {
        id: `${definition.key}-item`,
        companyId: "company-1",
        companyName: `${definition.label} Company`,
        workLabel: "周年申報",
        nextStep: "完成下一個明確步驟",
        reason: "只顯示需要立即理解的原因",
        dueLabel: "尚餘 2 日",
        urgency: "soon",
        primaryLabel: "繼續處理",
        primaryTarget: { kind: "annual-return", id: "case-1", returnTo: "/today" },
        secondaryLabel: "公司檔案",
        secondaryTarget: { kind: "company", id: "company-1", returnTo: "/today" },
        details: [{ label: "負責同事", value: "Mei Lam" }],
      },
    ],
  }));
  return (
    <ActionHome
      title="今日工作"
      subtitle="先處理需要你的事。"
      groups={groups}
      activeGroup={active}
      onGroupChange={setActive}
      advancedTools={<p>進階工具內容</p>}
    />
  );
}

describe("ActionHome", () => {
  it("renders four action groups, one primary CTA per card and collapsed advanced tools", () => {
    const view = render(<Harness />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "今天需要你",
      "等待客戶",
      "可準備交件",
      "需要管理層",
    ]);
    expect(screen.getByRole("tablist", { name: "工作分類" })).toBeTruthy();
    for (const tab of screen.getAllByRole("tab")) {
      const controls = tab.getAttribute("aria-controls");
      expect(controls).toBeTruthy();
      expect(document.getElementById(controls!)).toBeTruthy();
    }
    const card = screen.getByRole("article", { name: /今天需要你 Company/ });
    expect(within(card).getByText("完成下一個明確步驟")).toBeTruthy();
    expect(
      [...card.querySelectorAll("a")].filter((link) => link.className.includes("bg-primary")),
    ).toHaveLength(1);
    expect(within(card).getByRole("link", { name: "公司檔案" })).toBeTruthy();
    expect((card.querySelector("details") as HTMLDetailsElement | null)?.open).toBe(false);

    const advanced = view.container.querySelector("details.rounded-lg") as HTMLDetailsElement;
    expect(advanced.open).toBe(false);
    fireEvent.click(screen.getByText("搜尋及更多選項"));
    expect(advanced.open).toBe(true);
    expect(screen.getByText("進階工具內容")).toBeTruthy();
  });

  it("changes groups by arrow key and shows explicit loading and retryable error states", () => {
    render(<Harness />);
    const active = screen.getByRole("tab", { name: "今天需要你" });
    active.focus();
    fireEvent.keyDown(active, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "等待客戶" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("等待客戶 Company")).toBeTruthy();

    cleanup();
    const retry = vi.fn();
    render(
      <ActionHome
        title="今日工作"
        groups={[
          {
            ...ACTION_GROUP_DEFINITIONS[0]!,
            items: [],
            loading: true,
          },
        ]}
        activeGroup="needs-you"
        onGroupChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("status").textContent).toContain("正在整理下一步工作");

    cleanup();
    render(
      <ActionHome
        title="今日工作"
        groups={[
          {
            ...ACTION_GROUP_DEFINITIONS[0]!,
            items: [],
            error: true,
            onRetry: retry,
          },
        ]}
        activeGroup="needs-you"
        onGroupChange={vi.fn()}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("不可視為完整");
    fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
