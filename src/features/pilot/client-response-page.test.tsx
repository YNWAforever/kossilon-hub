// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getPublicClientRequest: vi.fn(),
  submitPublicClientResponse: vi.fn(),
}));
vi.mock("./client-request-server", () => api);
import { ClientResponsePage } from "./client-response-page";

const token = "A".repeat(43);
const openDetails = {
  state: "open" as const,
  request: {
    kind: "details_confirmation" as const,
    title: "請確認公司登記資料",
    snapshot: {
      companyName: "Paper Lantern Limited",
      registeredOffice: "Room 9, Example Tower",
      companySecretary: "Example Secretary Limited",
    },
    expiresAt: "2099-12-20T10:00:00.000Z",
  },
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  window.history.replaceState({}, "", "/respond");
});

describe("ClientResponsePage", () => {
  it("consumes the fragment token, reveals only the snapshot and submits one response", async () => {
    window.history.replaceState({}, "", `/respond#${token}`);
    api.getPublicClientRequest.mockResolvedValue(openDetails);
    api.submitPublicClientResponse.mockResolvedValue({ ok: true });
    render(<ClientResponsePage />);
    expect(await screen.findByRole("heading", { name: "請確認公司登記資料" })).toBeTruthy();
    expect(window.location.hash).toBe("");
    expect(document.body.textContent).not.toContain(token);
    expect(screen.getByText("Room 9, Example Tower")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("資料有更正"));
    fireEvent.change(screen.getByLabelText("回覆人姓名"), { target: { value: "Chan Siu Ming" } });
    fireEvent.change(screen.getByLabelText(/補充說明/), {
      target: { value: "Registered office changed to Room 12." },
    });
    fireEvent.click(screen.getByRole("button", { name: "提交回覆" }));
    expect(await screen.findByText(/回覆已提交/)).toBeTruthy();
    expect(api.getPublicClientRequest).toHaveBeenCalledWith({ data: { token } });
    expect(api.submitPublicClientResponse).toHaveBeenCalledWith({
      data: {
        token,
        respondentName: "Chan Siu Ming",
        choice: "correction",
        note: "Registered office changed to Room 12.",
      },
    });
    expect(document.body.textContent).not.toContain("Paper Lantern Limited");
  });

  it("fails closed for missing or malformed tokens before any request", async () => {
    window.history.replaceState({}, "", "/respond#not-a-token");
    render(<ClientResponsePage />);
    expect((await screen.findByRole("alert")).textContent).toContain("此連結無效");
    expect(api.getPublicClientRequest).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Paper Lantern");
  });

  it("does not reveal a snapshot again after a recorded response", async () => {
    window.history.replaceState({}, "", `/respond#${token}`);
    api.getPublicClientRequest.mockResolvedValue({ state: "submitted" });
    render(<ClientResponsePage />);
    expect(await screen.findByText(/回覆已提交/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("Paper Lantern");
  });

  it("handles a failed submit without claiming success or showing raw provider details", async () => {
    window.history.replaceState({}, "", `/respond#${token}`);
    api.getPublicClientRequest.mockResolvedValue(openDetails);
    api.submitPublicClientResponse.mockResolvedValue({ ok: false });
    render(<ClientResponsePage />);
    await screen.findByRole("heading", { name: "請確認公司登記資料" });
    fireEvent.change(screen.getByLabelText("回覆人姓名"), { target: { value: "Chan" } });
    fireEvent.click(screen.getByRole("button", { name: "提交回覆" }));
    expect((await screen.findByRole("alert")).textContent).toContain("未能提交");
    expect(document.body.textContent).not.toContain("private sql");
  });
});
