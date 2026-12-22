// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuickSearchTrigger } from "./quick-search-trigger";
import { quickSearchShortcut } from "./quick-search-shortcut";

afterEach(cleanup);

describe("QuickSearchTrigger", () => {
  it("renders the sidebar trigger with shortcut metadata and invokes the opener", () => {
    const onClick = vi.fn();
    render(<QuickSearchTrigger variant="sidebar" onClick={onClick} />);
    const trigger = screen.getByRole("button", { name: "快速搜尋" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-keyshortcuts")).toBe("Control+K Meta+K");
    expect(trigger.textContent).toContain("Ctrl K");
    fireEvent.click(trigger);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("renders a compact mobile trigger with a 44px target", () => {
    const onClick = vi.fn();
    render(<QuickSearchTrigger variant="mobile" onClick={onClick} />);
    const trigger = screen.getByRole("button", { name: "快速搜尋" });
    expect(trigger.className).toContain("h-11");
    expect(trigger.className).toContain("w-11");
    fireEvent.click(trigger);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("shows ⌘K on Apple platforms and Ctrl K elsewhere", () => {
    expect(quickSearchShortcut({ platform: "MacIntel" })).toEqual({ keys: "⌘K", title: "⌘K" });
    expect(quickSearchShortcut({ platform: "iPad" }).keys).toBe("⌘K");
    expect(quickSearchShortcut({ userAgentData: { platform: "macOS" }, platform: "" }).keys).toBe(
      "⌘K",
    );
    expect(quickSearchShortcut({ platform: "Win32" })).toEqual({ keys: "Ctrl K", title: "Ctrl+K" });
    expect(quickSearchShortcut(undefined).keys).toBe("Ctrl K");
  });

  it("renders the Mac hint in the sidebar trigger on a Mac", () => {
    const platform = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
    render(<QuickSearchTrigger variant="sidebar" onClick={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "快速搜尋" });
    expect(trigger.textContent).toContain("⌘K");
    expect(trigger.getAttribute("title")).toBe("快速搜尋（⌘K）");
    platform.mockRestore();
  });
});
