// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Suspense } from "react";
import type { OperationsHealthView } from "@/features/operations/server-fns";

const state = vi.hoisted(() => ({
  query: vi.fn(),
  portfolio: vi.fn(),
  search: {} as Record<string, unknown>,
  dataMode: "production",
}));
vi.mock("@/features/operations/portfolio-server", () => ({ getPortfolioPage: state.portfolio }));
vi.mock("@/features/operations/server-fns", () => ({
  getOperationsHealth: state.query,
  // The reminder preview fetches its own read; an empty successful preview keeps
  // the panel inert here instead of turning its independent failure into a second
  // role="alert" that this suite's assertions are not about.
  getReminderPreview: async () => ({
    businessDate: "2026-10-07",
    counts: { eligible: 0, skipped: 0, requiresReview: 0, total: 0 },
    bySkipReason: {
      no_primary_contact: 0,
      unreachable_primary_contact: 0,
      no_configured_channel: 0,
      no_portal_origin: 0,
    },
    rows: [],
    truncated: { annual: false, subscriptions: false },
  }),
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({
      dataMode: state.dataMode,
      actor: { active: true, role: "Staff", userId: "user", authUserId: "staff", teamId: "team" },
    }),
    useSearch: () => state.search,
    useNavigate: () => vi.fn(),
  }),
  Link: ({ children }: { children: React.ReactNode }) => <a href="/annual-returns">{children}</a>,
}));
import { Route } from "./operations";
import { assessTrustOperations } from "@/features/trust/controls";
const Page = Route.options.component!;
const instant = "2026-10-07T16:05:00.000Z";
const queue = {
  pending: 1,
  dueNow: 1,
  processing: 0,
  retrying: 0,
  failed: 0,
  oldestPendingAt: instant,
};
function view(): OperationsHealthView {
  const value: Omit<OperationsHealthView, "trust" | "reminderSafety"> = {
    schema: {
      state: "current",
      missing: [],
      ahead: [],
      appliedCount: 50,
      expectedCount: 50,
      summary: "結構一致",
    },
    releaseCompatibility: null,
    maintenance: {
      state: "healthy",
      lastRunAt: instant,
      lastSuccessAt: instant,
      lagSeconds: 0,
      toleranceSeconds: 600,
      failedPasses: [],
      summary: "排程按時執行",
    },
    recentRuns: [
      {
        id: "controlled-run",
        scheduledFor: instant,
        startedAt: instant,
        finishedAt: instant,
        durationMs: 1,
        outcome: "succeeded",
        failedPasses: [],
        dispatch: null,
        triggerSource: "scheduled",
        platformTriggerVerified: true,
      },
    ],
    queues: {
      documentScans: queue,
      documentAnalysis: { ...queue, oldestPendingAt: null },
      notifications: { ...queue, oldestPendingAt: null },
      handoffsAwaitingTransmission: 0,
    },
    blockedIntegrations: [],
    staleBlockers: [],
    capabilities: [
      {
        id: "database",
        capability: "受控資料庫",
        implemented: true,
        configured: true,
        health: "healthy",
        lastVerifiedAt: instant,
        approvalRequired: true,
        owner: "DB owner",
        nextAction: "核對",
        summary: "已記錄驗證",
      },
    ],
    lastSuccessLookupKnown: true,
    executionScope: "safe-maintenance-only",
    schedulerLeases: { startedUnknown: 0, claimedExpired: 0, lastStartedAt: null },
    diagnostics: null,
  };
  return {
    ...value,
    trust: assessTrustOperations({
      now: instant,
      schema: value.schema,
      maintenance: value.maintenance,
      queues: value.queues,
      schedulerLeases: value.schedulerLeases,
    }),
    reminderSafety: {
      activeCompanies: 0,
      queuedUnstartedReminders: 0,
      inFlightReminders: 0,
      cancelledByPause: 0,
    },
  };
}
let client: QueryClient;
beforeEach(() => {
  state.dataMode = "production";
  state.search = {};
  state.portfolio.mockReset();
  state.query.mockReset().mockResolvedValue(view());
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
});
afterEach(() => {
  cleanup();
  client.clear();
  onlineManager.setOnline(true);
  vi.useRealTimers();
});
async function flush(ms = 1) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function mount(title = "系統運作") {
  // Resolve the split route before timing the health UI. A cold transform
  // can otherwise consume the entire wait while Suspense shows its fallback.
  await Page.preload?.();
  await act(async () => {
    render(
      <QueryClientProvider client={client}>
        <Suspense fallback={<p>Testing load</p>}>
          <Page />
        </Suspense>
      </QueryClientProvider>,
    );
  });
  // The route commit can be scheduled behind sibling test files in the shared
  // threads pool; give the first paint room instead of calling a loaded runner a
  // product failure.
  await screen.findByRole("heading", { name: title }, { timeout: 5_000 });
}
async function startClock() {
  await screen.findByText("正常", { exact: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date(instant));
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["operations", "health"] });
  });
  await flush();
}

describe("Operations trustworthy observation", () => {
  it("isolates portfolio reads from maintenance controls and never requests the portfolio in demo", async () => {
    state.search = { view: "portfolio", q: "", page: 1, filter: "overview", utm_source: "staff" };
    state.dataMode = "demo";
    await mount();
    expect(state.portfolio).not.toHaveBeenCalled();
    cleanup();
    state.dataMode = "production";
    state.portfolio.mockRejectedValueOnce(new Error("denied"));
    await mount("客戶組合與例外");
    expect(state.portfolio).toHaveBeenCalledTimes(1);
    expect(state.portfolio.mock.calls[0][0].data).toEqual({ q: "", page: 1, filter: "overview" });
    expect(state.query).not.toHaveBeenCalled();
    expect(screen.queryByText("資料庫結構")).toBeNull();
    expect(screen.queryByRole("button", { name: /發送/ })).toBeNull();
  });
  it("labels and converts UTC run, queue and verification timestamps across HK midnight", async () => {
    await mount();
    await screen.findByText("正常", { exact: true });
    expect(screen.getByText(/香港時間/)).toBeTruthy();
    expect(screen.getAllByText("2026-10-08 00:05").length).toBeGreaterThanOrEqual(4);
    expect(screen.getByText(/最後驗證：2026-10-08 00:05/)).toBeTruthy();
    expect(screen.queryByText("2026-10-07 16:05")).toBeNull();
  });

  it("refreshes an open page and replaces a healthy result with the server's stale result", async () => {
    await mount();
    await startClock();
    const stale = view();
    stale.maintenance = { ...stale.maintenance!, state: "stale", summary: "最新排程已過期" };
    state.query.mockResolvedValue(stale);
    await flush(60_000);
    await flush();
    expect(screen.getByText("排程已停止")).toBeTruthy();
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
  });

  it("hides cached green status after a refresh error and allows recovery", async () => {
    await mount();
    await startClock();
    state.query.mockRejectedValue(new Error("Controlled unavailable"));
    await flush(60_000);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("無法載入");
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
    state.query.mockResolvedValue(view());
    fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
    await flush();
    await flush();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("正常", { exact: true })).toBeTruthy();
  });

  it.each(["status", "statusCode"])(
    "retains stale numerical observations after a 503 (%s) and replaces them on retry",
    async (key) => {
      await mount();
      await startClock();
      state.query.mockRejectedValue(
        Object.assign(new Error("Service unavailable"), { [key]: 503 }),
      );
      await flush(60_000);
      await flush();
      const previous = screen.getByRole("region", { name: "上次成功讀取（已過期）" });
      expect(previous.textContent).toContain("待處理1");
      expect(previous.textContent).toContain("50個遷移");
      expect(within(previous).getAllByText(/2026-10-08 00:05/).length).toBeGreaterThanOrEqual(1);
      expect(screen.getByRole("alert").textContent).toContain("現時狀態未知");
      expect(screen.queryByText("正常", { exact: true })).toBeNull();
      const recovered = view();
      recovered.queues!.documentScans = { ...recovered.queues!.documentScans, pending: 7 };
      state.query.mockResolvedValue(recovered);
      fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
      await flush();
      await flush();
      expect(screen.queryByRole("region", { name: "上次成功讀取（已過期）" })).toBeNull();
      expect(screen.getByText("7", { exact: true })).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  it("does not disclose the cached observation after an access denial", async () => {
    await mount();
    await startClock();
    state.query.mockRejectedValue(Object.assign(new Error("Access denied"), { status: 403 }));
    await flush(60_000);
    await flush();
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "上次成功讀取（已過期）" })).toBeNull();
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
  });

  it("shows pending state instead of an empty operational screen", async () => {
    state.query.mockImplementation(() => new Promise(() => {}));
    await mount();
    expect(screen.getByRole("status").textContent).toContain("正在載入");
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
  });

  it("keeps cached green hidden while reconnect waits for a new response", async () => {
    await mount();
    await startClock();
    let resolveHealth!: (value: OperationsHealthView) => void;
    state.query.mockImplementation(
      () =>
        new Promise<OperationsHealthView>((resolve) => {
          resolveHealth = resolve;
        }),
    );
    await act(async () => {
      onlineManager.setOnline(false);
    });
    await flush(60_000);
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("連線暫停");
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
    await act(async () => {
      onlineManager.setOnline(true);
    });
    await flush();
    expect(screen.queryByText("正常", { exact: true })).toBeNull();
    await act(async () => {
      resolveHealth(view());
    });
    await flush();
    expect(screen.getByText("正常", { exact: true })).toBeTruthy();
  });

  it("does not start a production health request in demo mode", async () => {
    state.dataMode = "demo";
    await mount();
    vi.useFakeTimers();
    await flush(120_000);
    expect(screen.getByText(/示範模式只顯示虛構排程/)).toBeTruthy();
    expect(screen.getByText(/已發送訊息：0/)).toBeTruthy();
    expect(state.query).not.toHaveBeenCalled();
  });
});
