// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense } from "react";
const state = vi.hoisted(() => ({
  query: vi.fn(),
  decisions: vi.fn(),
  metrics: vi.fn(),
  other: vi.fn(),
  actor: undefined as undefined | { active: boolean; authUserId: string; teamId?: string },
  navigate: vi.fn(),
  search: { view: "chaseToday", q: "", sort: "deadline", cursor: undefined as string | undefined },
}));
vi.mock("@/features/operations/today-reminders-server", () => ({
  getTodayReminderDecisions: state.decisions,
}));
vi.mock("@/features/annual-return/server-fns", () => ({
  getAnnualReturnWorkViews: state.query,
  getAnnualReturnWorkPage: async ({ data }: { data: { view: string } }) => {
    const results = await state.query();
    return {
      rows:
        results.find((v: { definition: { key: string } }) => v.definition.key === data.view)
          ?.rows ?? [],
      nextCursor: results.length > 5 ? "controlled-cursor" : null,
    };
  },
  getAnnualReturnWorkMetrics: state.metrics,
}));
vi.mock("@/features/annual-return/work-views-other-server", () => ({
  getOtherBusinessWorkPage: state.other,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({ dataMode: "production", actor: state.actor }),
    useSearch: () => state.search,
  }),
  useNavigate: () => state.navigate,
  Link: ({
    children,
    search,
    params,
    ...props
  }: {
    children: import("react").ReactNode;
    search?: Record<string, string>;
    params?: unknown;
  }) => (
    <a
      href="#controlled-local"
      {...props}
      data-search={JSON.stringify(search)}
      data-params={JSON.stringify(params)}
    >
      {children}
    </a>
  ),
}));
import { WORK_VIEWS } from "@/features/annual-return/work-views";
import { Route } from "./today";
const Page = Route.options.component!;
afterEach(cleanup);
beforeEach(() => {
  vi.clearAllMocks();
  state.search = { view: "chaseToday", q: "", sort: "deadline", cursor: undefined };
  state.decisions.mockReset().mockResolvedValue([]);
  state.actor = undefined;
  state.metrics.mockReset().mockResolvedValue({
    chaseToday: 10000,
    newlyReceived: 0,
    awaitingMyReview: 0,
    readyToFile: 0,
    returnsAndExceptions: 0,
  });
  state.other.mockReset().mockResolvedValue({ rows: [], nextCursor: null });
});
async function mount(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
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
}
describe("Today truthful journey state", () => {
  // Under the full parallel suite the default 1s wait for the first render was
  // occasionally not enough (seen at 1086ms), so it allows 5s.
  it("uses server totals and offers explicit next-page navigation", async () => {
    state.query.mockResolvedValue([
      ...WORK_VIEWS.map((definition) => ({ definition, rows: [] })),
      { sentinel: true },
    ]);
    await mount();
    await screen.findByRole("button", { name: "今日要追 (10000)" }, { timeout: 5000 });
    fireEvent.click(screen.getByRole("button", { name: "下一頁工作" }));
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ cursor: "controlled-cursor" }) }),
    );
  });
  it("shows loading before data exists", async () => {
    state.query.mockImplementation(() => new Promise(() => {}));
    await mount();
    expect((await screen.findByRole("status")).textContent).toContain("正在載入今日工作");
  });
  it("shows live error and explicit retry; no fake empty work", async () => {
    state.query.mockRejectedValue(new Error("Controlled unavailable"));
    await mount();
    expect((await screen.findByRole("alert")).textContent).toContain("無法載入");
    expect(screen.queryByText("現時沒有這一類工作。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
    await waitFor(() => expect(state.query).toHaveBeenCalledTimes(2));
  });
  it("expands full reason and keeps validated filter in the case return path", async () => {
    state.search = { ...state.search, q: "Harbour" };
    state.query.mockResolvedValue(
      WORK_VIEWS.map((definition) => ({
        definition,
        rows:
          definition.key === "chaseToday"
            ? [
                {
                  caseId: "11111111-1111-4111-8111-111111111111",
                  companyName: "Harbour local",
                  returnYear: 2026,
                  filingDueDate: "2026-10-10",
                  daysRemaining: 8,
                  ownerName: "Controlled owner",
                  blocker:
                    "A very long reason that must remain available to the operator without a clipped line",
                },
              ]
            : [],
      })),
    );
    await mount();
    const reason = await screen.findByText(
      "A very long reason that must remain available to the operator without a clipped line",
    );
    expect(reason.closest("details")).toBeTruthy();
    expect(screen.getByRole("link", { name: "開啟案件" }).getAttribute("data-search")).toContain(
      "q=Harbour",
    );
    fireEvent.change(screen.getByLabelText("搜尋今日工作"), { target: { value: "New search" } });
    expect(state.navigate).toHaveBeenCalled();
  });
});

describe("chase decisions", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const eligible = { caseId: id, status: "eligible", channel: "email" };
  beforeEach(() => {
    state.actor = { authUserId: "staff-a", active: true, teamId: "east" };
    state.search = { ...state.search, q: "Harbour", cursor: "page-two" };
    state.query.mockResolvedValue([
      {
        definition: WORK_VIEWS[0],
        rows: [
          {
            caseId: id,
            companyName: "Harbour Ltd",
            returnYear: 2026,
            ownerName: "陳小姐",
            filingDueDate: "2026-12-20",
            daysRemaining: 5,
            blocker: "prior summary",
            evidence: [
              { label: "董事、成員確認書", status: "Missing" },
              { label: "NAR1", status: "Rejected" },
              { label: "章程", status: "Missing" },
            ],
          },
        ],
      },
    ]);
    state.decisions.mockResolvedValue([eligible]);
  });

  it("shows one intact document and the decision without disclosing more items or implying delivery", async () => {
    await mount();
    await screen.findByText("符合電郵提醒條件");
    expect(screen.getByText("欠缺董事、成員確認書").closest("details")).toBeNull();
    const summary = screen.getByText("另有 2 項");
    expect(summary.closest("details")?.open).toBe(false);
    fireEvent.click(summary);
    expect(screen.getByText("已退回 NAR1").closest("details")?.open).toBe(true);
    expect(screen.getByText("欠缺章程")).toBeTruthy();
    expect(screen.queryByText(/已送出|供應商已接受/)).toBeNull();
    expect(state.decisions).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        data: { caseIds: [id], q: "Harbour" },
      }),
    );
    expect(screen.getByRole("link", { name: "開啟案件" }).getAttribute("data-search")).toContain(
      "cursor=page-two",
    );
  });

  it.each([
    [{ caseId: id, status: "skipped", reason: "no_primary_contact" }, "沒有主要聯絡人"],
    [{ caseId: id, status: "requires_review" }, "文件已退回 · 需人手跟進"],
    [{ caseId: id, status: "historical" }, "歷史匯入 · 不會自動提醒"],
    [{ caseId: id, status: "none" }, "本次沒有自動提醒"],
  ])("explains the safe next step for %j", async (row, label) => {
    state.decisions.mockResolvedValue([row]);
    await mount();
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /發送|寄出|啟用/ })).toBeNull();
  });

  it("keeps the case openable and clears eligibility during an unsuccessful refresh, then retries once", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    await mount(client);
    await screen.findByText("符合電郵提醒條件");
    state.decisions.mockRejectedValueOnce(new Error("private database details"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["annual-return", "today-reminders"] });
    });
    await screen.findByText("提醒狀態未能確認");
    expect(screen.queryByText(/符合電郵提醒條件|private database details/)).toBeNull();
    expect(screen.getByRole("link", { name: "開啟案件" })).toBeTruthy();
    const retry = screen.getByRole("button", { name: "重試提醒預覽" });
    act(() => {
      retry.click();
      retry.click();
    });
    await screen.findByText("符合電郵提醒條件");
    expect(state.decisions).toHaveBeenCalledTimes(3);
    expect(state.query).toHaveBeenCalledTimes(1);
  });

  it("ignores a late response from the previous team even with the same case ID", async () => {
    let finish!: (rows: unknown[]) => void;
    state.decisions
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      )
      .mockResolvedValue([]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = () => (
      <QueryClientProvider client={client}>
        <Suspense>
          <Page />
        </Suspense>
      </QueryClientProvider>
    );
    await Page.preload?.();
    const view = render(tree());
    await screen.findByText("正在核對提醒…");
    state.actor = { ...state.actor!, teamId: "west" };
    view.rerender(tree());
    await screen.findByText("提醒狀態未能確認");
    await act(async () => finish([eligible]));
    expect(screen.queryByText("符合電郵提醒條件")).toBeNull();
    expect(screen.getByRole("button", { name: "重試提醒預覽" })).toBeTruthy();
  });

  it.each(["refresh", "return"])(
    "discards an older preview for unchanged IDs after %s",
    async (mode) => {
      let finish!: (rows: unknown[]) => void;
      let firstSignal: AbortSignal | undefined;
      state.decisions
        .mockImplementationOnce(({ signal }) => {
          firstSignal = signal;
          return new Promise((resolve) => {
            finish = resolve;
          });
        })
        .mockResolvedValue([{ caseId: id, status: "none" }]);
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const tree = () => (
        <QueryClientProvider client={client}>
          <Suspense>
            <Page />
          </Suspense>
        </QueryClientProvider>
      );
      await Page.preload?.();
      const view = render(tree());
      await screen.findByText("正在核對提醒…");
      if (mode === "refresh") {
        let release!: (rows: unknown[]) => void;
        state.query.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        );
        const refresh = client.refetchQueries({ queryKey: ["annual-return", "work-views"] });
        await screen.findByText("正在載入今日工作…");
        await act(async () => {
          release(annualRows());
          await refresh;
        });
      } else {
        state.search = { ...state.search, q: "Other" };
        view.rerender(tree());
        await screen.findByText("本次沒有自動提醒");
        state.search = { ...state.search, q: "Harbour" };
        view.rerender(tree());
      }
      await screen.findByText("本次沒有自動提醒");
      await act(async () => finish([eligible]));
      expect(screen.queryByText("符合電郵提醒條件")).toBeNull();
      expect(firstSignal?.aborted).toBe(true);
    },
  );

  it("refreshes an open chase page, counts and decisions at midnight in Hong Kong", async () => {
    await Page.preload?.();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date("2026-12-12T15:59:58.000Z"));
    try {
      state.decisions.mockResolvedValueOnce([{ caseId: id, status: "none" }]);
      await mount();
      const flush = async (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      await flush(20);
      await flush(20);
      expect(screen.getByText("本次沒有自動提醒")).toBeTruthy();
      await flush(2000);
      await flush(20);
      await flush(20);
      expect(screen.getByText("符合電郵提醒條件")).toBeTruthy();
      expect(state.query).toHaveBeenCalledTimes(2);
      expect(state.metrics).toHaveBeenCalledTimes(2);
      expect(state.decisions).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("does not load reminder decisions for other views", async () => {
    state.search.view = "newlyReceived";
    state.query.mockResolvedValue([
      {
        definition: WORK_VIEWS[1],
        rows: [{ caseId: id, companyName: "Review A", blocker: "等待", daysRemaining: 3 }],
      },
    ]);
    await mount();
    await screen.findByText("Review A");
    expect(state.decisions).not.toHaveBeenCalled();
  });
});

function annualRows() {
  return WORK_VIEWS.map((definition) => ({
    definition,
    rows:
      definition.key === "chaseToday"
        ? [
            {
              caseId: "11111111-1111-4111-8111-111111111111",
              companyName: "Old queue company",
              returnYear: 2026,
              daysRemaining: 3,
              ownerName: "Staff",
              blocker: "Old blocker",
            },
          ]
        : [],
  }));
}

it("hides cached annual rows after denied refresh and deduplicates read-only retry", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.query.mockResolvedValue(annualRows());
  await mount(client);
  await screen.findByRole("link", { name: "開啟案件" });
  state.query.mockRejectedValue(new Error("private error"));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["annual-return", "work-views"] });
  });
  await screen.findByRole("button", { name: "重新載入" });
  expect(screen.queryByRole("link", { name: "開啟案件" })).toBeNull();
  expect(screen.queryByText("Old queue company")).toBeNull();
  expect(screen.queryByText("現時沒有這一類工作。")).toBeNull();
  let resolve!: (value: unknown) => void;
  state.query.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const retry = screen.getByRole("button", { name: "重新載入" });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(state.query).toHaveBeenCalledTimes(3));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  expect(screen.queryByRole("link", { name: "開啟案件" })).toBeNull();
  await act(async () => resolve(WORK_VIEWS.map((definition) => ({ definition, rows: [] }))));
  await screen.findByText("現時沒有這一類工作。");
  expect(state.metrics).toHaveBeenCalledTimes(1);
  expect(state.navigate).not.toHaveBeenCalled();
});

it("hides cached totals after denial and restores fresh totals with one pending retry", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.query.mockResolvedValue(annualRows());
  await mount(client);
  await screen.findByRole("button", { name: "今日要追 (10000)" });
  state.metrics.mockRejectedValue(new Error("denied"));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["annual-return", "work-metrics"] });
  });
  await screen.findByRole("button", { name: "重試總數" });
  expect(screen.queryByRole("button", { name: "今日要追 (10000)" })).toBeNull();
  let resolve!: (value: unknown) => void;
  state.metrics.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const retry = screen.getByRole("button", { name: "重試總數" });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(state.metrics).toHaveBeenCalledTimes(3));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  await act(async () => resolve({ chaseToday: 7 }));
  await screen.findByRole("button", { name: "今日要追 (7)" });
  expect(state.query).toHaveBeenCalledTimes(1);
});

it("hides other-business links after denial and restores only fresh readback without navigation", async () => {
  state.actor = { active: true, authUserId: "staff" };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  state.query.mockResolvedValue(annualRows());
  state.other.mockResolvedValue({
    rows: [
      {
        business: "incorporation",
        caseId: "other-case",
        companyName: "Old other company",
        target: "/incorporations/$id",
        status: "Pending",
        statusAt: null,
        daysRemaining: null,
        dueDate: null,
        blocker: "Old other blocker",
        nextStep: "Review",
      },
    ],
    nextCursor: null,
  });
  await mount(client);
  await screen.findByRole("link", { name: "開啟公司註冊" });
  state.other.mockRejectedValue(new Error("private error"));
  await act(async () => {
    await client.refetchQueries({ queryKey: ["today-other-business"] });
  });
  const retry = await screen.findByRole("button", { name: "重試其他業務" });
  expect(screen.queryByRole("link", { name: "開啟公司註冊" })).toBeNull();
  expect(screen.queryByText("Old other company")).toBeNull();
  let resolve!: (value: unknown) => void;
  state.other.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(state.other).toHaveBeenCalledTimes(3));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  await act(async () => resolve({ rows: [], nextCursor: null }));
  await screen.findByText("此分類沒有符合的公司註冊或公司變更工作。");
  expect(state.query).toHaveBeenCalledTimes(1);
  expect(state.metrics).toHaveBeenCalledTimes(1);
  expect(state.navigate).not.toHaveBeenCalled();
});
