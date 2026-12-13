// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

const api = vi.hoisted(() => ({
  previewPortfolioContacts: vi.fn(),
  applyPortfolioContacts: vi.fn(),
  previewCompanyReminders: vi.fn(),
  activateCompanyReminders: vi.fn(),
  pauseCompanyReminders: vi.fn(),
}));
vi.mock("./server-fns", () => api);
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, params }: { children: ReactNode; params: { id: string } }) => (
    <a href={`/clients/${params.id}#contacts`}>{children}</a>
  ),
}));
import { ContactImportPanel } from "./contact-import-panel";
import { CompanyReminderPanel } from "./company-reminder-panel";

function mount(children: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}
const review = {
  companyName: "試用公司",
  companyId: "company",
  recipient: "test@example.test",
  token: "token",
  active: false,
  annual: 1,
  renewals: 2,
  reviewCount: 0,
  businessDate: "2026-12-13",
};
const panel = (active = false, canManage = true) => (
  <CompanyReminderPanel companyId="company" active={active} canManage={canManage} />
);
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe("company approval", () => {
  it("shows status without controls for other staff and never fetches on mount", () => {
    mount(panel(false, false));
    expect(screen.getByText(/自動提醒已暫停/)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(api.previewCompanyReminders).not.toHaveBeenCalled();
  });
  it("requires review and an acknowledgement and discards rejected previews", async () => {
    api.previewCompanyReminders.mockResolvedValue(review);
    api.activateCompanyReminders.mockRejectedValueOnce(new Error("db-details"));
    mount(panel());
    fireEvent.click(screen.getByRole("button", { name: "預覽啟用" }));
    await screen.findByText(/test@example.test/);
    const confirm = screen.getByRole("button", { name: "啟用此公司提醒" });
    expect(confirm.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(confirm);
    await screen.findByRole("alert");
    expect(screen.queryByText(/db-details/)).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(api.activateCompanyReminders).toHaveBeenCalledWith({
      data: { companyId: "company", token: "token", confirmed: true },
    });
  });
  it("allows pausing without a preview and cannot activate a blocked company", async () => {
    api.pauseCompanyReminders.mockResolvedValue({ active: false });
    const view = mount(panel(true));
    fireEvent.click(screen.getByRole("button", { name: "暫停提醒" }));
    await waitFor(() =>
      expect(api.pauseCompanyReminders).toHaveBeenCalledWith({ data: { companyId: "company" } }),
    );
    view.unmount();
    api.previewCompanyReminders.mockResolvedValueOnce({ ...review, blocked: "需要電郵" });
    mount(panel());
    fireEvent.click(screen.getByRole("button", { name: "預覽啟用" }));
    await screen.findByText("需要電郵");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });
});
describe("import preview", () => {
  it("only allows ready rows, clears approval after input edits, and links the paused company", async () => {
    const row = {
      line: 2,
      cr: "0123456",
      name: "Alex",
      role: "Owner",
      email: "a@example.test",
      companyId: "company",
      companyName: "試用公司",
      status: "ready",
    };
    api.previewPortfolioContacts.mockResolvedValue({
      token: "token",
      items: [row, { ...row, line: 3, status: "existing" }],
    });
    api.applyPortfolioContacts.mockResolvedValue([
      { companyId: "company", companyName: "試用公司" },
    ]);
    mount(<ContactImportPanel />);
    fireEvent.click(screen.getByText("匯入主要聯絡人"));
    expect(screen.getByRole("link", { name: "下載 Excel 範本" }).getAttribute("download")).toBe(
      "Primary-contacts.xlsx",
    );
    const input = screen.getByRole("textbox");
    const preview = () => fireEvent.click(screen.getByRole("button", { name: "預覽聯絡人" }));
    fireEvent.change(input, { target: { value: "before" } });
    preview();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.change(input, { target: { value: "after" } });
    expect(screen.queryByRole("checkbox")).toBeNull();
    preview();
    fireEvent.click(await screen.findByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "確認匯入 1 位聯絡人" }));
    expect((await screen.findByRole("link", { name: "試用公司" })).getAttribute("href")).toBe(
      "/clients/company#contacts",
    );
    expect(api.applyPortfolioContacts).toHaveBeenCalledWith({
      data: { source: { paste: "after" }, selected: [2], token: "token", confirmed: true },
    });
    expect(api.activateCompanyReminders).not.toHaveBeenCalled();
  });
});
