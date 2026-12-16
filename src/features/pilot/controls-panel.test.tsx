// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getPilotControls: vi.fn(),
  changePilotControls: vi.fn(),
  acceptPilotInvitation: vi.fn(),
}));
vi.mock("./controls-server", () => api);
import { PilotControlsPanel } from "./controls-panel";
import { AcceptStaffInvitation } from "@/features/identity/accept-staff-invitation";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const state = {
  release: {
    migration: { id: "0093_pilot_activation_controls.sql", installed: true },
    deployment: {
      sha: "776cda2bcd8a84c45c984ed8ab996bf6441a10bd",
      environment: "preview",
      dataMode: "production",
      host: "alpha-preview.example.invalid",
      attestation: "build-embedded",
    },
    safety: { activeCompanyReminders: 0, outboxRows: 0 },
  },
  pauses: {
    client_messaging: true,
    client_links: false,
    staff_invitations: false,
    automatic_reminders: false,
    document_intake: false,
    document_scan_release: false,
  },
  requestedStage: "pilot_recipients",
  senderConfigured: true,
  owners: [],
  teams: [{ name: "Example", id: "team" }],
  grant: {
    id: "a",
    used: 0,
    owner: "Example Owner",
    approver: "Example Admin",
    maxStage: "simulated",
    expiresAt: "2099-01-01T00:00:00Z",
    revokedAt: null,
    eligible: true,
  },
  activation: { stage: "disabled", reason: "requested-disabled", approvalId: null },
  history: [],
  invitations: [],
};
function panel() {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <PilotControlsPanel />
    </QueryClientProvider>,
  );
  return client;
}
describe("pilot controls", () => {
  it("shows deployed controls, safety counters and pending operator approvals", async () => {
    api.getPilotControls.mockResolvedValue({
      ...state,
      activation: { stage: "simulated", approvalId: "a" },
    });
    panel();
    const release = await screen.findByRole("region", { name: "發布狀態" });
    expect(release.textContent).toContain("預覽版本 776cda2b");
    expect(release.textContent).toContain("遷移 0093 已部署");
    expect(release.textContent).toContain("單筆模擬（只限模擬）");
    expect(release.textContent).toContain("6 項控制已部署");
    expect(release.textContent).toContain("公司提醒 0");
    expect(release.textContent).toContain("外寄佇列 0");
    expect(release.textContent).toContain("真實電郵發送");
    expect(release.textContent).toContain("待營運批准");
    expect(release.textContent).toContain("正式環境部署");
    expect(release.textContent).toContain("文件掃描釋放");
  });
  it("flags reminder or outbox rows and paused emergency controls instead of claiming safety", async () => {
    api.getPilotControls.mockResolvedValue({
      ...state,
      pauses: { ...state.pauses, client_messaging: true },
      release: {
        ...state.release,
        deployment: { ...state.release.deployment, sha: "unknown", attestation: "missing" },
        safety: { activeCompanyReminders: 1, outboxRows: 2 },
      },
    });
    panel();
    const release = await screen.findByRole("region", { name: "發布狀態" });
    expect(release.textContent).toContain("版本未核實");
    expect(release.textContent).toContain("需要檢查");
    expect(release.textContent).toContain("公司提醒 1");
    expect(release.textContent).toContain("外寄佇列 2");
    expect(release.textContent).toContain("暫停 1 項");
    expect(release.textContent).toContain("待另行批准");
  });
  it("simulates the current approval by ID only and reports zero actual sends", async () => {
    api.getPilotControls.mockResolvedValue({
      ...state,
      pauses: { ...state.pauses, client_messaging: false },
      activation: { stage: "simulated", approvalId: "a" },
    });
    api.changePilotControls.mockResolvedValue({ ok: true, simulated: 1 });
    panel();
    fireEvent.click(await screen.findByRole("button", { name: "執行模擬" }));
    expect(await screen.findByText("已模擬 1 封電郵，實際發送 0 封。")).toBeTruthy();
    expect(api.changePilotControls).toHaveBeenCalledWith({ data: { action: "simulate", id: "a" } });
  });
  it("keeps revocation available during an emergency stop without offering delivery", async () => {
    api.getPilotControls.mockResolvedValue(state);
    api.changePilotControls.mockResolvedValue({ ok: true });
    panel();
    const revoke = await screen.findByRole("button", { name: "撤銷批准" });
    expect(screen.queryByRole("button", { name: "執行模擬" })).toBeNull();
    fireEvent.click(revoke);
    await waitFor(() =>
      expect(api.changePilotControls).toHaveBeenCalledWith({ data: { action: "revoke", id: "a" } }),
    );
  });
  it("shows an invitation once, outside query caches and storage", async () => {
    const token = "T".repeat(43);
    api.getPilotControls.mockResolvedValue(state);
    api.changePilotControls.mockResolvedValue({ ok: true, token });
    const client = panel();
    fireEvent.change(await screen.findByLabelText("職員姓名"), { target: { value: "Example" } });
    fireEvent.change(screen.getByLabelText("職員測試電郵"), {
      target: { value: "staff@example.invalid" },
    });
    fireEvent.change(screen.getByLabelText("所屬團隊"), { target: { value: "team" } });
    fireEvent.click(screen.getByRole("button", { name: "建立邀請碼" }));
    expect(await screen.findByText(token)).toBeTruthy();
    expect(JSON.stringify(client.getQueryData(["pilot", "controls"]))).not.toContain(token);
    expect(JSON.stringify(window.localStorage)).not.toContain(token);
    fireEvent.click(screen.getByRole("button", { name: "隱藏邀請碼" }));
    expect(screen.queryByText(token)).toBeNull();
  });
  it("passes only the invitation code, clears it and refreshes the signed-in account", async () => {
    const token = "T".repeat(43);
    api.acceptPilotInvitation.mockResolvedValue(true);
    const onAccepted = vi.fn();
    render(<AcceptStaffInvitation onAccepted={onAccepted} />);
    const field = screen.getByLabelText("職員邀請碼") as HTMLInputElement;
    fireEvent.change(field, { target: { value: token } });
    fireEvent.click(screen.getByRole("button", { name: "接受邀請" }));
    await waitFor(() => expect(onAccepted).toHaveBeenCalledOnce());
    expect(api.acceptPilotInvitation).toHaveBeenCalledWith({ data: { token } });
    expect(field.value).toBe("");
  });
});
