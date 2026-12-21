// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { afterEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  cases: vi.fn(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({
      dataMode: "production",
      actor: { authUserId: "client-a", userId: null, role: "Client", teamId: null, active: true },
    }),
    useSearch: () => ({}),
  }),
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: React.ReactNode }) => <a href="#local">{children}</a>,
}));

vi.mock("../features/annual-return/client-portal-server-fns", () => ({
  listClientPortalCases: state.cases,
  getClientPortalCase: vi.fn(),
}));

vi.mock("../features/annual-return/server-fns", () => ({
  getAnnualReturnCase: vi.fn(),
  listAnnualReturnCasePage: vi.fn(),
}));

vi.mock("../features/documents/server-fns", () => ({
  listDocumentPage: vi.fn(),
  createDocumentUploadIntent: vi.fn(),
  downloadDocumentSlice: vi.fn(),
  finalizeDocumentUpload: vi.fn(),
  uploadDocumentChunk: vi.fn(),
}));

import { Route } from "./portal";
import { paymentStatusLabel } from "../features/annual-return/labels";

const Page = Route.options.component!;

afterEach(() => {
  cleanup();
  state.cases.mockReset();
});

async function renderPortal() {
  await Page.preload?.();
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Suspense fallback={<p>Loading local route</p>}>
        <Page />
      </Suspense>
    </QueryClientProvider>,
  );
}

it("shows awaiting-review and payment facts on a client's case card", async () => {
  await Page.preload?.();
  state.cases.mockResolvedValue({
    cases: [
      {
        id: "40000000-0000-4000-8000-000000000001",
        companyId: "10000000-0000-4000-8000-000000000001",
        companyName: "Harbour Holdings Limited",
        returnYear: 2026,
        filingDueDate: "2026-05-12",
        currentStatus: "Documents pending",
        outstandingRequiredItems: 1,
        awaitingOurReviewItems: 2,
        paymentStatus: "Payment pending",
      },
    ],
    nextCursor: null,
  });

  await renderPortal();

  expect(await screen.findByText(/Harbour Holdings Limited/)).toBeTruthy();
  expect(screen.getByText("已收到 2 份文件，待我們核實。")).toBeTruthy();
  expect(screen.getByText(`付款狀態：${paymentStatusLabel("Payment pending")}`)).toBeTruthy();
});

it("separates a failed initial read from a successful empty list", async () => {
  state.cases
    .mockRejectedValueOnce(new Error("Temporary read failure"))
    .mockResolvedValueOnce({ cases: [], nextCursor: null });
  await renderPortal();
  await screen.findByRole("alert");
  expect(screen.queryByText(/暫未有周年申報記錄/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重試" }));
  expect(await screen.findByText(/暫未有周年申報記錄/)).toBeTruthy();
});

it("keeps loaded cases during a failed next page and retries the same cursor", async () => {
  const caseItem = {
    id: "40000000-0000-4000-8000-000000000001",
    companyName: "First filing",
    returnYear: 2026,
    filingDueDate: "2026-05-12",
    currentStatus: "Documents pending",
    outstandingRequiredItems: 0,
    awaitingOurReviewItems: 0,
  };
  state.cases
    .mockResolvedValueOnce({ cases: [caseItem], nextCursor: "page-2" })
    .mockRejectedValueOnce(new Error("Temporary page failure"))
    .mockResolvedValueOnce({
      cases: [{ ...caseItem, id: "later", companyName: "Later filing" }],
      nextCursor: null,
    });
  await renderPortal();
  fireEvent.click(await screen.findByRole("button", { name: "載入更多" }));
  await screen.findByRole("alert");
  expect(screen.getByText(/First filing/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重試載入更多" }));
  expect(await screen.findByText(/Later filing/)).toBeTruthy();
  expect(screen.getByText(/First filing/)).toBeTruthy();
  expect(state.cases).toHaveBeenNthCalledWith(2, { data: { cursor: "page-2" } });
  expect(state.cases).toHaveBeenNthCalledWith(3, { data: { cursor: "page-2" } });
});
