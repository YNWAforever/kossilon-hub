// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
import { navGroups } from "./navigation";
import { NavList } from "./nav-content";
afterEach(cleanup);
describe("daily role navigation", () => {
  it("hides unprovisioned WhatsApp in production without touching the rest", () => {
    caps.dataMode = "production";
    caps.configured = {};
    auth.role = "Admin";
    render(<NavList pathname="/today" />);

    expect(screen.getAllByRole("link")).toHaveLength(15);
    expect(screen.queryByRole("link", { name: /WhatsApp/ })).toBeNull();
    expect(screen.getByRole("link", { name: "系統運作" })).toBeTruthy();

    caps.dataMode = "demo";
    caps.configured = {};
  });
  it("retains all seventeen Admin destinations in five business groups", () => {
    expect(navGroups.map((g) => g.heading)).toEqual([
      "今日工作",
      "案件與客戶",
      "文件與付款",
      "通訊",
      "管理",
    ]);
    auth.role = "Admin";
    render(<NavList pathname="/today" />);
    expect(screen.getAllByRole("link")).toHaveLength(17);
    expect(screen.getByRole("link", { name: "今日工作" }).getAttribute("aria-current")).toBe(
      "page",
    );
  });
  it.each(["Staff", "Manager"] as const)(
    "hides Admin-only links from %s without removing deep routes",
    (role) => {
      auth.role = role;
      render(<NavList pathname="/operations" />);
      expect(screen.getAllByRole("link").map((x) => x.getAttribute("href"))).not.toContain(
        "/admin",
      );
      expect(screen.getAllByRole("link").map((x) => x.getAttribute("href"))).not.toContain(
        "/settings",
      );
      expect(screen.queryByRole("link", { name: "用戶管理" })).toBeNull();
      expect(screen.queryByRole("link", { name: "設定" })).toBeNull();
      expect(screen.queryByRole("link", { name: "月表匯入" })).toBeNull();
      expect(screen.queryByRole("link", { name: "試行控制中心" })).toBeNull();
      expect(screen.getByRole("link", { name: "系統運作" })).toBeTruthy();
    },
  );
  it("retains monthly imports for Admin", () => {
    auth.role = "Admin";
    render(<NavList pathname="/imports" />);
    expect(screen.getByRole("link", { name: "月表匯入" }).getAttribute("href")).toBe("/imports");
  });
  it("Client sees only existing document and portal routes", () => {
    auth.role = "Client";
    render(<NavList pathname="/portal" />);
    expect(screen.getAllByRole("link").map((x) => x.getAttribute("href"))).toEqual([
      "/documents",
      "/portal",
    ]);
  });
});
