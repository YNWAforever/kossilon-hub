// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { filters, type PortfolioPage, type PortfolioQuery, portfolioReturnPath } from "./portfolio";
import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { clientDetailSearch } from "@/features/clients/register-view-state";
import { makeReport, PREVIEW_SIZE } from "./reports/report";

const read = vi.hoisted(() => vi.fn());
const reportRead = vi.hoisted(() => vi.fn());
const confirmRead = vi.hoisted(() => vi.fn());
const getDetail = vi.hoisted(() => vi.fn());
const write = vi.hoisted(() => vi.fn());
vi.mock("./portfolio-server", () => ({
  getPortfolioPage: read,
  getManagementReport: reportRead,
  confirmReportAccess: confirmRead,
  getFollowUp: getDetail,
  saveFollowUp: write,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    to,
    params,
    search,
    hash,
    ...props
  }: {
    children: ReactNode;
    to: string;
    params?: { id: string };
    search?: { returnTo: string };
    hash?: string;
  }) => (
    <a
      {...props}
      href={to.replace("$id", params?.id ?? "") + (hash ? "#" + hash : "")}
      data-return={search?.returnTo}
    >
      {children}
    </a>
  ),
}));
import { PortfolioPanel } from "./portfolio-panel";

const actor = {
  active: true,
  userId: "staff",
  teamId: "alpha",
  role: "Staff" as const,
  authUserId: "user",
};
const query: PortfolioQuery = { filter: "overview", page: 1, q: "" };
const page: PortfolioPage = {
  businessDate: "2026-12-13",
  total: 51,
  counts: Object.fromEntries(
    filters.map((key) => [key, key === "overview" ? 51 : 2]),
  ) as PortfolioPage["counts"],
  rows: [
    {
      id: "case-id",
      companyId: "10000000-0000-0000-0000-000000000001",
      kind: "filing",
      companyName: "青灣試用有限公司",
      year: 2026,
      serviceType: null,
      ownerName: "黃小姐",
      dueDate: "2026-12-11",
      daysRemaining: -2,
      firstDocument: "NAR1",
      documentCount: 2,
      reviewCount: 1,
      quarantined: 1,
      issues: ["overdue", "stalled", "missing", "quarantine", "cancelled", "review"],
      paused: true,
      ready: false,
      lastActivity: "2026-12-03",
      companyItems: 2,
      companyExceptions: 2,
    },
  ],
};
const exampleTeam = crypto.randomUUID();
const change = vi.fn();
function mount(input = query) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = (
    request: PortfolioQuery,
    identity: import("@/features/auth/types").AuthenticatedActor = actor,
  ) => (
    <QueryClientProvider client={client}>
      <PortfolioPanel actor={identity} query={request} onChange={change} />
    </QueryClientProvider>
  );
  const mounted = render(view(input));
  return {
    update: (
      request: PortfolioQuery,
      identity: import("@/features/auth/types").AuthenticatedActor = actor,
    ) => mounted.rerender(view(request, identity)),
    client,
  };
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.useRealTimers();
});
describe("Operations portfolio", () => {
  function weeklySnapshot(count: number, prefix: string) {
    const report = makeReport(
      { kind: "weekly", q: "" },
      new Date("2026-12-13T01:30:00Z"),
      "我的團隊",
      Array.from({ length: count }, (_, i) => [
        prefix + i,
        "2026",
        "2026-12-11",
        "王先生",
        "—",
        "—",
      ]),
    );
    return { ok: true, report, access: "7".repeat(64) };
  }
  async function openWeekly() {
    read.mockResolvedValue(page);
    const { update, client } = mount();
    update(query, { ...actor, role: "Manager" });
    fireEvent.click(await screen.findByRole("button", { name: "管理報表" }));
    await screen.findByText("初始公司0");
    return client;
  }
  it("shows the authorised export totals and keeps only the preview rows in the cache", async () => {
    const fresh = weeklySnapshot(PREVIEW_SIZE + 1, "最新公司");
    reportRead.mockResolvedValueOnce(weeklySnapshot(1, "初始公司")).mockResolvedValueOnce(fresh);
    confirmRead.mockResolvedValue(true);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL() {
          return "blob:fictional";
        }
        static revokeObjectURL() {}
      },
    );
    try {
      const client = await openWeekly();
      fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
      await screen.findByText(/已產生 9 筆資料/);
      expect(click).toHaveBeenCalledTimes(1);
      await screen.findByText("最新公司7");
      expect(screen.queryByText("初始公司0")).toBeNull();
      expect(screen.queryByText("最新公司8")).toBeNull();
      expect(client.getQueriesData({ queryKey: ["manager-report"] })[0][1]).toEqual({
        ...fresh,
        report: { ...fresh.report, rows: fresh.report.rows.slice(0, PREVIEW_SIZE) },
      });
      expect(reportRead).toHaveBeenCalledTimes(2);
    } finally {
      click.mockRestore();
      vi.unstubAllGlobals();
    }
  });
  it("shows a cleared queue without a download and lets the manager refresh it", async () => {
    reportRead
      .mockResolvedValueOnce(weeklySnapshot(1, "初始公司"))
      .mockResolvedValueOnce(weeklySnapshot(0, "空白"))
      .mockResolvedValueOnce(weeklySnapshot(1, "新增公司"));
    await openWeekly();
    fireEvent.click(screen.getByRole("button", { name: "下載 PDF" }));
    await screen.findByText("沒有符合條件的資料。");
    expect(screen.queryByText("初始公司0")).toBeNull();
    expect(screen.getByRole("button", { name: "下載 Excel" }).hasAttribute("disabled")).toBe(true);
    expect(confirmRead).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "更新報表" }));
    await screen.findByText("新增公司0");
    expect(reportRead.mock.calls[2][0].data.intent).toBe("preview");
    expect(write).not.toHaveBeenCalled();
  });
  it("does not overwrite a newer preview while the final authorisation is pending", async () => {
    reportRead
      .mockResolvedValueOnce(weeklySnapshot(1, "初始公司"))
      .mockResolvedValueOnce(weeklySnapshot(2, "過時公司"));
    let approve!: () => void;
    confirmRead.mockReturnValue(
      new Promise<boolean>((resolve) => {
        approve = () => resolve(true);
      }),
    );
    const client = await openWeekly();
    fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
    await waitFor(() => expect(confirmRead).toHaveBeenCalledOnce());
    await act(async () => {
      client.setQueriesData({ queryKey: ["manager-report"] }, weeklySnapshot(1, "新快照公司"));
      approve();
    });
    await screen.findByText("新快照公司0");
    expect(screen.queryByText("過時公司0")).toBeNull();
    expect(screen.queryByText(/已產生|未能產生報表/)).toBeNull();
  });
  it("checks the current membership again before releasing the finished file", async () => {
    const report = {
      scope: "我的團隊",
      period: "本週",
      businessDate: "2026-12-13",
      generated: "2026-12-13 09:30",
      kind: "weekly",
      rows: [["最終授權", "2026", "2026-12-17", "王先生", "—", "—"]],
      total: 1,
      metrics: [],
    };
    const access = "7".repeat(64);
    reportRead.mockResolvedValue({ ok: true, report, access });
    confirmRead.mockResolvedValue(false);
    read.mockResolvedValue(page);
    const { update } = mount();
    update(query, { ...actor, role: "Manager" });
    fireEvent.click(await screen.findByRole("button", { name: "管理報表" }));
    await screen.findByText("最終授權");
    fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
    await screen.findByText(/未能產生報表/);
    expect(reportRead.mock.calls[1][0].data.access).toBe(access);
    expect(confirmRead.mock.calls[0][0].data).toBe(access);
    expect(screen.queryByText("最終授權")).toBeNull();
  });
  it("cancels a download if revalidation denies manager access without a route change", async () => {
    const report = {
      scope: "我的團隊",
      period: "本週",
      generated: "2026-12-13 09:30",
      kind: "weekly",
      rows: [["撤銷測試", "2026", "2026-12-17", "王先生", "—", "—"]],
      total: 1,
      metrics: [],
      businessDate: "2026-12-13",
    };
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    reportRead
      .mockResolvedValueOnce({ ok: true, report, access: "1".repeat(64) })
      .mockImplementationOnce(({ signal: requestSignal }) => {
        signal = requestSignal;
        return new Promise((resolve) => {
          finish = () => resolve({ ok: true, report, access: "1".repeat(64) });
        });
      })
      .mockResolvedValueOnce({ ok: false, reason: "unavailable" });
    read.mockResolvedValue(page);
    const { update, client } = mount();
    update(query, { ...actor, role: "Manager" });
    fireEvent.click(await screen.findByRole("button", { name: "管理報表" }));
    await screen.findByText("撤銷測試");
    fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
    await act(async () => {
      await client.refetchQueries({ queryKey: ["manager-report"] });
    });
    await screen.findByText(/未能產生報表/);
    expect(signal?.aborted).toBe(true);
    await act(async () => finish());
    expect(confirmRead).not.toHaveBeenCalled();
  });
  it("cancels a pending report download if the manager loses access", async () => {
    const report = {
      scope: "我的團隊",
      period: "本週",
      generated: "2026-12-13 09:30",
      kind: "weekly",
      rows: [["待下載公司", "2026", "2026-12-17", "王先生", "—", "—"]],
      total: 1,
      metrics: [],
    };
    let signal: AbortSignal | undefined;
    let finish!: () => void;
    reportRead
      .mockResolvedValueOnce({ ok: true, report, access: "1".repeat(64) })
      .mockImplementationOnce(({ signal: requestSignal }) => {
        signal = requestSignal;
        return new Promise((resolve) => {
          finish = () => resolve({ ok: true, report, access: "1".repeat(64) });
        });
      });
    read.mockResolvedValue(page);
    const { update } = mount();
    update(query, { ...actor, role: "Manager" });
    fireEvent.click(await screen.findByRole("button", { name: "管理報表" }));
    await screen.findByText("待下載公司");
    fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
    expect(signal?.aborted).toBe(false);
    update(query, { ...actor, active: false });
    expect(signal?.aborted).toBe(true);
    await act(async () => finish());
    expect(screen.queryByText("待下載公司")).toBeNull();
  });
  it("only lets an authorised manager preview and request a fresh export, and removes stale data on failure", async () => {
    const report = {
      scope: "我的團隊",
      period: "測試期間",
      generated: "2026-12-13 09:30",
      kind: "weekly",
      rows: [["內部報告公司", "2026", "2026-12-14", "林先生", "—", "—"]],
      total: 1,
      metrics: [],
    };
    reportRead
      .mockResolvedValueOnce({ ok: true, report, access: "1".repeat(64) })
      .mockRejectedValueOnce(new Error("private database detail"));
    read.mockResolvedValue(page);
    const { update } = mount();
    await screen.findByText("青灣試用有限公司");
    expect(screen.queryByRole("button", { name: "管理報表" })).toBeNull();
    update(query, { ...actor, role: "Manager" });
    fireEvent.click(await screen.findByRole("button", { name: "管理報表" }));
    await screen.findByText("內部報告公司");
    expect(reportRead.mock.calls[0][0].data).toEqual({
      input: { kind: "weekly", q: "" },
      intent: "preview",
    });
    fireEvent.click(screen.getByRole("button", { name: "下載 Excel" }));
    await screen.findByText(/未能產生報表/);
    expect(reportRead.mock.calls[1][0].data.intent).toBe("excel");
    expect(screen.queryByText("內部報告公司")).toBeNull();
    expect(screen.queryByText(/private database/)).toBeNull();
    update(query);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("preserves the draft during refresh and refuses to post it against a newer revision", async () => {
    const userId = crypto.randomUUID(),
      id = crypto.randomUUID(),
      teamId = crypto.randomUUID();
    read.mockResolvedValue({ ...page, followUpsEnabled: true, rows: [{ ...page.rows[0], id }] });
    const detail = {
      teamId,
      current: null,
      actions: ["start"],
      history: [],
      people: [{ id: userId, name: "黃小姐" }],
    };
    getDetail.mockResolvedValue(detail);
    const { update, client } = mount();
    update(query, { ...actor, userId });
    fireEvent.click(await screen.findByRole("button", { name: /內部跟進 青灣/ }));
    const box = await screen.findByLabelText("內部備註");
    fireEvent.change(box, { target: { value: "保存草稿" } });
    let release!: (value: typeof detail) => void;
    getDetail.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const refetch = () => client.refetchQueries({ queryKey: ["internal-follow-up"] });
    const pending = refetch();
    await waitFor(() => expect(getDetail).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(screen.getByLabelText("內部備註").closest("fieldset")?.disabled).toBe(true),
    );
    await act(async () => {
      release(detail);
      await pending;
    });
    expect(await screen.findByDisplayValue("保存草稿")).toBeTruthy();
    getDetail.mockResolvedValue({
      ...detail,
      current: { assigneeId: userId, revision: 1, status: "open", due: "2027-01-01" },
      actions: ["note"],
    });
    await act(async () => {
      await refetch();
    });
    await screen.findByText(/紀錄已有更新/);
    expect(screen.queryByRole("button", { name: "建立跟進" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });
  it("keeps note text out of URLs and requires a deliberate submit with the observed revision", async () => {
    const userId = "20000000-0000-0000-0000-000000000001";
    const id = crypto.randomUUID();
    read.mockResolvedValue({ ...page, followUpsEnabled: true, rows: [{ ...page.rows[0], id }] });
    getDetail.mockResolvedValue({
      teamId: exampleTeam,
      current: null,
      actions: ["start"],
      history: [],
      people: [{ id: userId, name: "黃小姐" }],
    });
    write.mockRejectedValueOnce(new Error("private database failure"));
    const { update } = mount();
    update(query, { ...actor, userId });
    fireEvent.click(await screen.findByRole("button", { name: /內部跟進 青灣/ }));
    const box = await screen.findByLabelText("內部備註");
    fireEvent.change(box, { target: { value: "  查閱紀錄  " } });
    fireEvent.change(screen.getByLabelText("跟進日期"), { target: { value: "2027-01-03" } });
    expect(write).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "建立跟進" }));
    await screen.findByText(/無法確認儲存結果/);
    expect(screen.queryByText(/private database/)).toBeNull();
    expect(write.mock.calls[0][0].data).toEqual({
      expectedTeamId: exampleTeam,
      action: "start",
      revision: 0,
      note: "查閱紀錄",
      due: "2027-01-03",
      assigneeId: userId,
      source: { id, kind: "filing", companyId: page.rows[0].companyId },
    });
    expect(getDetail.mock.calls[0][0].data).toEqual({
      id,
      kind: "filing",
      companyId: page.rows[0].companyId,
    });
    expect(change).not.toHaveBeenCalled();
    update(query, { ...actor, userId, active: false });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("lets the recipient acknowledge a renewal for only the displayed period", async () => {
    const id = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const current = {
      revision: 3,
      assigneeId: userId,
      pending: true,
      status: "open",
      due: "2026-12-11",
      requestedBy: null,
    };
    read.mockResolvedValue({
      ...page,
      followUpsEnabled: true,
      rows: [
        {
          ...page.rows[0],
          id,
          kind: "renewal",
          serviceType: "secretary",
          followUp: { ...current, assignee: "黃小姐", mine: true },
        },
      ],
    });
    getDetail.mockResolvedValue({
      teamId: exampleTeam,
      current,
      actions: ["acknowledge", "note"],
      history: [],
      people: [{ id: userId, name: "黃小姐" }],
    });
    write.mockResolvedValue({ revision: 4 });
    const { update } = mount();
    update(query, { ...actor, userId });
    fireEvent.click(await screen.findByRole("button", { name: /內部跟進 青灣/ }));
    fireEvent.click(await screen.findByRole("button", { name: "確認接手" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0].data).toEqual({
      expectedTeamId: exampleTeam,
      action: "acknowledge",
      revision: 3,
      source: { id, kind: "renewal", period: "2026-12-11", companyId: page.rows[0].companyId },
    });
  });
  it("opens manager counts and workload on page one without exposing them to staff", async () => {
    const ownerId = "20000000-0000-0000-0000-000000000001";
    read.mockResolvedValue({
      ...page,
      workload: [{ ownerId, name: "林經理", total: 15, overdue: 2 }],
    });
    const request = { ...query, page: 2, q: "ABC" };
    const { update } = mount(request);
    await screen.findByText("青灣試用有限公司");
    expect(screen.queryByText("管理總覽")).toBeNull();
    update(request, { ...actor, role: "Manager" });
    await screen.findByText("管理總覽");
    fireEvent.click(await screen.findByRole("button", { name: /本月完成申報/ }));
    expect(change).toHaveBeenLastCalledWith({ ...request, page: 1, filter: "completed" });
    fireEvent.click(screen.getByRole("button", { name: /林經理.*15/ }));
    expect(change).toHaveBeenLastCalledWith({ ...request, page: 1, filter: "all", ownerId });
    fireEvent.click(screen.getByRole("button", { name: /林經理.*逾期 2/ }));
    expect(change).toHaveBeenLastCalledWith({ ...request, page: 1, filter: "overdue", ownerId });
  });
  it("shows actionable evidence and links back to the validated queue, with no mutation controls", async () => {
    read.mockResolvedValue(page);
    mount();
    await screen.findByText("青灣試用有限公司");
    expect(screen.getByText("黃小姐")).toBeTruthy();
    expect(screen.getByText(/逾期 2 日/)).toBeTruthy();
    expect(screen.getByText(/NAR1/)).toBeTruthy();
    expect(screen.getByText(/自動提醒已暫停/)).toBeTruthy();
    expect(screen.getByText(/等候掃描/)).toBeTruthy();
    expect(screen.getByText("已取消提醒", { selector: "li" })).toBeTruthy();
    expect(screen.getByText(/未能確認送達/)).toBeTruthy();
    expect(screen.getByText(/核對發送紀錄.*勿重發/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /查看全部 2 項.*另有 1 項需跟進/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /發送|啟用|新增|重發|批准|匯入|編輯/ })).toBeNull();
    const link = screen.getByRole("link", { name: /開啟案件/ });
    expect(link.getAttribute("href")).toBe("/annual-returns/case-id");
    expect(caseReturnPath(link.getAttribute("data-return"))).toBe(portfolioReturnPath(query));
    expect(clientDetailSearch({ returnTo: portfolioReturnPath(query) }).returnTo).toBe(
      portfolioReturnPath(query),
    );
    expect(caseReturnPath("/operations-evil?view=portfolio")).toBe("/annual-returns");
    expect(read.mock.calls[0][0].data).toEqual(query);
  });
  it("shows approval readiness independently of blocked scans and other follow-up", async () => {
    read.mockResolvedValueOnce({
      ...page,
      rows: [
        {
          ...page.rows[0],
          ready: true,
          quarantined: 0,
          issues: ["scanBlocked", "cancelled"],
          reviewCount: 0,
          documentCount: 0,
          firstDocument: null,
        },
      ],
    });
    mount();
    await screen.findByText("青灣試用有限公司");
    expect(screen.getByText("申報套件可送審")).toBeTruthy();
    expect(screen.getByText(/請勿開啟/)).toBeTruthy();
    expect(screen.getByText(/未能確認送達/)).toBeTruthy();
    expect(screen.queryByText(/覆核 \d+ 份已收文件/)).toBeNull();
  });
  it("shows cancellation guidance once and distinguishes the visible item from other exceptions", async () => {
    read.mockResolvedValue({
      ...page,
      rows: [
        {
          ...page.rows[0],
          companyExceptions: 1,
          issues: ["cancelled", "rejected"],
          firstDocument: "董事名冊",
          documentCount: 1,
          reviewCount: 0,
          quarantined: 0,
        },
      ],
    });
    mount();
    await screen.findByText("青灣試用有限公司");
    expect(screen.getAllByText(/核對發送紀錄/)).toHaveLength(1);
    expect(screen.getByText(/核對退回原因.*董事名冊/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "查看全部 2 項" })).toBeTruthy();
  });
  it("counts every other exception when the first item is clear and paused", async () => {
    read.mockResolvedValue({
      ...page,
      rows: [
        {
          ...page.rows[0],
          issues: [],
          daysRemaining: 4,
          companyExceptions: 1,
          firstDocument: null,
          documentCount: 0,
          reviewCount: 0,
          quarantined: 0,
        },
      ],
    });
    mount();
    await screen.findByText("青灣試用有限公司");
    expect(screen.getByRole("button", { name: /另有 1 項需跟進/ })).toBeTruthy();
    expect(screen.queryByText(/未能確認送達/)).toBeNull();
  });
  it("changes the read key at Hong Kong midnight and keeps a replacement actor out of the prior response", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-12T15:59:59Z"));
    read
      .mockResolvedValueOnce({ ...page, businessDate: "2026-12-12" })
      .mockResolvedValueOnce(page)
      .mockReturnValue(new Promise(() => {}));
    const { update } = mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(read).toHaveBeenCalledTimes(2);
    // The query starts after React commits the day change. Allow the query
    // observer's scheduled notification to commit the new snapshot.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5);
    });
    expect(screen.getByText(/香港工作日 2026-12-13/)).toBeTruthy();
    update(query, { ...actor, userId: "other", authUserId: "other" });
    expect(screen.queryByText("青灣試用有限公司")).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("resets paging for a filter, company and search and keeps the selected view on the next page", async () => {
    read.mockResolvedValue(page);
    mount();
    await screen.findByText("青灣試用有限公司");
    fireEvent.click(screen.getByRole("button", { name: "下一頁" }));
    expect(change).toHaveBeenLastCalledWith({ ...query, page: 2 });
    fireEvent.change(screen.getByRole("combobox", { name: "篩選工作" }), {
      target: { value: "stalled" },
    });
    expect(change).toHaveBeenLastCalledWith({ ...query, filter: "stalled" });
    fireEvent.click(screen.getByRole("button", { name: /查看全部 2 項/ }));
    expect(change).toHaveBeenLastCalledWith({
      ...query,
      filter: "all",
      companyId: page.rows[0].companyId,
    });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: " 0012345 " } });
    fireEvent.click(screen.getByRole("button", { name: "搜尋" }));
    expect(change).toHaveBeenLastCalledWith({ ...query, q: "0012345" });
  });
  it("removes stale rows on refresh failures, permits a read retry and hides results on role changes", async () => {
    read
      .mockResolvedValueOnce(page)
      .mockRejectedValueOnce(new Error("DB detail"))
      .mockResolvedValue(page);
    const { update } = mount();
    await screen.findByText("青灣試用有限公司");
    fireEvent.click(screen.getByRole("button", { name: "更新資料" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("青灣試用有限公司")).toBeNull();
    expect(screen.queryByText(/DB detail/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更新資料" }));
    await screen.findByText("青灣試用有限公司");
    update(query, { ...actor, active: false });
    expect(screen.queryByText("青灣試用有限公司")).toBeNull();
    expect(read).toHaveBeenCalledTimes(3);
  });
  it("ignores responses for an earlier filter and offers recovery for an empty page", async () => {
    let complete!: (p: PortfolioPage) => void;
    read
      .mockImplementationOnce(
        () =>
          new Promise<PortfolioPage>((done) => {
            complete = done;
          }),
      )
      .mockResolvedValue({ ...page, total: 0, rows: [] });
    const { update } = mount();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    update({ ...query, filter: "cancelled" });
    await screen.findByText(/沒有符合/);
    await act(async () => complete(page));
    expect(screen.queryByText("青灣試用有限公司")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除篩選" }));
    expect(change).toHaveBeenLastCalledWith(query);
  });
});
