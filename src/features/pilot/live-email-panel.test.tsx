// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getPilotLiveEmailState: vi.fn(), changePilotLiveEmail: vi.fn() }));
vi.mock("./live-email-server", () => api);
import { PilotLiveEmailPanel } from "./live-email-panel";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
const recipients = ["internal.one@example.test", "internal.two@example.test"];
const baseState = {
  readiness: {
    configured: true,
    reason: "approved-internal-only",
    provider: "resend",
    stage: "internal",
    fromAddress: "noreply@example.test",
    replyTo: recipients[0],
    recipients,
    fingerprint: "a".repeat(64),
    blockers: [],
  },
  owners: [{ id: "11111111-1111-4111-8111-111111111111", name: "Example Owner" }],
  approval: null,
  messages: [],
  suppressions: [],
  quota: { used: 0, limit: 5, remaining: 5 },
  preflight: { readyForApproval: true, blockers: [], unresolvedSends: 0 },
};
function panel(state: unknown = baseState) {
  api.getPilotLiveEmailState.mockResolvedValue({
    state,
    migration: "0094_pilot_live_email_readiness.sql",
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PilotLiveEmailPanel />
    </QueryClientProvider>,
  );
}
describe("internal live-email panel", () => {
  it("stays disabled and shows no sending controls when the provider is unconfigured", async () => {
    panel({
      ...baseState,
      readiness: {
        configured: false,
        reason: "disabled",
        provider: "resend",
        stage: "disabled",
        fromAddress: null,
        replyTo: null,
        recipients: [],
        fingerprint: null,
        blockers: ["stage-disabled", "api-key-missing", "from-missing"],
      },
    });
    expect(await screen.findByText("未啟用")).toBeTruthy();
    expect(screen.getByText(/未設定 KOSSILON_LIVE_EMAIL_STAGE=internal/)).toBeTruthy();
    expect(screen.getByRole("region", { name: "內部實郵準備" })).toBeTruthy();
    expect(screen.getByLabelText("G2B 準備檢查")).toBeTruthy();
    expect(screen.getByText(/KOSSILON_LIVE_EMAIL_STAGE 尚未設為 internal/)).toBeTruthy();
    expect(screen.getByText(/未提供 KOSSILON_LIVE_EMAIL_API_KEY/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /批准內部測試|發送內部測試/ })).toBeNull();
    expect(screen.queryByLabelText("內部收件人")).toBeNull();
  });
  it("approves only a selected deployment-allowlisted recipient and another staff owner", async () => {
    panel();
    await screen.findByRole("region", { name: "內部實郵準備" });
    expect(
      screen.getByText(/internal\.one@example\.test、internal\.two@example\.test/),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("內部收件人"), { target: { value: recipients[1] } });
    fireEvent.change(screen.getByLabelText("負責職員"), {
      target: { value: baseState.owners[0].id },
    });
    fireEvent.change(screen.getByLabelText("有效時數"), { target: { value: "2" } });
    api.changePilotLiveEmail.mockResolvedValue({ ok: true, outcome: "approved" });
    fireEvent.click(screen.getByRole("button", { name: "批准內部測試" }));
    expect(await screen.findByText(/已記錄內部測試批准/)).toBeTruthy();
    expect(api.changePilotLiveEmail).toHaveBeenCalledWith({
      data: {
        action: "approve",
        ownerUserId: baseState.owners[0].id,
        recipient: recipients[1],
        expiresInHours: 2,
      },
    });
  });
  it("explains the missing second owner before approval even with the provider disabled", async () => {
    panel({
      ...baseState,
      owners: [],
      readiness: {
        configured: false,
        reason: "disabled",
        provider: "resend",
        stage: "disabled",
        fromAddress: null,
        replyTo: null,
        recipients: [],
        fingerprint: null,
        blockers: ["stage-disabled"],
      },
      preflight: { readyForApproval: false, blockers: ["no-second-owner"], unresolvedSends: 0 },
    });
    expect(await screen.findByText(/需要另一名有效職員/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /批准內部測試|發送內部測試/ })).toBeNull();
  });
  it("hides the approval form until a second eligible owner exists", async () => {
    panel({ ...baseState, owners: [] });
    expect(await screen.findByText(/需要另一名有效職員/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /批准內部測試/ })).toBeNull();
    expect(screen.queryByLabelText("負責職員")).toBeNull();
  });
  it("lets an admin revoke a pending approval while messaging is paused", async () => {
    panel({
      ...baseState,
      readiness: {
        configured: false,
        reason: "profile-locked",
        provider: "resend",
        stage: "disabled",
        fromAddress: null,
        replyTo: null,
        recipients: [],
        fingerprint: null,
        blockers: ["messaging-paused"],
      },
      preflight: { readyForApproval: false, blockers: [], unresolvedSends: 0 },
      approval: { id: "still-open", revokedAt: null, consumedAt: null, canSend: false },
    });
    api.changePilotLiveEmail.mockResolvedValue({ ok: true, outcome: "revoked" });
    fireEvent.click(await screen.findByRole("button", { name: "撤銷內部批准" }));
    expect(api.changePilotLiveEmail).toHaveBeenCalledWith({
      data: { action: "revoke", id: "still-open" },
    });
    expect(screen.queryByRole("button", { name: /批准內部測試|發送內部測試/ })).toBeNull();
  });
  it("shows staged sender, reply-to and allowlist while the messaging pause still blocks arming", async () => {
    panel({
      ...baseState,
      readiness: {
        ...baseState.readiness,
        configured: false,
        reason: "profile-locked",
        fingerprint: null,
        blockers: ["messaging-paused"],
      },
      preflight: { readyForApproval: false, blockers: [], unresolvedSends: 0 },
    });
    await screen.findByRole("region", { name: "內部實郵準備" });
    expect(screen.getByText("noreply@example.test")).toBeTruthy();
    expect(
      screen.getByText(/internal\.one@example\.test、internal\.two@example\.test/),
    ).toBeTruthy();
    expect(screen.getByText(/KOSSILON_PAUSE_CLIENT_MESSAGING 目前暫停訊息/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /批准內部測試|發送內部測試/ })).toBeNull();
    expect(screen.queryByLabelText("負責職員")).toBeNull();
  });
  it("blocks new approval and sending while a prior internal send is unresolved", async () => {
    panel({
      ...baseState,
      approval: {
        id: "still-open",
        recipient: recipients[1],
        provider: "resend",
        fromAddress: "noreply@example.test",
        owner: "Example Owner",
        approver: "Example Admin",
        approvedAt: "2026-12-16T12:00:00.000Z",
        expiresAt: "2026-12-16T13:00:00.000Z",
        consumedAt: null,
        revokedAt: null,
        eligible: true,
        state: "open",
        suppressed: false,
        canSend: true,
      },
      preflight: {
        readyForApproval: false,
        blockers: ["unresolved-sends"],
        unresolvedSends: 1,
      },
    });
    expect(await screen.findByText(/有送出中或結果未確定的內部紀錄/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /發送內部測試|批准內部測試/ })).toBeNull();
    expect(screen.queryByLabelText("負責職員")).toBeNull();
    expect(screen.getByRole("button", { name: "撤銷內部批准" })).toBeTruthy();
  });
  it("blocks a new approval when the rolling quota is exhausted", async () => {
    panel({
      ...baseState,
      quota: { used: 5, limit: 5, remaining: 0 },
      preflight: { readyForApproval: false, blockers: ["quota-exhausted"], unresolvedSends: 0 },
    });
    expect(await screen.findByText(/已達五次供應商嘗試上限/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /批准內部測試/ })).toBeNull();
    expect(screen.queryByLabelText("負責職員")).toBeNull();
  });
  it("sends only an approved one-use internal test and reconciles the provider receipt", async () => {
    const state = {
      ...baseState,
      approval: {
        id: "22222222-2222-4222-8222-222222222222",
        recipient: recipients[1],
        provider: "resend",
        fromAddress: "noreply@example.test",
        owner: "Example Owner",
        approver: "Example Admin",
        approvedAt: "2026-12-16T12:00:00.000Z",
        expiresAt: "2026-12-16T13:00:00.000Z",
        consumedAt: null,
        revokedAt: null,
        eligible: true,
        state: "open",
        suppressed: false,
        canSend: true,
      },
      messages: [],
    };
    panel(state);
    await screen.findByRole("region", { name: "內部實郵準備" });
    api.changePilotLiveEmail.mockResolvedValueOnce({
      ok: true,
      outcome: "accepted",
      duplicate: false,
    });
    fireEvent.click(screen.getByRole("button", { name: "發送內部測試" }));
    expect(await screen.findByText("供應商已接受內部測試郵件，回執已記錄。")).toBeTruthy();
    expect(api.changePilotLiveEmail).toHaveBeenCalledWith({
      data: { action: "send", id: state.approval.id },
    });
  });
  it("shows receipts and offers reconciliation only for a stored provider reference", async () => {
    panel({
      ...baseState,
      approval: {
        id: "a",
        recipient: recipients[1],
        provider: "resend",
        fromAddress: "noreply@example.test",
        owner: "Example Owner",
        approver: "Example Admin",
        approvedAt: "2026-12-16T12:00:00.000Z",
        expiresAt: "2026-12-16T13:00:00.000Z",
        consumedAt: "2026-12-16T12:01:00.000Z",
        revokedAt: null,
        eligible: true,
        state: "consumed",
        suppressed: false,
        canSend: false,
      },
      messages: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          approvalId: "a",
          recipient: recipients[1],
          status: "delivered",
          errorCode: null,
          hasProviderMessageId: true,
          canReconcile: true,
          createdAt: "2026-12-16T12:01:00.000Z",
          updatedAt: "2026-12-16T12:01:20.000Z",
          acceptedAt: "2026-12-16T12:01:05.000Z",
          deliveredAt: "2026-12-16T12:01:20.000Z",
          terminalAt: null,
        },
      ],
      quota: { used: 1, limit: 5, remaining: 4 },
    });
    await screen.findByRole("region", { name: "內部實郵準備" });
    expect(screen.getByText("已送達")).toBeTruthy();
    api.changePilotLiveEmail.mockResolvedValue({ ok: true, outcome: "delivered", changed: false });
    fireEvent.click(screen.getByRole("button", { name: "核對送達" }));
    expect(await screen.findByText("供應商確認內部測試郵件已送達。")).toBeTruthy();
    expect(api.changePilotLiveEmail).toHaveBeenCalledWith({
      data: { action: "reconcile", id: "33333333-3333-4333-8333-333333333333" },
    });
  });
  it("blocks sending to a suppressed address while keeping revocation available", async () => {
    panel({
      ...baseState,
      approval: {
        id: "a",
        recipient: recipients[1],
        provider: "resend",
        fromAddress: "noreply@example.test",
        owner: "Example Owner",
        approver: "Example Admin",
        approvedAt: "2026-12-16T12:00:00.000Z",
        expiresAt: "2026-12-16T13:00:00.000Z",
        consumedAt: null,
        revokedAt: null,
        eligible: true,
        state: "open",
        suppressed: true,
        canSend: false,
      },
      suppressions: [
        { email: recipients[1], reason: "bounce", createdAt: "2026-12-16T12:02:00.000Z" },
      ],
    });
    await screen.findByRole("region", { name: "內部實郵準備" });
    expect(screen.getByText("此地址已被抑制，不能發送。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "發送內部測試" })).toBeNull();
    expect(screen.getByRole("button", { name: "撤銷內部批准" })).toBeTruthy();
  });
});
