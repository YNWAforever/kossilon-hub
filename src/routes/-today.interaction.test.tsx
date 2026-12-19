// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Suspense, type ReactNode } from "react";

const state = vi.hoisted(() => ({
  query: vi.fn(),
  decisions: vi.fn(),
  metrics: vi.fn(),
  other: vi.fn(),
  actor: undefined as undefined | { active: boolean; authUserId: string; teamId?: string },
  navigate: vi.fn(),
  search: {
    view: "awaitingMyReview" as
      | "chaseToday"
      | "newlyReceived"
      | "awaitingMyReview"
      | "readyToFile"
      | "returnsAndExceptions",
    q: "",
    sort: "deadline" as "deadline" | "company",
    cursor: undefined as string | undefined,
    receivedCursor: undefined as string | undefined,
    otherCursor: undefined as string | undefined,
  },
}));

vi.mock("@/features/operations/today-reminders-server", () => ({
  getTodayReminderDecisions: state.decisions,
}));
vi.mock("@/features/annual-return/server-fns", () => ({
  getAnnualReturnWorkViews: vi.fn(),
  getAnnualReturnWorkPage: async ({ data }: { data: { view: string } }) => {
    const results = await state.query(data);
    const page = results.find(
      (candidate: { definition: { key: string } }) => candidate.definition.key === data.view,
    );
    return {
      rows: page?.rows ?? [],
      nextCursor: page?.nextCursor ?? null,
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
    children: ReactNode;
    search?: Record<string, string>;
    params?: unknown;
  }) => (
    <a
      href="#controlled-local"
      {...props}
      data-search={JSON.stringify(search ?? {})}
      data-params={JSON.stringify(params ?? {})}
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
  state.search = {
    view: "awaitingMyReview",
    q: "",
    sort: "deadline",
    cursor: undefined,
    receivedCursor: undefined,
    otherCursor: undefined,
  };
  state.decisions.mockReset().mockResolvedValue([]);
  state.metrics.mockReset().mockResolvedValue({
    chaseToday: 0,
    newlyReceived: 0,
    awaitingMyReview: 0,
    readyToFile: 0,
    returnsAndExceptions: 0,
  });
  state.actor = undefined;
  state.other.mockReset().mockResolvedValue({ rows: [], nextCursor: null });
});

function rowsByView(
  rows: Partial<Record<(typeof WORK_VIEWS)[number]["key"], unknown[]>> = {},
  nextCursors: Partial<Record<(typeof WORK_VIEWS)[number]["key"], string>> = {},
) {
  return WORK_VIEWS.map((definition) => ({
    definition,
    rows: rows[definition.key] ?? [],
    nextCursor: nextCursors[definition.key] ?? null,
  }));
}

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

describe("simplified action home", () => {
  it("shows four groups, deduplicates needs-you work and gives each card one primary action", async () => {
    state.query.mockResolvedValue(
      rowsByView({
        awaitingMyReview: [
          {
            caseId: "case-awaiting",
            companyId: "company-awaiting",
            companyName: "Harbour Review Limited",
            returnYear: 2026,
            filingDueDate: "2026-10-10",
            daysRemaining: 4,
            ownerName: "Mei Lam",
            blocker: "2 份文件待覆核",
          },
        ],
        newlyReceived: [
          {
            caseId: "case-awaiting",
            companyId: "company-awaiting",
            companyName: "Harbour Review Limited",
            returnYear: 2026,
            filingDueDate: "2026-10-10",
            daysRemaining: 4,
            ownerName: "Mei Lam",
            blocker: "2 份文件待覆核",
          },
          {
            caseId: "case-new",
            companyId: "company-new",
            companyName: "New Documents Limited",
            returnYear: 2026,
            filingDueDate: "2026-10-12",
            daysRemaining: 6,
            ownerName: "Amy Chan",
            blocker: "1 份文件待覆核",
          },
        ],
      }),
    );
    await mount();

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "今天需要你",
      "等待客戶",
      "可準備交件",
      "需要管理層",
    ]);
    expect(screen.getByRole("tab", { name: "今天需要你" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(await screen.findByText("Harbour Review Limited")).toBeTruthy();
    expect(screen.getByText("New Documents Limited")).toBeTruthy();
    expect(screen.getAllByText("Harbour Review Limited")).toHaveLength(1);

    const cards = screen.getAllByRole("article");
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(within(card).getAllByText(/待覆核/).length).toBeGreaterThan(0);
      expect(
        [...card.querySelectorAll("a")].filter((link) => link.className.includes("bg-primary")),
      ).toHaveLength(1);
      expect(within(card).getByRole("link", { name: "公司檔案" })).toBeTruthy();
    }
  });

  it("changes group with click and arrow keys while keeping search advanced and collapsed", async () => {
    state.query.mockResolvedValue(rowsByView());
    const view = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Suspense>
          <Page />
        </Suspense>
      </QueryClientProvider>,
    );
    await screen.findByRole("tab", { name: "今天需要你" });
    const advanced = view.container.querySelector("details");
    expect(advanced?.open).toBe(false);
    fireEvent.click(screen.getByText("搜尋及更多選項"));
    expect(advanced?.open).toBe(true);

    const needsTab = screen.getByRole("tab", { name: "今天需要你" });
    needsTab.focus();
    fireEvent.keyDown(needsTab, { key: "ArrowRight" });
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ view: "chaseToday" }),
      }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "可準備交件" }));
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({ view: "readyToFile" }),
      }),
    );
  });

  it("shows loading before data exists and a live retryable error without fake empty work", async () => {
    state.search.view = "readyToFile";
    state.query.mockImplementationOnce(() => new Promise(() => {}));
    await mount();
    expect((await screen.findByRole("status")).textContent).toContain("正在整理下一步工作");

    cleanup();
    state.query.mockReset().mockRejectedValue(new Error("Controlled unavailable"));
    await mount();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("暫時未能載入");
    expect(screen.queryByText("目前沒有可準備交件的案件。")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
    await waitFor(() => expect(state.query).toHaveBeenCalledTimes(2));
  });

  it("keeps advanced search and sort behind disclosure and preserves case return context", async () => {
    state.search = { ...state.search, q: "Harbour" };
    state.query.mockResolvedValue(
      rowsByView({
        awaitingMyReview: [
          {
            caseId: "11111111-1111-4111-8111-111111111111",
            companyId: "22222222-2222-4222-8222-222222222222",
            companyName: "Harbour local",
            returnYear: 2026,
            filingDueDate: "2026-10-10",
            daysRemaining: 8,
            ownerName: "Controlled owner",
            blocker: "A long reason that remains available without a clipped line",
          },
        ],
      }),
    );
    const view = render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Suspense>
          <Page />
        </Suspense>
      </QueryClientProvider>,
    );
    await screen.findByText("Harbour local");
    const link = screen.getByRole("link", { name: /開始覆核/ });
    expect(link.getAttribute("data-search")).toContain("q=Harbour");
    expect(link.getAttribute("data-params")).toContain("11111111-1111-4111-8111-111111111111");
    expect(screen.getByText(/long reason/)).toBeTruthy();

    const advanced = view.container.querySelector("details")!;
    expect(advanced.open).toBe(false);
    fireEvent.click(screen.getByText("搜尋及更多選項"));
    expect(advanced.open).toBe(true);
    fireEvent.change(screen.getByLabelText("搜尋今日工作"), { target: { value: "New search" } });
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ q: "New search" }) }),
    );
    fireEvent.change(screen.getByLabelText("排列"), { target: { value: "company" } });
    expect(state.navigate).toHaveBeenCalledWith(
      expect.objectContaining({ search: expect.objectContaining({ sort: "company" }) }),
    );
  });

  it("hides cached cards after denied refresh and restores only fresh readback on retry", async () => {
    state.search.view = "readyToFile";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    state.query.mockResolvedValue(
      rowsByView({
        readyToFile: [
          {
            caseId: "11111111-1111-4111-8111-111111111111",
            companyName: "Old ready company",
            returnYear: 2026,
            filingDueDate: "2026-10-10",
            daysRemaining: 2,
            ownerName: "Staff",
            blocker: "文件及付款已核對",
          },
        ],
      }),
    );
    await mount(client);
    await screen.findByText("Old ready company");
    state.query.mockRejectedValue(new Error("private failure"));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["today-next-actions"] });
    });
    await screen.findByRole("button", { name: "重新載入" });
    expect(screen.queryByText("Old ready company")).toBeNull();
    expect(screen.queryByText("目前沒有可準備交件的案件。")).toBeNull();
  });

  it("hides other-business work when its read fails and restores it only after a fresh retry", async () => {
    state.actor = { active: true, authUserId: "staff" };
    state.search.view = "chaseToday";
    state.query.mockResolvedValue(rowsByView({ chaseToday: [] }));
    state.other.mockRejectedValueOnce(new Error("private failure")).mockResolvedValue({
      rows: [
        {
          business: "incorporation",
          caseId: "inc-case",
          companyId: "company-case",
          companyName: "Pending incorporation",
          ownerName: "Staff",
          reviewerName: null,
          status: "Ready to file",
          statusAt: null,
          daysRemaining: 3,
          dueDate: "2026-10-10",
          blocker: "文件清單已核對",
          nextStep: "核對公司註冊交件資料",
          target: "/incorporation/$id",
          readyForApproval: false,
        },
      ],
      nextCursor: null,
    });
    await mount();
    await screen.findByRole("alert");
    expect(screen.queryByText("Pending incorporation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重新載入" }));
    expect(await screen.findByText("Pending incorporation")).toBeTruthy();
  });

  it("uses server totals and exposes independent bounded continuation for every source", async () => {
    state.actor = { active: true, authUserId: "staff" };
    state.search = {
      view: "awaitingMyReview",
      q: "",
      sort: "deadline",
      cursor: "review-page-2",
      receivedCursor: "new-page-2",
      otherCursor: "other-page-2",
    };
    state.query.mockResolvedValue(
      rowsByView(
        {
          awaitingMyReview: [
            {
              caseId: "case-review",
              companyId: "company-review",
              companyName: "Review Company Limited",
              returnYear: 2026,
              filingDueDate: "2026-10-10",
              daysRemaining: 4,
              ownerName: "Mei Lam",
              blocker: "待覆核文件",
            },
          ],
          newlyReceived: [
            {
              caseId: "case-new",
              companyId: "company-new",
              companyName: "Newly Received Limited",
              returnYear: 2026,
              filingDueDate: "2026-10-12",
              daysRemaining: 6,
              ownerName: "Amy Chan",
              blocker: "新收到文件待覆核",
            },
          ],
        },
        {
          awaitingMyReview: "review-page-3",
          newlyReceived: "new-page-3",
        },
      ),
    );
    state.other.mockResolvedValue({
      rows: [
        {
          business: "corporate_change",
          caseId: "change-case",
          companyId: "company-change",
          companyName: "Change Company Limited",
          ownerName: "Iris Wong",
          reviewerName: null,
          status: "Ready to file",
          statusAt: "2026-10-10T02:00:00.000Z",
          dueDate: "2026-10-20",
          daysRemaining: 2,
          blocker: "仍需人手核對",
          nextStep: "覆核交件資格",
          target: "/corporate-changes/$id",
          readyForApproval: false,
        },
      ],
      nextCursor: "other-page-3",
    });
    state.metrics.mockResolvedValue({
      chaseToday: 0,
      newlyReceived: 4,
      awaitingMyReview: 3,
      readyToFile: 0,
      returnsAndExceptions: 0,
    });
    await mount();

    expect(await screen.findByText(/等我覆核 3；新收到文件 4/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下一頁工作" }));
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({
          cursor: "review-page-3",
          receivedCursor: "new-page-2",
          otherCursor: "other-page-2",
        }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "下一頁新收到文件" }));
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({
          cursor: "review-page-2",
          receivedCursor: "new-page-3",
          otherCursor: "other-page-2",
        }),
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "下一頁其他業務" }));
    expect(state.navigate).toHaveBeenLastCalledWith(
      expect.objectContaining({
        search: expect.objectContaining({
          cursor: "review-page-2",
          receivedCursor: "new-page-2",
          otherCursor: "other-page-3",
        }),
      }),
    );
  });

  it("keeps cards visible when totals fail and restores a fresh total on retry", async () => {
    state.search.view = "chaseToday";
    state.query.mockResolvedValue(
      rowsByView({
        chaseToday: [
          {
            caseId: "case-total",
            companyName: "Total Retry Limited",
            returnYear: 2026,
            filingDueDate: "2026-10-20",
            daysRemaining: 5,
            ownerName: "Mei Lam",
            blocker: "欠缺文件",
          },
        ],
      }),
    );
    state.metrics.mockRejectedValueOnce(new Error("private metrics error")).mockResolvedValue({
      chaseToday: 7,
      newlyReceived: 0,
      awaitingMyReview: 0,
      readyToFile: 0,
      returnsAndExceptions: 0,
    });
    await mount();

    expect(await screen.findByText("Total Retry Limited")).toBeTruthy();
    expect(await screen.findByText(/工作總數未能載入/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重試總數" }));
    await waitFor(() => expect(state.metrics).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/今日要追 7/)).toBeTruthy();
  });

  it("refreshes the open action home, totals and reminder preview at Hong Kong midnight", async () => {
    state.actor = { active: true, authUserId: "staff" };
    state.search.view = "chaseToday";
    const id = "11111111-1111-4111-8111-111111111111";
    state.query.mockResolvedValue(
      rowsByView({
        chaseToday: [
          {
            caseId: id,
            companyName: "Midnight Company Limited",
            returnYear: 2026,
            filingDueDate: "2026-12-20",
            daysRemaining: 5,
            ownerName: "Staff",
            blocker: "欠缺文件",
          },
        ],
      }),
    );
    state.decisions
      .mockResolvedValueOnce([{ caseId: id, status: "none" }])
      .mockResolvedValueOnce([{ caseId: id, status: "eligible", channel: "email" }]);

    let midnightRefresh: (() => void) | undefined;
    const realSetTimeout = window.setTimeout.bind(window);
    const timeoutSpy = vi.spyOn(window, "setTimeout").mockImplementation(((
      handler: TimerHandler,
      timeout?: number,
      ...args: unknown[]
    ) => {
      if (timeout === 2000 && typeof handler === "function") {
        midnightRefresh = () => handler(...args);
        return 1;
      }
      return realSetTimeout(handler, timeout, ...args);
    }) as typeof window.setTimeout);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-12T15:59:58.000Z"));
    try {
      await mount();
      expect(await screen.findByText("本次沒有自動提醒")).toBeTruthy();
      expect(state.query).toHaveBeenCalledTimes(1);
      expect(state.metrics).toHaveBeenCalledTimes(1);
      expect(state.decisions).toHaveBeenCalledTimes(1);
      expect(midnightRefresh).toBeTypeOf("function");

      vi.setSystemTime(new Date("2026-12-12T16:00:01.000Z"));
      await act(async () => {
        midnightRefresh?.();
      });
      expect(await screen.findByText("符合電郵提醒條件")).toBeTruthy();
      expect(state.query).toHaveBeenCalledTimes(2);
      expect(state.metrics).toHaveBeenCalledTimes(2);
      expect(state.decisions).toHaveBeenCalledTimes(2);
    } finally {
      cleanup();
      timeoutSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("waiting on client reminder previews", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const eligible = { caseId: id, status: "eligible", channel: "email" };

  beforeEach(() => {
    state.actor = { authUserId: "staff-a", active: true, teamId: "east" };
    state.search = {
      view: "chaseToday",
      q: "Harbour",
      sort: "deadline",
      cursor: undefined,
      receivedCursor: undefined,
      otherCursor: undefined,
    };
    state.query.mockResolvedValue(
      rowsByView({
        chaseToday: [
          {
            caseId: id,
            companyId: "company-harbour",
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
      }),
    );
    state.decisions.mockResolvedValue([eligible]);
  });

  it("shows one intact document, the decision and a primary follow-up action without send controls", async () => {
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
      expect.objectContaining({ data: { caseIds: [id], q: "Harbour" } }),
    );
    const card = screen.getByRole("article", { name: /Harbour Ltd/ });
    expect(
      [...card.querySelectorAll("a")].filter((link) => link.className.includes("bg-primary")),
    ).toHaveLength(1);
    expect(within(card).getByRole("link", { name: /跟進文件/ })).toBeTruthy();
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
    expect(screen.getByRole("link", { name: /跟進文件/ })).toBeTruthy();
    const retry = screen.getByRole("button", { name: "重試提醒預覽" });
    act(() => {
      retry.click();
      retry.click();
    });
    await screen.findByText("符合電郵提醒條件");
  });

  it.each(["refresh", "return"] as const)(
    "discards an older preview for unchanged IDs after %s",
    async (mode) => {
      let finish!: (rows: unknown[]) => void;
      let firstSignal: AbortSignal | undefined;
      state.decisions
        .mockImplementationOnce(({ signal }: { signal?: AbortSignal }) => {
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
        const refresh = client.refetchQueries({ queryKey: ["today-next-actions"] });
        await screen.findByText("正在整理下一步工作…");
        await act(async () => {
          release(
            rowsByView({
              chaseToday: [
                {
                  caseId: id,
                  companyName: "Harbour Ltd",
                  returnYear: 2026,
                  ownerName: "陳小姐",
                  filingDueDate: "2026-12-20",
                  daysRemaining: 5,
                  blocker: "prior summary",
                },
              ],
            }),
          );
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

  it("does not load reminder decisions for other action groups", async () => {
    state.search.view = "readyToFile";
    state.query.mockResolvedValue(
      rowsByView({
        readyToFile: [
          {
            caseId: id,
            companyName: "Review A",
            returnYear: 2026,
            blocker: "等待批准",
            daysRemaining: 3,
            ownerName: "Staff",
            filingDueDate: "2026-12-20",
          },
        ],
      }),
    );
    await mount();
    await screen.findByText("Review A");
    expect(state.decisions).not.toHaveBeenCalled();
  });
});
