// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { QuickSearchTrigger } from "./quick-search-trigger";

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
});
