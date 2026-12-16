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
      <CommercialControlPanel />
    </QueryClientProvider>,
  );
}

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
