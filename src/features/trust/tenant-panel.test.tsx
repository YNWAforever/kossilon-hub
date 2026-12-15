// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { tenantCommand, type TenantPreview } from "./tenant";
import { TenantPanel } from "./tenant-panel";
import { createHash, webcrypto } from "node:crypto";

const api = vi.hoisted(() => ({ reviewTenant: vi.fn(), applyTenantCommand: vi.fn() }));
vi.mock("./tenant-server", () => api);
const preview: TenantPreview = {
  firm: "paper-lantern",
  revision: "a".repeat(64),
  held: false,
  retainUntil: null,
  companies: 2,
  filings: 4,
  documents: 1,
  versions: 1,
  unverified: 0,
  staff: 2,
  memberships: 0,
  expiringMessages: 3,
  exportAvailable: true,
  retentionRequested: false,
  blockers: ["export", "recovery"],
  lastEvent: null,
};
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function click(label: string) {
  fireEvent.click(screen.getByRole("button", { name: label }));
}
async function open(view = preview) {
  api.reviewTenant.mockResolvedValue(view);
  render(<TenantPanel />);
  expect(api.reviewTenant).not.toHaveBeenCalled();
  click("核對事務所資料");
  await screen.findByText("paper-lantern");
}
describe("Admin tenant controls", () => {
  it("rejects provider overrides, identity injection, confirmation mismatch and destructive actions", () => {
    const command = { action: "hold", confirm: "hold", revision: preview.revision };
    for (const extra of [
      { firm: "other" },
      { actor: "Admin" },
      { confirm: "export" },
      { action: "purge", confirm: "purge" },
      { bucket: "private" },
      { revision: "" },
    ]) {
      expect(tenantCommand.safeParse({ ...command, ...extra }).success).toBe(false);
    }
  });
  it("requires a reviewed export and current evidence, and explains scope before confirming", async () => {
    await open();
    expect(screen.getByRole("button", { name: "申請終止服務審核" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByText(/復原證據/)).toBeTruthy();
    click("匯出事務所資料");
    expect(screen.getByText(/不含檔案內容/)).toBeTruthy();
    click("取消");
    expect(api.applyTenantCommand).not.toHaveBeenCalled();
    click("設定保留令");
    api.applyTenantCommand.mockResolvedValue({ action: "hold" });
    api.reviewTenant.mockResolvedValue({ ...preview, held: true, blockers: ["hold"] });
    click("確認設定保留令");
    expect(await screen.findByText(/保留令已生效/)).toBeTruthy();
    expect(api.applyTenantCommand).toHaveBeenCalledWith({
      data: { action: "hold", confirm: "hold", revision: preview.revision },
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "設定保留令" }).hasAttribute("disabled")).toBe(
        true,
      ),
    );
  });
  it("prevents duplicate review requests and discards stale information after a server error", async () => {
    await open({ ...preview, blockers: [] });
    click("申請終止服務審核");
    expect(screen.getByText(/不會刪除/)).toBeTruthy();
    let reject!: (reason: Error) => void;
    api.applyTenantCommand.mockReturnValue(
      new Promise((_, fail) => {
        reject = fail;
      }),
    );
    const button = screen.getByRole("button", { name: "確認申請終止服務審核" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(api.applyTenantCommand).toHaveBeenCalledTimes(1);
    reject(new Error("private sql"));
    expect((await screen.findByRole("alert")).textContent).not.toContain("private sql");
    expect(screen.queryByText("paper-lantern")).toBeNull();
  });
  it("downloads a verified export locally and never renders the data", async () => {
    await open();
    const content = JSON.stringify({ firm: "private-export-marker" });
    const sha256 = createHash("sha256").update(content).digest("hex");
    vi.stubGlobal("crypto", webcrypto);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL() {
          return "blob:local-test";
        }
        static revokeObjectURL() {}
      },
    );
    let filename = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      filename = this.download;
    });
    api.applyTenantCommand.mockResolvedValue({ action: "export", content, sha256 });
    click("匯出事務所資料");
    click("確認匯出事務所資料");
    expect((await screen.findByRole("status")).textContent).toContain(sha256);
    expect(filename).toBe("firm-portfolio.json");
    expect(document.body.textContent).not.toContain("private-export-marker");
  });
  it("does not download corrupt content", async () => {
    await open();
    vi.stubGlobal("crypto", webcrypto);
    const download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    api.applyTenantCommand.mockResolvedValue({
      action: "export",
      content: "{}",
      sha256: "a".repeat(64),
    });
    click("匯出事務所資料");
    click("確認匯出事務所資料");
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(download).not.toHaveBeenCalled();
  });
});
