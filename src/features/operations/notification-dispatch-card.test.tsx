// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  capability: {
    loaded: true,
    configured: {} as Record<string, boolean>,
    rows: [],
    security: null,
    dataMode: "production" as const,
    refresh: () => {},
  },
}));

vi.mock("@/features/notifications/runtime-dispatch", () => ({
  dispatchDueNotifications: mocks.dispatch,
}));
vi.mock("@/features/operations/use-runtime-capabilities", () => ({
  useRuntimeCapabilities: () => mocks.capability,
}));

import { NotificationDispatchCard } from "./notification-dispatch-card";

function renderCard(canDispatch = true) {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NotificationDispatchCard canDispatch={canDispatch} />
    </QueryClientProvider>,
  );
}

describe("notification dispatch card", () => {
  beforeEach(() => {
    mocks.capability.loaded = true;
    mocks.capability.configured = { email: true };
    mocks.dispatch.mockReset();
  });

  afterEach(() => cleanup());

  it("is invisible to anyone who is not an active administrator", () => {
    const { container } = renderCard(false);
    expect(container.textContent).toBe("");
  });

  it("explains a missing channel instead of failing after the click", async () => {
    mocks.capability.configured = {};
    renderCard();

    const button = screen.getByRole("button", { name: /派送待處理通知/ });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("status").textContent).toContain("未設定通知頻道");
    fireEvent.click(button);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it("reports what the dispatch actually did, including discarded messages", async () => {
    mocks.dispatch.mockResolvedValue({
      claimed: 3,
      sent: 2,
      retried: 0,
      permanentlyFailed: 1,
      superseded: 0,
      sentButUnrecorded: 0,
      suppressedFixtureOrigin: 0,
      staleSuperseded: 4,
    });
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: /派送待處理通知/ }));

    await waitFor(() => expect(screen.getByText("送出")).toBeTruthy());
    expect(screen.getByText("領取")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("2")).toBeTruthy();
    // A purge must not look like a quiet run.
    expect(screen.getByText("過舊略過")).toBeTruthy();
    expect(screen.getByText("4")).toBeTruthy();
  });

  it("shows the provider failure rather than pretending the queue was empty", async () => {
    mocks.dispatch.mockRejectedValue(new Error("Email channel is not configured."));
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: /派送待處理通知/ }));

    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain("Email channel is not configured."),
    );
  });

  it("says the queue is empty only when nothing was claimed or discarded", async () => {
    mocks.dispatch.mockResolvedValue({
      claimed: 0,
      sent: 0,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      suppressedFixtureOrigin: 0,
    });
    renderCard();

    fireEvent.click(screen.getByRole("button", { name: /派送待處理通知/ }));

    await waitFor(() => expect(screen.getByText("沒有待派送的通知。")).toBeTruthy());
  });
});
