// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const navigate = vi.hoisted(() => vi.fn());
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => navigate }));

import { InternalLink } from "./internal-link";

afterEach(cleanup);
beforeEach(() => navigate.mockReset());

describe("InternalLink", () => {
  it("navigates through the router on a plain click, keeping the full href", () => {
    render(<InternalLink href="/clients/abc?returnTo=%2Ftoday">返回客戶</InternalLink>);
    const link = screen.getByRole("link", { name: "返回客戶" });
    expect(link.getAttribute("href")).toBe("/clients/abc?returnTo=%2Ftoday");
    const notPrevented = fireEvent.click(link);
    expect(notPrevented).toBe(false);
    expect(navigate).toHaveBeenCalledWith({ href: "/clients/abc?returnTo=%2Ftoday" });
  });

  it("leaves modified clicks, in-page anchors and external links to the browser", () => {
    render(
      <>
        <InternalLink href="/today">主頁</InternalLink>
        <InternalLink href="#case-blockers">阻礙事項</InternalLink>
        <InternalLink href="//evil.example">外部</InternalLink>
      </>,
    );
    fireEvent.click(screen.getByRole("link", { name: "主頁" }), { ctrlKey: true });
    fireEvent.click(screen.getByRole("link", { name: "阻礙事項" }));
    fireEvent.click(screen.getByRole("link", { name: "外部" }));
    expect(navigate).not.toHaveBeenCalled();
  });
});
