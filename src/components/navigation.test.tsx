// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AuthRole } from "@/features/auth/types";

const auth = vi.hoisted(() => ({ role: "Admin" as AuthRole }));
const caps = vi.hoisted(() => ({
  dataMode: "demo" as "demo" | "production",
  configured: {} as Record<string, boolean>,
}));
vi.mock("@/features/auth/auth-context-neon", () => ({
  useAuth: () => ({ session: { role: auth.role } }),
}));
vi.mock("@/features/operations/use-runtime-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../features/operations/use-runtime-capabilities")>()),
  useRuntimeCapabilities: () => ({
    loaded: true,
    configured: caps.configured,
    dataMode: caps.dataMode,
  }),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({
    to,
    children,
    activeOptions: _options,
    ...props
  }: {
    to: string;
    children: import("react").ReactNode;
    activeOptions?: unknown;
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}));
import { NavList } from "./nav-content";

afterEach(cleanup);

describe("simplified role navigation", () => {
  it("shows four primary Admin destinations and keeps all other tools collapsed", () => {
    caps.dataMode = "production";
    caps.configured = {};
    auth.role = "Admin";
    const view = render(<NavList pathname="/today" />);

    expect(screen.getByRole("link", { name: "主頁" }).getAttribute("href")).toBe("/today");
    expect(screen.getByRole("link", { name: "客戶" }).getAttribute("href")).toBe("/clients");
    expect(screen.getByRole("link", { name: "工作" }).getAttribute("href")).toBe("/work-queue");
    expect(screen.getByRole("link", { name: "管理" }).getAttribute("href")).toBe("/admin");
    expect(screen.queryByRole("link", { name: /WhatsApp/ })).toBeNull();

    const tools = view.container.querySelector("details");
    expect(tools?.open).toBe(false);
    expect(tools?.querySelectorAll("a")).toHaveLength(11);
    fireEvent.click(screen.getByText("管理工具"));
    expect(tools?.open).toBe(true);
    expect(screen.getByRole("link", { name: "系統運作" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /WhatsApp/ })).toBeNull();
  });

  it("opens the tools group automatically when the current route is inside it", () => {
    caps.dataMode = "demo";
    caps.configured = {};
    auth.role = "Admin";
    const view = render(<NavList pathname="/operations" />);
    expect(view.container.querySelector("details")?.open).toBe(true);
    expect(screen.getByRole("link", { name: "系統運作" }).getAttribute("aria-current")).toBe(
      "page",
    );
    expect(screen.getAllByRole("link")).toHaveLength(17);
  });

  it.each(["Staff", "Manager"] as const)(
    "gives %s four primary destinations and hides Admin-only tools",
    (role) => {
      auth.role = role;
      render(<NavList pathname="/operations" />);
      expect(screen.getByRole("link", { name: "主頁" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "客戶" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "工作" })).toBeTruthy();
      expect(screen.getByRole("link", { name: "文件" })).toBeTruthy();
      expect(screen.queryByRole("link", { name: "管理" })).toBeNull();
      expect(screen.queryByRole("link", { name: "設定" })).toBeNull();
      expect(screen.queryByRole("link", { name: "月表匯入" })).toBeNull();
      expect(screen.queryByRole("link", { name: "試行控制中心" })).toBeNull();
      expect(screen.getByRole("link", { name: "系統運作" })).toBeTruthy();
    },
  );

  it("retains monthly imports for Admin inside the management tools", () => {
    auth.role = "Admin";
    render(<NavList pathname="/imports" />);
    expect(screen.getByRole("link", { name: "月表匯入" }).getAttribute("href")).toBe("/imports");
  });

  it("keeps Client navigation limited to documents and portal", () => {
    auth.role = "Client";
    render(<NavList pathname="/portal" />);
    expect(screen.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      "/documents",
      "/portal",
    ]);
  });
});
