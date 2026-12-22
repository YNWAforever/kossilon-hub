// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  createClientRequestLink: vi.fn(),
  listClientRequestLinks: vi.fn(),
  revokeClientRequestLink: vi.fn(),
}));
vi.mock("./client-request-server", () => api);
const toast = vi.hoisted(() => ({ success: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
import { ClientRequestPanel } from "./client-request-panel";

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ClientRequestPanel />
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("ClientRequestPanel", () => {
  it("creates a one-time fragment link, copies it on request and never sends a message", async () => {
    api.listClientRequestLinks.mockResolvedValue([]);
    api.createClientRequestLink.mockResolvedValue({
      id: "request-1",
      token: "A".repeat(43),
      kind: "details_confirmation",
      expiresAt: "2099-01-01T00:00:00.000Z",
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    renderPanel();
    expect(await screen.findByText("尚未建立客戶回覆連結。")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("公司 CR 號碼"), { target: { value: "1234567" } });
    fireEvent.click(screen.getByRole("button", { name: "建立客戶回覆連結" }));
    const input = (await screen.findByLabelText("一次性客戶回覆連結")) as HTMLInputElement;
    const expected = `${window.location.origin}/respond#${"A".repeat(43)}`;
    expect(input.value).toBe(expected);
    expect(api.createClientRequestLink).toHaveBeenCalledWith({
      data: { companyCr: "1234567", kind: "details_confirmation", expiresInHours: 168 },
    });
    fireEvent.click(screen.getByRole("button", { name: "複製連結" }));
    expect(await screen.findByText(/已複製/)).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(expected);
    fireEvent.click(screen.getByRole("button", { name: "關閉連結視窗" }));
    expect(screen.queryByLabelText("一次性客戶回覆連結")).toBeNull();
  });

  it("shows staff-visible responses and revokes only an open link", async () => {
    const open = {
      id: "request-open",
      companyId: "company-1",
      companyName: "Paper Lantern Limited",
      kind: "details_confirmation" as const,
      title: "請確認公司登記資料",
      snapshot: {
        companyName: "Paper Lantern Limited",
        registeredOffice: "Room 9",
        companySecretary: "Example Secretary",
      },
      status: "open" as const,
      createdAt: "2026-12-16T00:00:00.000Z",
      expiresAt: "2099-12-20T00:00:00.000Z",
      submittedAt: null,
      responseName: null,
      responseChoice: null,
      responseNote: null,
    };
    const submitted = {
      ...open,
      id: "request-done",
      companyName: "Harbour Box Limited",
      status: "submitted" as const,
      submittedAt: "2026-12-16T01:00:00.000Z",
      responseName: "Chan Siu Ming",
      responseChoice: "confirmed" as const,
      responseNote: null,
    };
    api.listClientRequestLinks
      .mockResolvedValueOnce([open, submitted])
      .mockResolvedValueOnce([{ ...open, status: "revoked" }, submitted]);
    api.revokeClientRequestLink.mockResolvedValue(true);
    renderPanel();
    expect(await screen.findByText("Paper Lantern Limited")).toBeTruthy();
    expect(screen.getByText(/Chan Siu Ming/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "撤銷 Harbour Box Limited 的連結" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "撤銷 Paper Lantern Limited 的連結" }));
    // The client may be holding the link, so one stray click must not end it.
    expect(api.revokeClientRequestLink).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "確認撤銷連結" }));
    await waitFor(() =>
      expect(api.revokeClientRequestLink).toHaveBeenCalledWith({ data: { id: "request-open" } }),
    );
    expect(await screen.findByText("已撤銷")).toBeTruthy();
    expect(toast.success).toHaveBeenCalledWith("已撤銷 Paper Lantern Limited 的連結。");
  });
});
