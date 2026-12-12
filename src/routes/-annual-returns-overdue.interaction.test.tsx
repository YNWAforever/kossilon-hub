// @vitest-environment jsdom

import { QueryClient } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory, createRouter } from "@tanstack/react-router";
import { createElement, type ReactNode } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../styles.css?url", () => ({ default: "/styles.css" }));

vi.mock("@/features/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/auth/session")>();
  return {
    ...actual,
    getStoredSession: () => ({
      id: "test-admin",
      name: "Test Admin",
      email: "admin@example.com",
      role: "Admin",
      initials: "TA",
      team: "Operations",
      signedInAt: "2026-07-11T00:00:00.000Z",
    }),
  };
});

vi.mock("@/features/auth/neon-auth-rpc", () => ({
  getAuthenticatedActor: () => Promise.resolve({ authUserId: "test-admin" }),
}));

vi.mock("@/features/auth/auth-context-neon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../features/auth/auth-context-neon")>();
  const session = {
    id: "test-admin",
    name: "Test Admin",
    email: "admin@example.com",
    role: "Admin" as const,
    initials: "TA",
    team: "Operations",
    signedInAt: "2026-07-11T00:00:00.000Z",
  };

  return {
    ...actual,
    AuthProvider: ({ children }: { children: ReactNode }) => children,
    useAuth: () => ({
      session,
      isHydrated: true,
      demoUsers: [],
      isCurrentUserAdmin: true,
      login: vi.fn(),
      loginDemo: vi.fn(),
      loginDemoUser: vi.fn(),
      signOut: vi.fn(),
    }),
  };
});

import { routeTree } from "../routeTree.gen";
import { getAnnualReturnCaseById, resetAnnualReturnCasesForTest } from "../lib/annual-return-store";
import { resetClientPortalStoreForTest } from "../lib/client-portal-store";

async function renderBoard(pathname: string) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [pathname] }),
    context: { queryClient: new QueryClient(), dataMode: "demo", actor: null },
    defaultPreloadStaleTime: 0,
  });
  await router.load();
  render(createElement(RouterProvider, { router }));
  return router;
}

describe("demo overdueOnly control", () => {
  beforeEach(() => {
    resetAnnualReturnCasesForTest();
    resetClientPortalStoreForTest();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("sets overdueOnly from the checkbox and clears it without selecting 緊急", async () => {
    // Move past the ready-to-file example's deadline without changing the seed.
    const due = getAnnualReturnCaseById("ar-harbour")!.dueDate;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(`${due}T16:00:00Z`));
    const router = await renderBoard("/annual-returns");

    expect(screen.getByText("Harbour Pixel Studio Limited")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "只顯示已逾期" }));

    expect(router.state.location.search).toMatchObject({ overdueOnly: true });
    // Harbour is ready to file and past its statutory date, so production
    // overdueOnly and the dashboard count include it. Summit is already filed.
    await waitFor(() => expect(screen.queryByText("Summit Bamboo Holdings Limited")).toBeNull());
    expect(screen.queryByText("Aurora Trading Limited")).toBeNull();
    expect(screen.getByText("Harbour Pixel Studio Limited")).toBeTruthy();
    expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
    expect(screen.getByRole("button", { name: "緊急" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(screen.getByRole("checkbox", { name: "只顯示已逾期" }));

    expect(router.state.location.search).not.toHaveProperty("overdueOnly");
    await waitFor(() => expect(screen.getByText("Aurora Trading Limited")).toBeTruthy());
    expect(screen.getByText("Harbour Pixel Studio Limited")).toBeTruthy();
    expect(screen.getByRole("button", { name: "緊急" }).getAttribute("aria-pressed")).toBe("false");
  });
});
