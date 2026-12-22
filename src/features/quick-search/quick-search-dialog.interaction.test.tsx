// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Profiler, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AnnualReturnCase } from "@/features/annual-return/types";
import type { ClientSummary } from "@/features/clients/types";
import type { IncorporationCaseSummary } from "@/features/incorporation/types";

const api = vi.hoisted(() => ({
  listClientPage: vi.fn(),
  listAnnualReturnCasePage: vi.fn(),
  listIncorporationCasePage: vi.fn(),
  listCorporateChangeRequestPage: vi.fn(),
  listDocumentPage: vi.fn(),
  getClient: vi.fn(),
  getAnnualReturnCase: vi.fn(),
  getIncorporationCase: vi.fn(),
  getCorporateChangeRequest: vi.fn(),
  navigate: vi.fn(),
}));
const routeState = vi.hoisted(() => ({ pathname: "/today", searchStr: "" }));
const authState = vi.hoisted(() => ({
  session: { id: "u-amy", role: "Admin" } as {
    id: string;
    role: "Admin" | "Manager" | "Staff" | "Client";
  } | null,
}));
const capsState = vi.hoisted(() => ({ configured: {} as Record<string, boolean> }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => api.navigate,
  useRouterState: ({ select }: { select: (state: unknown) => unknown }) =>
    select({ location: { pathname: routeState.pathname, searchStr: routeState.searchStr } }),
}));
vi.mock("@/features/auth/auth-context-neon", () => ({
  useAuth: () => ({ session: authState.session }),
}));
vi.mock("@/features/operations/use-runtime-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/operations/use-runtime-capabilities")>()),
  useRuntimeCapabilities: () => ({
    loaded: true,
    configured: capsState.configured,
    rows: [],
    security: null,
    operatingProfile: null,
    dataMode: "production" as const,
    refresh: vi.fn(),
  }),
}));
vi.mock("@/features/clients/server-fns", () => ({
  listClientPage: api.listClientPage,
  getClient: api.getClient,
}));
vi.mock("@/features/annual-return/server-fns", () => ({
  listAnnualReturnCasePage: api.listAnnualReturnCasePage,
  getAnnualReturnCase: api.getAnnualReturnCase,
}));
vi.mock("@/features/incorporation/server-fns", () => ({
  listIncorporationCasePage: api.listIncorporationCasePage,
  getIncorporationCase: api.getIncorporationCase,
}));
vi.mock("@/features/corporate-changes/server-fns", () => ({
  listCorporateChangeRequestPage: api.listCorporateChangeRequestPage,
  getCorporateChangeRequest: api.getCorporateChangeRequest,
}));
vi.mock("@/features/documents/server-fns", () => ({
  listDocumentPage: api.listDocumentPage,
}));

import {
  quickSearchRecentsKey,
  readQuickSearchRecents,
  rememberQuickSearchRecent,
} from "./recents";
import { QuickSearchDialog } from "./quick-search-dialog";

const clientSummary: ClientSummary = {
  id: "client-1",
  companyName: "Aurora Trading Limited",
  crNumber: "1234567",
  brNumber: "12345678",
  status: "active",
  ownerId: "owner-1",
  ownerName: "Iris Wong",
  ownerInitials: "IW",
  teamId: "team-1",
  teamName: "Team A",
  arDueDate: "2027-05-27",
  paymentStatus: "Payment pending",
  invoiceAmount: 1800,
};

const annualCase: AnnualReturnCase = {
  id: "case-1",
  companyId: "client-1",
  companyTeamId: "team-1",
  companyName: "Aurora Trading Limited",
  returnYear: 2026,
  madeUpDate: "2026-04-14",
  filingDueDate: "2027-05-27",
  currentStatus: "Documents pending",
  riskLevel: "yellow",
  ownerId: "owner-1",
  ownerName: "Iris Wong",
  reviewerId: null,
  reviewerName: null,
  remindersSent: 0,
  filingReference: null,
  confirmationDocumentId: null,
  lockedAt: null,
  completedAt: null,
  checklist: [
    {
      id: "checklist-1",
      caseId: "case-1",
      itemLabel: "Signed NAR1",
      required: true,
      status: "Received",
      dueDate: "2027-05-01",
      receivedAt: "2027-04-20T00:00:00.000Z",
      verifiedAt: null,
      documentId: "document-1",
    },
  ],
  payment: null,
  readiness: {
    sourceVersion: "a".repeat(32),
    readyToPrepare: false,
    readyForApproval: false,
    readyToTransmit: false,
    manifestPayload: null,
    blockers: [
      {
        code: "internal_review_pending",
        stage: "prepare",
        message: "Signed NAR1 已收，等內部覆核。",
        action: "/documents?caseId=case-1",
      },
    ],
  },
};

const incorporationSummary: IncorporationCaseSummary = {
  id: "inc-1",
  proposedCompanyNameEn: "Amber Field Studio Limited",
  proposedCompanyNameZh: "琥珀田設計有限公司",
  proposedRegisteredOffice: "1 Demo Road",
  proposedCompanySecretary: "Kossilon Secretaries",
  registeredCapital: 10000,
  businessNature: "Design",
  status: "Ready to file",
  ownerId: "owner-2",
  ownerName: "Calvin Ho",
  teamId: "team-1",
  teamName: "Team A",
  targetCompletionDate: "2027-01-10",
  companyId: null,
  completedAt: null,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const corporateChangeSummary = {
  id: "change-1",
  companyId: "client-1",
  changeType: "share_transfer",
  status: "Ready to file",
  ownerId: "owner-2",
  quotedFee: 4500,
  createdAt: "2026-10-01T00:00:00.000Z",
  companyName: "Aurora Trading Limited",
  ownerName: "Amy Chan",
  dueDate: "2027-02-01",
} as const;

const documentSummary = {
  id: "document-1",
  companyId: "client-1",
  caseId: "case-1",
  fileName: "fps-receipt.pdf",
  category: "payment",
  uploadSource: "client",
  reviewStatus: "pending",
  uploadStatus: "available",
  scanVerdictSource: "provider",
  availability: "available",
  uploadedAt: "2026-10-01T00:00:00.000Z",
} as const;

function renderDialog(
  options: {
    dataMode?: "demo" | "production";
    initialOpen?: boolean;
    onCommit?: () => void;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const dataMode = options.dataMode ?? "production";
  function Harness() {
    const [open, setOpen] = useState(options.initialOpen ?? true);
    return (
      <>
        <span data-testid="dialog-state">{open ? "open" : "closed"}</span>
        <QuickSearchDialog open={open} onOpenChange={setOpen} dataMode={dataMode} />
      </>
    );
  }
  render(
    <QueryClientProvider client={client}>
      <Profiler id="quick-search" onRender={() => options.onCommit?.()}>
        <Harness />
      </Profiler>
    </QueryClientProvider>,
  );
  return { client };
}

beforeEach(() => {
  vi.resetAllMocks();
  window.sessionStorage.clear();
  routeState.pathname = "/today";
  routeState.searchStr = "";
  authState.session = { id: "u-amy", role: "Admin" };
  capsState.configured = {};
  api.listClientPage.mockResolvedValue({
    clients: [clientSummary],
    total: 1,
    nextCursor: null,
  });
  api.listAnnualReturnCasePage.mockResolvedValue({ cases: [annualCase], nextCursor: null });
  api.listIncorporationCasePage.mockResolvedValue({
    items: [incorporationSummary],
    nextCursor: null,
  });
  api.listCorporateChangeRequestPage.mockResolvedValue({
    items: [corporateChangeSummary],
    nextCursor: null,
  });
  api.listDocumentPage.mockResolvedValue({ documents: [documentSummary], nextCursor: null });
  api.getClient.mockResolvedValue(null);
  api.getAnnualReturnCase.mockResolvedValue(null);
  api.getIncorporationCase.mockResolvedValue(null);
  api.getCorporateChangeRequest.mockResolvedValue(null);
});

afterEach(cleanup);

describe("QuickSearchDialog production search", () => {
  it("searches all authorized record endpoints, shows typed metadata and opens the active result with return context", async () => {
    renderDialog();
    const input = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    expect(screen.getByRole("dialog")).toBeTruthy();
    fireEvent.change(input, { target: { value: "Aurora" } });

    await waitFor(
      () => {
        expect(api.listClientPage).toHaveBeenCalledWith({
          data: { q: "Aurora", limit: 6 },
        });
      },
      { timeout: 2000 },
    );
    expect(api.listAnnualReturnCasePage).toHaveBeenCalledWith({
      data: { q: "Aurora", limit: 6 },
    });
    expect(api.listIncorporationCasePage).toHaveBeenCalledWith({
      data: { q: "Aurora", limit: 6, sort: "company" },
    });
    expect(api.listCorporateChangeRequestPage).toHaveBeenCalledWith({
      data: { q: "Aurora", limit: 6, sort: "company" },
    });
    expect(api.listDocumentPage).toHaveBeenCalledWith({
      data: { q: "Aurora", limit: 6 },
    });

    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThanOrEqual(5));
    const options = screen.getAllByRole("option");
    const companyOption = options.find((option) => option.getAttribute("data-kind") === "company")!;
    expect(companyOption.textContent).toContain("Aurora Trading Limited");
    expect(companyOption.textContent).toContain("有效");
    expect(companyOption.textContent).toContain("Iris Wong");
    expect(companyOption.textContent).toContain("2027年5月27日");
    expect(companyOption.textContent).toContain("付款待跟進：待付款");
    const annualOption = options.find(
      (option) => option.getAttribute("data-kind") === "annual-return",
    )!;
    expect(annualOption.textContent).toContain("2026 周年申報");
    expect(annualOption.textContent).toContain("待收文件");
    expect(annualOption.textContent).toContain("完成所需文件");
    const changeOption = options.find(
      (option) => option.getAttribute("data-kind") === "corporate-change",
    )!;
    expect(changeOption.textContent).toContain("股份轉讓");
    expect(changeOption.textContent).toContain("可遞交");
    expect(changeOption.textContent).toContain("Amy Chan");
    expect(changeOption.textContent).toContain("2027年2月1日");
    const documentOption = options.find(
      (option) => option.getAttribute("data-kind") === "document",
    )!;
    expect(documentOption.textContent).toContain("fps-receipt.pdf");
    expect(documentOption.textContent).toContain("待覆核");

    // The first result is highlighted by default, so Enter works without an arrow key.
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(companyOption.id));
    expect(companyOption.getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(annualOption.id));
    fireEvent.keyDown(input, { key: "ArrowUp" });
    await waitFor(() => expect(input.getAttribute("aria-activedescendant")).toBe(companyOption.id));
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(api.navigate).toHaveBeenCalledWith({
        href: "/clients/client-1?returnTo=%2Ftoday",
      }),
    );
    await waitFor(() => expect(screen.getByTestId("dialog-state").textContent).toBe("closed"));
    expect(readQuickSearchRecents("u-amy")).toEqual([{ kind: "company", id: "client-1" }]);
  });

  it("shows partial failures with safe group errors, keeps loaded results and supports retry", async () => {
    api.listClientPage.mockRejectedValueOnce(new Error("Forbidden: internal scope details"));
    api.listAnnualReturnCasePage.mockResolvedValue({ cases: [annualCase], nextCursor: null });
    api.listIncorporationCasePage.mockResolvedValue({ items: [], nextCursor: null });
    api.listCorporateChangeRequestPage.mockResolvedValue({ items: [], nextCursor: null });
    api.listDocumentPage.mockResolvedValue({ documents: [], nextCursor: null });
    renderDialog();
    const input = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    fireEvent.change(input, { target: { value: "Acme" } });

    expect(await screen.findByText("部分分類暫時未能搜尋；以下只顯示已載入的結果。")).toBeTruthy();
    expect(await screen.findByText("沒有權限搜尋此分類。")).toBeTruthy();
    expect(document.body.textContent).not.toContain("internal scope details");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    // Alerts and the retry button sit outside the listbox, which may only own options.
    const listbox = screen.getByRole("listbox", { name: "搜尋結果" });
    expect(listbox.querySelector('[role="alert"], [role="status"], button')).toBeNull();
    expect(listbox.contains(screen.getByRole("button", { name: "重試" }))).toBe(false);

    api.listClientPage.mockResolvedValue({
      clients: [clientSummary],
      total: 1,
      nextCursor: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(api.listClientPage).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const option = screen
        .getAllByRole("option")
        .find((candidate) => candidate.getAttribute("data-kind") === "company");
      expect(option?.textContent).toContain("有效");
    });
  });

  it("shows a loading state, then a clear empty state when nothing matches", async () => {
    api.listClientPage.mockReturnValue(new Promise(() => {}));
    api.listAnnualReturnCasePage.mockReturnValue(new Promise(() => {}));
    api.listIncorporationCasePage.mockReturnValue(new Promise(() => {}));
    api.listCorporateChangeRequestPage.mockReturnValue(new Promise(() => {}));
    api.listDocumentPage.mockReturnValue(new Promise(() => {}));
    renderDialog();
    const input = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    fireEvent.change(input, { target: { value: "pending" } });
    expect(await screen.findByText("正在搜尋…", undefined, { timeout: 2000 })).toBeTruthy();
    cleanup();

    api.listClientPage.mockResolvedValue({ clients: [], total: 0, nextCursor: null });
    api.listAnnualReturnCasePage.mockResolvedValue({ cases: [], nextCursor: null });
    api.listIncorporationCasePage.mockResolvedValue({ items: [], nextCursor: null });
    api.listCorporateChangeRequestPage.mockResolvedValue({ items: [], nextCursor: null });
    api.listDocumentPage.mockResolvedValue({ documents: [], nextCursor: null });
    renderDialog();
    const emptyInput = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    fireEvent.change(emptyInput, { target: { value: "no-match" } });
    expect(await screen.findByText("找不到符合的結果", undefined, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("resolves recent route identifiers without storing labels or names", async () => {
    rememberQuickSearchRecent("u-amy", { kind: "company", id: "client-1" });
    rememberQuickSearchRecent("u-amy", { kind: "annual-return", id: "case-1" });
    api.getClient.mockResolvedValue(clientSummary);
    api.getAnnualReturnCase.mockResolvedValue(annualCase);
    renderDialog();

    expect(await screen.findByText("最近開啟")).toBeTruthy();
    await waitFor(() => expect(api.getClient).toHaveBeenCalledWith({ data: { id: "client-1" } }));
    await waitFor(() =>
      expect(api.getAnnualReturnCase).toHaveBeenCalledWith({ data: { id: "case-1" } }),
    );
    await waitFor(() => {
      const options = screen.getAllByRole("option");
      expect(options.some((option) => option.getAttribute("data-kind") === "company")).toBe(true);
      expect(options.some((option) => option.getAttribute("data-kind") === "annual-return")).toBe(
        true,
      );
    });
    const stored = JSON.parse(
      window.sessionStorage.getItem(quickSearchRecentsKey("u-amy")) ?? "[]",
    );
    expect(JSON.stringify(stored)).not.toContain("Aurora");
    expect(stored).toEqual([
      { kind: "annual-return", id: "case-1" },
      { kind: "company", id: "client-1" },
    ]);
  });

  it("keys recent records by record, not by the current page, so navigation does not refetch them", async () => {
    rememberQuickSearchRecent("u-amy", { kind: "company", id: "client-1" });
    api.getClient.mockResolvedValue(clientSummary);
    const { client } = renderDialog();
    await waitFor(() => expect(api.getClient).toHaveBeenCalledTimes(1));
    const keys = client
      .getQueryCache()
      .findAll({ queryKey: ["quick-search", "recent"] })
      .map((query) => query.queryKey);
    expect(keys).toEqual([["quick-search", "recent", "u-amy", "company", "client-1"]]);
  });
});

describe("QuickSearchDialog demo search", () => {
  it("searches local fixtures without production calls and preserves demo return context", async () => {
    renderDialog({ dataMode: "demo" });
    const input = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    fireEvent.change(input, { target: { value: "Aurora" } });
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThanOrEqual(3), {
      timeout: 2000,
    });
    expect(api.listClientPage).not.toHaveBeenCalled();
    const kinds = screen.getAllByRole("option").map((option) => option.getAttribute("data-kind"));
    expect(kinds).toEqual(expect.arrayContaining(["company", "annual-return", "corporate-change"]));
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(api.navigate).toHaveBeenCalledWith({
        href: "/clients/c-aurora?returnTo=%2Ftoday",
      }),
    );
  });

  it("opens the first result when Enter arrives the moment results are on screen", async () => {
    let pressEnterOnResults = false;
    renderDialog({
      dataMode: "demo",
      // Runs inside React's commit, before passive effects: the earliest point at
      // which the results are on screen, and so the earliest Enter can arrive.
      onCommit: () => {
        if (!pressEnterOnResults || !document.querySelector('[role="option"]')) return;
        pressEnterOnResults = false;
        screen
          .getByRole("combobox", { name: "搜尋公司、案件或文件" })
          .dispatchEvent(
            new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
          );
      },
    });
    const input = await screen.findByRole("combobox", { name: "搜尋公司、案件或文件" });
    fireEvent.change(input, { target: { value: "Aurora" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    pressEnterOnResults = true;
    await waitFor(() =>
      expect(api.navigate).toHaveBeenCalledWith({
        href: "/clients/c-aurora?returnTo=%2Ftoday",
      }),
    );
  });
});
