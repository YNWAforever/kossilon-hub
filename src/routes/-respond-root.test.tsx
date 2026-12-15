// @vitest-environment jsdom
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  configuration: vi.fn(),
  lookup: vi.fn(),
  session: vi.fn(async () => ({ data: null })),
}));
vi.mock("@/features/auth/neon-auth-rpc", () => ({
  getNeonAuthClientConfiguration: api.configuration,
  getAuthenticatedActor: vi.fn(),
}));
vi.mock("@/features/auth/neon-auth-client", () => ({
  createNeonAuthClient: () => ({ getSession: api.session }),
}));
vi.mock("@/features/pilot/client-request-server", () => ({
  getPublicClientRequest: api.lookup,
  submitPublicClientResponse: vi.fn(),
}));
vi.mock("@/components/app-sidebar", () => ({ AppSidebar: () => null }));
vi.mock("@/components/app-mobile-nav", () => ({ AppMobileNav: () => null }));
vi.mock("@/components/ui/sonner", () => ({ Toaster: () => null }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  createRootRouteWithContext: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({ queryClient: client, actor: null }),
  }),
  useRouterState: () => "/respond",
  Outlet: () => <ClientResponsePage />,
}));

import { ClientResponsePage } from "@/features/pilot/client-response-page";
import { Route } from "./__root";

const client = new QueryClient();
const Root = Route.options.component as ComponentType;
afterEach(() => {
  cleanup();
  client.clear();
  window.history.replaceState({}, "", "/");
});

it("keeps a fragment-only reply open when staff configuration would remount the outlet", async () => {
  window.history.replaceState({}, "", `/respond#${"A".repeat(43)}`);
  api.configuration.mockResolvedValue({ url: "https://auth.example.invalid" });
  api.lookup.mockResolvedValue({
    state: "open",
    request: {
      title: "Fictional deadline",
      kind: "deadline_acknowledgement",
      expiresAt: "2099-01-01T00:00:00.000Z",
      snapshot: { companyName: "Fictional company", returnYear: 2027, filingDueDate: "2027-02-12" },
    },
  });

  await act(async () => {
    render(<Root />);
  });
  expect(window.location.hash).toBe("");
  expect(api.lookup).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Fictional company")).toBeTruthy();
  expect(api.configuration).not.toHaveBeenCalled();
  expect(api.session).not.toHaveBeenCalled();
});
