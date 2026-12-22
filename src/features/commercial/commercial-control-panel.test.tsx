// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { assessEntitlements, type CommercialSubscription, type UsageCounts } from "./entitlements";
import { PLAN_CATALOG } from "./plans";
import { COST_MODEL, estimateInfrastructureCost, estimateMargin } from "./usage";
import type { CommercialInvoiceView, CommercialStatus } from "./repository";

const api = vi.hoisted(() => ({
  getCommercialStatus: vi.fn(),
  changeCommercialSubscription: vi.fn(),
  changeCommercialCollection: vi.fn(),
  changeCommercialCheckout: vi.fn(),
  recordCommercialUsageSnapshot: vi.fn(),
}));
vi.mock("./server-fns", () => api);
import { CommercialControlPanel } from "./commercial-control-panel";

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const now = new Date("2026-12-16T04:00:00.000Z");
const subscription: CommercialSubscription = {
  id: "11111111-1111-4111-8111-111111111111",
  workspaceId: "22222222-2222-4222-8222-222222222222",
  planKey: "starter",
  status: "active",
  currency: "HKD",
  monthlyPriceCents: 180_000,
  trialEndsAt: null,
  graceEndsAt: null,
  overrides: {
    activeCompanies: null,
    staffSeats: null,
    storageBytes: null,
    monthlyScans: null,
    monthlyOutboundMessages: null,
  },
  revision: 2,
  updatedAt: "2026-12-16T03:00:00.000Z",
};
const usageCounts: UsageCounts = {
  activeCompanies: 82,
  activeStaff: 3,
  storageBytes: 2 * 1024 ** 3,
  documentsScanned: 120,
  outboundMessages: 40,
};
function configuredStatus(invoices: CommercialInvoiceView[] = []): CommercialStatus {
  const entitlement = assessEntitlements({ subscription, usage: usageCounts, now });
  const cost = estimateInfrastructureCost(usageCounts);
  const margin = estimateMargin(subscription.monthlyPriceCents, cost.totalCents);
  return {
    checkout: null,
    subscription,
    entitlement,
    usage: {
      ...usageCounts,
      periodStart: "2026-12-01",
      periodEnd: "2027-01-01",
      costEstimate: cost,
      costEstimateCents: cost.totalCents,
      revenueEstimateCents: margin.revenueCents,
      grossMarginCents: margin.grossMarginCents,
      marginBps: margin.marginBps,
    },
    invoices,
    snapshots: [],
    subscriptionEvents: [],
    collectionEvents: [],
    plans: PLAN_CATALOG,
    costModel: COST_MODEL,
  };
}
function unconfiguredStatus(): CommercialStatus {
  const entitlement = assessEntitlements({ subscription: null, usage: usageCounts, now });
  const cost = estimateInfrastructureCost(usageCounts);
  return {
    checkout: null,
    subscription: null,
    entitlement,
    usage: {
      ...usageCounts,
      periodStart: "2026-12-01",
      periodEnd: "2027-01-01",
      costEstimate: cost,
      costEstimateCents: cost.totalCents,
      revenueEstimateCents: null,
      grossMarginCents: null,
      marginBps: null,
    },
    invoices: [],
    snapshots: [],
    subscriptionEvents: [],
    collectionEvents: [],
    plans: PLAN_CATALOG,
    costModel: COST_MODEL,
  };
}
function renderPanel(status: CommercialStatus | null) {
  api.getCommercialStatus.mockResolvedValue(status);
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CommercialControlPanel actorScope="admin-one" />
    </QueryClientProvider>,
  );
}

const openInvoice: CommercialInvoiceView = {
  id: "44444444-4444-4444-8444-444444444444",
  invoiceNumber: "INV-20261216-A1B2C3D4",
  planKey: "starter",
  currency: "HKD",
  amountCents: 8000,
  description: "Test subscription",
  dueDate: "2026-12-31",
  periodStart: null,
  periodEnd: null,
  voidedAt: null,
  voidReason: null,
  createdBy: "Admin One",
  createdAt: now.toISOString(),
  payments: [],
  credits: [],
  summary: {
    approvedCents: 0,
    simulatedCents: 0,
    providerTestCents: 0,
    reversedCents: 0,
    pendingCents: 0,
    creditedCents: 0,
    outstandingCents: 8000,
    availableToRecordCents: 8000,
    status: "open",
    overdue: false,
  },
};

describe("Admin billing simulation", () => {
  it("clears the previous Admin's billing data while another session is being verified", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = (scope: string) => (
      <QueryClientProvider client={client}>
        <CommercialControlPanel key={scope} actorScope={scope} />
      </QueryClientProvider>
    );
    api.getCommercialStatus
      .mockResolvedValueOnce(configuredStatus([openInvoice]))
      .mockResolvedValueOnce(null);
    const { rerender } = render(view("admin-one"));
    expect(await screen.findByText(/Test subscription/)).toBeTruthy();
    rerender(view("other-session"));
    expect(screen.queryByText(/Test subscription/)).toBeNull();
    expect(await screen.findByText(/商業控制未部署/)).toBeTruthy();
  });
  it("shows a two-step mock action only on eligible balances and never collects card data", async () => {
    const state = configuredStatus([openInvoice]);
    state.checkout = {
      enabled: true,
      mode: "mock",
      sessions: [],
      receipts: [],
      exceptions: [],
    };
    renderPanel(state);
    const start = await screen.findByRole("button", { name: "開始模擬付款" });
    expect(screen.queryByLabelText(/卡號|card number/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "模擬付款成功" })).toBeNull();
    api.changeCommercialCheckout.mockResolvedValue({ ok: true, outcome: "checkout-started" });
    fireEvent.click(start);
    await waitFor(() =>
      expect(api.changeCommercialCheckout).toHaveBeenCalledWith({
        data: {
          action: "start",
          invoiceId: openInvoice.id,
          expectedCents: 8000,
          idempotencyKey: expect.any(String),
        },
      }),
    );
  });
  it("shows outstanding review evidence and submits only the session and chosen result", async () => {
    const state = configuredStatus([openInvoice]);
    const id = crypto.randomUUID();
    state.checkout = {
      enabled: true,
      mode: "mock",
      sessions: [
        {
          id,
          invoiceId: openInvoice.id,
          invoiceNumber: openInvoice.invoiceNumber,
          amountCents: 8000,
          status: "open",
          provider: "mock",
          providerMode: "mock",
          providerSessionId: null,
          providerPaymentId: null,
          createdAt: now.toISOString(),
          expiresAt: new Date(+now + 1800000).toISOString(),
          createdBy: "Admin One",
          reversedCents: 0,
          providerExpiryState: null,
          providerExpiryError: null,
        },
      ],
      receipts: [
        {
          id: crypto.randomUUID(),
          eventId: "event_100",
          kind: "payment.succeeded",
          provider: "mock",
          providerMode: "mock",
          verificationMethod: "mock_simulation",
          sessionId: id,
          invoiceNumber: openInvoice.invoiceNumber,
          currency: "HKD",
          amountCents: 7900,
          receivedAt: now.toISOString(),
          disposition: "review",
          actor: null,
        },
      ],
      exceptions: [
        {
          id: crypto.randomUUID(),
          reason: "amount",
          kind: "payment.succeeded",
          eventId: "event_100",
          invoiceNumber: openInvoice.invoiceNumber,
          currency: "HKD",
          amountCents: 7900,
          receivedAt: now.toISOString(),
          acknowledgedAt: null,
          acknowledgedBy: null,
        },
      ],
    };
    renderPanel(state);
    expect(await screen.findByText(/金額不符/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "標記已查閱" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "開始模擬付款" })).toBeNull();
    api.changeCommercialCheckout.mockResolvedValue({ ok: true, outcome: "mock-review" });
    fireEvent.click(screen.getByRole("button", { name: "模擬付款成功" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    await waitFor(() =>
      expect(api.changeCommercialCheckout).toHaveBeenCalledWith({
        data: { action: "simulate", sessionId: id, kind: "payment.succeeded" },
      }),
    );
    expect(await screen.findByText(/已列入對賬清單/)).toBeTruthy();
  });
  it("retains mock evidence but suppresses checkout actions when the adapter is disabled", async () => {
    const state = configuredStatus([openInvoice]);
    state.checkout = {
      enabled: false,
      mode: "disabled",
      receipts: [],
      exceptions: [],
      sessions: [],
    };
    renderPanel(state);
    expect(await screen.findByText(/付款功能已停用/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "開始模擬付款" })).toBeNull();
    expect(screen.getByText("收款憑證、審批及貸項")).toBeTruthy();
  });
  it("shows Stripe test mode with hosted checkout and no mock simulation controls", async () => {
    const state = configuredStatus([openInvoice]);
    state.checkout = {
      enabled: true,
      mode: "stripe_test",
      sessions: [],
      receipts: [],
      exceptions: [],
    };
    renderPanel(state);
    expect(await screen.findByText(/Stripe 測試模式付款 · 不會有真實扣款/)).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Stripe 測試付款對賬" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "開始模擬付款" })).toBeNull();
    expect(screen.queryByRole("button", { name: "模擬付款成功" })).toBeNull();
    expect(screen.queryByLabelText(/卡號|card number/i)).toBeNull();
    api.changeCommercialCheckout.mockResolvedValue({
      ok: true,
      outcome: "checkout-started",
    });
    fireEvent.click(screen.getByRole("button", { name: "前往 Stripe 測試付款" }));
    await waitFor(() =>
      expect(api.changeCommercialCheckout).toHaveBeenCalledWith({
        data: {
          action: "start",
          invoiceId: openInvoice.id,
          expectedCents: 8000,
          idempotencyKey: expect.any(String),
        },
      }),
    );
  });
});

describe("invoice reopened by a refund", () => {
  it.each([
    ["stripe_test", "stripe", "test", "前往 Stripe 測試付款"],
    ["mock", "mock", "mock", "開始模擬付款"],
  ] as const)(
    "offers a new %s checkout for the reopened balance",
    async (mode, provider, providerMode, label) => {
      const state = configuredStatus([
        {
          ...openInvoice,
          summary: {
            ...openInvoice.summary,
            reversedCents: 3000,
            outstandingCents: 3000,
            availableToRecordCents: 3000,
            status: "partially_refunded",
          },
        },
      ]);
      state.checkout = {
        enabled: true,
        mode,
        sessions: [
          {
            id: "77777777-7777-4777-8777-777777777777",
            invoiceId: openInvoice.id,
            invoiceNumber: openInvoice.invoiceNumber,
            amountCents: 8000,
            status: "settled",
            provider,
            providerMode,
            providerSessionId: null,
            providerPaymentId: null,
            createdBy: "Admin One",
            createdAt: "2026-12-16T03:30:00.000Z",
            expiresAt: "2026-12-16T04:00:00.000Z",
            reversedCents: 3000,
            providerExpiryState: null,
            providerExpiryError: null,
          },
        ],
        receipts: [],
        exceptions: [],
      };
      renderPanel(state);
      api.changeCommercialCheckout.mockResolvedValue({ ok: true, outcome: "checkout-started" });
      fireEvent.click(await screen.findByRole("button", { name: label }));
      await waitFor(() =>
        expect(api.changeCommercialCheckout).toHaveBeenCalledWith({
          data: {
            action: "start",
            invoiceId: openInvoice.id,
            expectedCents: 3000,
            idempotencyKey: expect.any(String),
          },
        }),
      );
    },
  );
});

describe("won Stripe dispute", () => {
  it("shows the win for review and never offers it to the mock simulator", async () => {
    const state = configuredStatus([openInvoice]);
    const session = {
      id: "77777777-7777-4777-8777-777777777777",
      invoiceId: openInvoice.id,
      invoiceNumber: openInvoice.invoiceNumber,
      amountCents: 8000,
      status: "settled" as const,
      provider: "mock" as const,
      providerMode: "mock" as const,
      providerSessionId: null,
      providerPaymentId: null,
      createdBy: "Admin One",
      createdAt: "2026-12-16T03:30:00.000Z",
      expiresAt: "2026-12-16T04:00:00.000Z",
      reversedCents: 0,
      providerExpiryState: null,
      providerExpiryError: null,
    };
    state.checkout = {
      enabled: true,
      mode: "mock",
      sessions: [session],
      receipts: [
        {
          id: "88888888-8888-4888-8888-888888888888",
          eventId: "evt_won",
          kind: "chargeback.won",
          provider: "stripe",
          providerMode: "test",
          verificationMethod: "provider_signature",
          sessionId: session.id,
          invoiceNumber: openInvoice.invoiceNumber,
          amountCents: 8000,
          currency: "HKD",
          receivedAt: "2026-12-16T03:40:00.000Z",
          disposition: "review",
          actor: null,
        },
      ],
      exceptions: [
        {
          id: "99999999-9999-4999-8999-999999999999",
          reason: "chargeback_won",
          eventId: "evt_won",
          kind: "chargeback.won",
          invoiceNumber: openInvoice.invoiceNumber,
          currency: "HKD",
          amountCents: 8000,
          receivedAt: "2026-12-16T03:40:00.000Z",
          acknowledgedAt: null,
          acknowledgedBy: null,
        },
      ],
    };
    renderPanel(state);
    expect(await screen.findByText(/拒付爭議勝訴，款項已恢復，請核對/)).toBeTruthy();
    expect(screen.getAllByText(/拒付爭議勝訴(?!，)/).length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "模擬退款" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "模擬拒付" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /模擬拒付爭議勝訴/ })).toBeNull();
  });
});

describe("commercial control plane panel", () => {
  it("explains the unavailable state when migration 0095 or permission is absent", async () => {
    renderPanel(null);
    expect(await screen.findByText(/商業控制未部署/)).toBeTruthy();
  });

  it("initializes an unpaid, explicitly scoped subscription only after a reason is entered", async () => {
    renderPanel(unconfiguredStatus());
    expect(await screen.findByText("尚未建立訂閱紀錄")).toBeTruthy();
    expect(screen.getByText("只觀察，不封鎖寫入")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "建立內部賬單" })).toBeNull();
    api.changeCommercialSubscription.mockResolvedValue({
      ok: true,
      outcome: "subscription-initialized",
    });
    fireEvent.change(screen.getByLabelText("訂閱方案"), { target: { value: "professional" } });
    fireEvent.change(screen.getByLabelText("訂閱狀態"), { target: { value: "active" } });
    fireEvent.change(screen.getByLabelText("合約月費（HKD）"), { target: { value: "2200" } });
    fireEvent.change(screen.getByLabelText("紀錄原因"), {
      target: { value: "Signed fictional design-partner agreement" },
    });
    fireEvent.click(screen.getByRole("button", { name: "建立訂閱紀錄" }));
    await waitFor(() =>
      expect(api.changeCommercialSubscription).toHaveBeenCalledWith({
        data: {
          action: "initialize",
          planKey: "professional",
          status: "active",
          trialDays: null,
          monthlyPriceCents: 220_000,
          reason: "Signed fictional design-partner agreement",
        },
      }),
    );
  });

  it("shows observe-only limits, creates an internal invoice and records a usage snapshot", async () => {
    renderPanel(configuredStatus());
    expect((await screen.findAllByText("Starter")).length).toBeGreaterThan(0);
    expect(screen.getByText("只觀察，不封鎖寫入")).toBeTruthy();
    expect(screen.getByText(/合約月費 HK\$1,800\.00/)).toBeTruthy();
    expect(screen.getByText("接近上限")).toBeTruthy();
    api.changeCommercialCollection.mockResolvedValue({
      ok: true,
      outcome: "invoice-created",
      id: "33333333-3333-4333-8333-333333333333",
    });
    fireEvent.change(screen.getByLabelText("賬單說明"), {
      target: { value: "Fictional January 2027 SaaS subscription" },
    });
    fireEvent.change(screen.getByLabelText("金額（HKD）"), { target: { value: "1800" } });
    fireEvent.change(screen.getByLabelText("到期日"), { target: { value: "2027-01-31" } });
    fireEvent.click(screen.getByRole("button", { name: "建立內部賬單" }));
    await waitFor(() =>
      expect(api.changeCommercialCollection).toHaveBeenCalledWith({
        data: expect.objectContaining({
          action: "create-invoice",
          idempotencyKey: expect.any(String),
          description: "Fictional January 2027 SaaS subscription",
          amountCents: 180_000,
          currency: "HKD",
          dueDate: "2027-01-31",
          periodStart: null,
          periodEnd: null,
        }),
      }),
    );
    api.recordCommercialUsageSnapshot.mockResolvedValue({
      ok: true,
      outcome: "snapshot-recorded",
    });
    fireEvent.click(screen.getByRole("button", { name: "記錄本月用量快照" }));
    await waitFor(() => expect(api.recordCommercialUsageSnapshot).toHaveBeenCalledTimes(1));
    expect(screen.getByText(/成本為規劃估算，並非供應商賬單/)).toBeTruthy();
  });

  it("refuses 1e3 and three-decimal amounts with a Traditional Chinese reason", async () => {
    renderPanel(configuredStatus());
    await screen.findAllByText("Starter");
    fireEvent.change(screen.getByLabelText("賬單說明"), {
      target: { value: "Fictional January 2027 SaaS subscription" },
    });
    for (const value of ["1e3", "10.005"]) {
      const amount = screen.getByLabelText("金額（HKD）") as HTMLInputElement;
      fireEvent.change(amount, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "建立內部賬單" }));
      await waitFor(() => expect(amount.validationMessage).toMatch(/兩位小數/));
    }
    expect(api.changeCommercialCollection).not.toHaveBeenCalled();
  });

  it("shows a refunded checkout invoice as refunded, never as settled", async () => {
    renderPanel(
      configuredStatus([
        {
          ...openInvoice,
          summary: {
            ...openInvoice.summary,
            providerTestCents: 8000,
            reversedCents: 3000,
            outstandingCents: 3000,
            availableToRecordCents: 3000,
            status: "partially_refunded",
          },
        },
      ]),
    );
    expect(await screen.findByText("已部分退款（尚欠餘額）")).toBeTruthy();
    expect(screen.queryByText("Stripe 測試已結清")).toBeNull();
    expect(screen.getByText("已退款／拒付")).toBeTruthy();
  });

  it("requires a different Admin to review a pending manual payment", async () => {
    const invoice: CommercialInvoiceView = {
      id: "44444444-4444-4444-8444-444444444444",
      invoiceNumber: "INV-20261216-A1B2C3D4",
      planKey: "starter",
      currency: "HKD",
      amountCents: 180_000,
      description: "Fictional January SaaS subscription",
      dueDate: "2026-12-31",
      periodStart: "2027-01-01",
      periodEnd: "2027-02-01",
      voidedAt: null,
      voidReason: null,
      createdBy: "Admin One",
      createdAt: "2026-12-16T03:30:00.000Z",
      summary: {
        approvedCents: 0,
        simulatedCents: 0,
        providerTestCents: 0,
        reversedCents: 0,
        pendingCents: 180_000,
        creditedCents: 0,
        outstandingCents: 180_000,
        availableToRecordCents: 0,
        status: "open",
        overdue: false,
      },
      payments: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          invoiceId: "44444444-4444-4444-8444-444444444444",
          amountCents: 180_000,
          method: "fps",
          reference: "FPS-H-0001",
          receivedOn: "2026-12-16",
          status: "pending",
          submittedById: "66666666-6666-4666-8666-666666666666",
          submittedBy: "Admin One",
          submittedAt: "2026-12-16T03:40:00.000Z",
          reviewedBy: null,
          reviewedAt: null,
          reviewReason: null,
          canReview: true,
        },
      ],
      credits: [],
    };
    renderPanel(configuredStatus([invoice]));
    expect(await screen.findByText(/INV-20261216-A1B2C3D4/)).toBeTruthy();
    expect(screen.getAllByText(/待審批/).length).toBeGreaterThan(0);
    api.changeCommercialCollection.mockResolvedValue({
      ok: true,
      outcome: "payment-reviewed",
    });
    fireEvent.change(screen.getByLabelText("審批備註 FPS-H-0001"), {
      target: { value: "Fictional FPS statement matches" },
    });
    fireEvent.click(screen.getByRole("button", { name: "批准入賬" }));
    await waitFor(() =>
      expect(api.changeCommercialCollection).toHaveBeenCalledWith({
        data: {
          action: "review-payment",
          paymentId: "55555555-5555-4555-8555-555555555555",
          decision: "approved",
          reason: "Fictional FPS statement matches",
        },
      }),
    );
  });
});
