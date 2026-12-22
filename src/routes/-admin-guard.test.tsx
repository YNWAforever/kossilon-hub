import { QueryClient } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { createElement, type ReactNode } from "react";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../styles.css?url", () => ({ default: "/styles.css" }));

vi.mock("@/features/auth/neon-auth-rpc", () => ({
  getAuthenticatedActor: () => Promise.resolve({ authUserId: "test-user" }),
}));

const mockIsAdmin = vi.hoisted(() => ({ value: true }));

vi.mock("@/features/auth/auth-context-neon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/auth/auth-context-neon")>();
  return {
    ...actual,
    AuthProvider: ({ children }: { children: ReactNode }) => children,
    useAuth: () => ({
      session: {
        id: "test-user",
        name: "Test User",
        email: "user@example.test",
        role: mockIsAdmin.value ? ("Admin" as const) : ("Staff" as const),
        initials: "TU",
        team: "Operations",
        signedInAt: "2026-07-11T00:00:00.000Z",
      },
      isHydrated: true,
      demoUsers: [
        {
          id: "demo-readonly",
          name: "Readonly Demo",
          email: "demo@example.test",
          role: "Staff",
          team: "Demo",
          initials: "RD",
          active: true,
          lastLoginAt: null,
        },
      ],
      isCurrentUserAdmin: mockIsAdmin.value,
      login: vi.fn(),
      loginWithMagicLink: vi.fn(),
      loginWithGoogle: vi.fn(),
      loginDemo: vi.fn(),
      loginDemoUser: vi.fn(),
      signOut: vi.fn(),
    }),
  };
});

import { routeTree } from "../routeTree.gen";

afterEach(() => {
  mockIsAdmin.value = true;
});

async function renderAdmin(dataMode: "production" | "demo" = "production") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/admin"] }),
    context: { queryClient: new QueryClient(), dataMode, actor: null },
    defaultPreloadStaleTime: 0,
  });

  await router.load();

  return renderToString(createElement(RouterProvider, { router }));
}

describe("/admin production console, gated by role", () => {
  it("keeps demo staff roles and active flags read-only", async () => {
    const html = await renderAdmin("demo");
    expect(html).toMatch(/<select[^>]*disabled=""[^>]*aria-label="Readonly Demo 的角色"/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*aria-label="停用 Readonly Demo"/);
  });
  it("shows the console to an admin", async () => {
    mockIsAdmin.value = true;

    const html = await renderAdmin();

    expect(html).toContain("用戶管理：員工與團隊");
    expect(html).toContain("邀請未啟用");
    expect(html).not.toContain("須具備管理員權限");
  });

  it("keeps every panel inside the page's one content area", async () => {
    const html = await renderAdmin();

    // The panels used to follow </main>, so they lost its margins and ran edge
    // to edge while the staff list above them did not.
    const end = html.lastIndexOf("</main>");
    expect(html.indexOf("開通申請")).toBeGreaterThan(-1);
    expect(html.indexOf("整合設定")).toBeGreaterThan(-1);
    expect(html.indexOf("開通申請")).toBeLessThan(end);
    expect(html.indexOf("整合設定")).toBeLessThan(end);
    expect(html.indexOf("正在讀取商業方案")).toBeLessThan(end);
  });

  it("shows a denied state to a non-admin", async () => {
    mockIsAdmin.value = false;

    const html = await renderAdmin();

    expect(html).toContain("須具備管理員權限");
    expect(html).not.toContain("Not available in this deployment");
  });
});
