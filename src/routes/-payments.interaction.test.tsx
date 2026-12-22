// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const serverFns = vi.hoisted(() => ({
  listAnnualReturnCases: vi.fn(),
  listDocuments: vi.fn(),
  reviewAnnualReturnEvidenceAction: vi.fn(),
  record: vi.fn(),
  review: vi.fn(),
  download: vi.fn(),
}));

vi.mock("../features/annual-return/server-fns", () => ({
  getAnnualReturnCase: async ({ data }: { data: { id: string } }) =>
    (await serverFns.listAnnualReturnCases()).find(
      (case_: { id: string }) => case_.id === data.id,
    ) ?? null,
  listAnnualReturnCases: serverFns.listAnnualReturnCases,
  listAnnualReturnCasePage: async () => ({
    cases: await serverFns.listAnnualReturnCases(),
    nextCursor: null,
  }),
  recordAnnualReturnPaymentEvidence: serverFns.record,
  reviewAnnualReturnPaymentEvidence: serverFns.review,
}));

vi.mock("../features/documents/server-fns", () => ({
  listDocuments: serverFns.listDocuments,
  listDocumentPage: async (input: unknown) => ({
    documents: await serverFns.listDocuments(input),
    nextCursor: null,
  }),
  downloadDocumentSlice: serverFns.download,
}));

vi.mock("../features/annual-return/evidence-server-fns", () => ({
  reviewAnnualReturnEvidenceAction: serverFns.reviewAnnualReturnEvidenceAction,
}));

// Only createFileRoute is replaced: payments.tsx calls it at module scope, and the
// real one wants a registered route tree. Everything else comes from the library.
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  createFileRoute: () => () => ({ useRouteContext: () => ({ dataMode: "production" }) }),
}));

import { ProductionPaymentsRoute } from "./payments";

function renderPayments() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProductionPaymentsRoute />
    </QueryClientProvider>,
  );
}

describe("production payments route", () => {
  beforeEach(() => {
    serverFns.listAnnualReturnCases.mockReset();
    serverFns.listDocuments.mockReset();
    serverFns.record.mockReset();
    serverFns.review.mockReset();
    serverFns.download.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });
  it("shows actual saved partial amount, opens only current clean bytes and requires a concrete return reason", async () => {
    const caseId = "40000000-0000-0000-0000-000000000001",
      documentId = "50000000-0000-0000-0000-000000000001",
      proofVersionId = "60000000-0000-0000-0000-000000000001",
      paymentId = "70000000-0000-0000-0000-000000000001",
      expectedVersion = "a".repeat(32);
    const case_ = {
      id: caseId,
      companyName: "Scoped Company",
      currentStatus: "Payment pending",
      readiness: { sourceVersion: expectedVersion },
      payment: {
        id: paymentId,
        amount: 1800,
        receivedAmount: 600,
        balance: 1200,
        status: "Payment pending",
        paidAt: null,
        evidenceEntries: [
          {
            id: "entry",
            documentId,
            proofVersionId,
            amount: 600,
            receivedOn: "2026-09-30",
            status: "pending",
          },
        ],
      },
    };
    serverFns.listAnnualReturnCases.mockResolvedValue([case_]);
    serverFns.listDocuments.mockResolvedValue([
      {
        id: documentId,
        caseId,
        category: "payment",
        fileName: "proof.pdf",
        uploadStatus: "available",
        scanVerdictSource: "provider",
        reviewStatus: "pending",
        currentVersionId: proofVersionId,
      },
    ]);
    serverFns.download.mockResolvedValue({
      versionId: proofVersionId,
      fileName: "proof.pdf",
      contentType: "application/pdf",
      sizeBytes: 4,
      checksum: "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a",
      sliceIndex: 0,
      sliceCount: 1,
      bodyBase64: "AQIDBA==",
    });
    Object.defineProperty(URL, "createObjectURL", {
      configurable: true,
      value: vi.fn(() => "blob:synthetic-preview"),
    });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    serverFns.review.mockResolvedValue(case_);
    renderPayments();
    const proofRow = (await screen.findByText("批准此筆憑證金額")).closest("article")!;
    expect(within(proofRow).getByText(/餘額：HK\$1,200.00/)).toBeTruthy();
    expect((screen.getByText("退回補傳") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByText("預覽當前付款憑證"));
    await waitFor(() =>
      expect(serverFns.download).toHaveBeenCalledWith({
        data: { documentId, sliceIndex: 0, expectedVersionId: proofVersionId },
      }),
    );
    expect(await screen.findByTitle("付款憑證預覽")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("具體退回原因"), {
      target: { value: "Cannot read transaction number" },
    });
    fireEvent.click(screen.getByText("退回補傳"));
    await waitFor(() =>
      expect(serverFns.review).toHaveBeenCalledWith({
        data: {
          caseId,
          paymentId,
          documentId,
          proofVersionId,
          expectedVersion,
          decision: "rejected",
          reasonCode: "unreadable",
          reasonText: "Cannot read transaction number",
        },
      }),
    );
  });
  it("never opens or approves unknown or unsafe proof", async () => {
    serverFns.listAnnualReturnCases.mockResolvedValue([
      {
        id: "case",
        companyName: "Unsafe case",
        currentStatus: "Payment pending",
        readiness: { sourceVersion: "a".repeat(32) },
        payment: { id: "payment", amount: 1800, evidenceEntries: [] },
      },
    ]);
    serverFns.listDocuments.mockResolvedValue([
      {
        id: "doc",
        caseId: "case",
        category: "payment",
        fileName: "proof.pdf",
        uploadStatus: "available",
        scanVerdictSource: "deterministic",
        reviewStatus: "pending",
        currentVersionId: "v1",
      },
    ]);
    renderPayments();
    await screen.findByText("儲存憑證資料");
    expect(screen.queryByText("預覽當前付款憑證")).toBeNull();
    expect((screen.getByText("儲存憑證資料") as HTMLButtonElement).disabled).toBe(true);
    expect(serverFns.download).not.toHaveBeenCalled();
  });
  it("can return unreadable proof without inventing amount/date or first recording a receipt", async () => {
    serverFns.listAnnualReturnCases.mockResolvedValue([
      {
        id: crypto.randomUUID(),
        companyName: "Unreadable company",
        currentStatus: "Payment pending",
        readiness: { sourceVersion: "a".repeat(32) },
        payment: { id: crypto.randomUUID(), amount: 1800, evidenceEntries: [] },
      },
    ]);
    const case_ = await serverFns.listAnnualReturnCases();
    const documentId = crypto.randomUUID(),
      proofVersionId = crypto.randomUUID();
    serverFns.listDocuments.mockResolvedValue([
      {
        id: documentId,
        caseId: case_[0].id,
        category: "payment",
        fileName: "unreadable.pdf",
        uploadStatus: "available",
        scanVerdictSource: "provider",
        reviewStatus: "pending",
        currentVersionId: proofVersionId,
      },
    ]);
    serverFns.review.mockResolvedValue(case_[0]);
    renderPayments();
    await screen.findByText("儲存憑證資料");
    expect((screen.getByLabelText("憑證金額") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("憑證收款日期") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("具體退回原因"), {
      target: { value: "Amount and date are unreadable" },
    });
    fireEvent.click(screen.getByText("退回補傳"));
    await waitFor(() =>
      expect(serverFns.review).toHaveBeenCalledWith({
        data: {
          caseId: case_[0].id,
          paymentId: case_[0].payment.id,
          documentId,
          proofVersionId,
          expectedVersion: "a".repeat(32),
          decision: "rejected",
          reasonCode: "unreadable",
          reasonText: "Amount and date are unreadable",
        },
      }),
    );
    expect(serverFns.record).not.toHaveBeenCalled();
  });

  async function oneProof(document: object = {}, payment: object = {}) {
    const caseId = crypto.randomUUID();
    const case_ = {
      id: caseId,
      companyName: "One proof company",
      currentStatus: "Payment pending",
      readiness: { sourceVersion: "a".repeat(32) },
      payment: {
        id: crypto.randomUUID(),
        amount: 1800,
        receivedAmount: 0,
        balance: 1800,
        status: "Payment pending",
        evidenceEntries: [],
        ...payment,
      },
    };
    serverFns.listAnnualReturnCases.mockResolvedValue([case_]);
    serverFns.listDocuments.mockResolvedValue([
      {
        id: crypto.randomUUID(),
        caseId,
        category: "payment",
        fileName: "one.pdf",
        uploadStatus: "available",
        scanVerdictSource: "provider",
        reviewStatus: "pending",
        currentVersionId: crypto.randomUUID(),
        ...document,
      },
    ]);
    renderPayments();
    await screen.findByText(/one\.pdf/);
    return case_;
  }
  async function saveAmount(amount: string) {
    fireEvent.change(await screen.findByLabelText("憑證金額"), { target: { value: amount } });
    fireEvent.change(screen.getByLabelText("憑證收款日期"), { target: { value: "2026-09-30" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存憑證資料" }));
  }
  it("keeps the entry and says why when the server refuses it", async () => {
    await oneProof();
    serverFns.record.mockRejectedValue(
      new Error("Duplicate payment proof cannot create additional credit."),
    );
    await saveAmount("1000");
    expect(await screen.findByText(/此付款憑證已記錄過/)).toBeTruthy();
    expect((screen.getByLabelText("憑證金額") as HTMLInputElement).value).toBe("1000");
    expect(screen.queryByText(/未能確認付款覆核結果/)).toBeNull();
  });
  it("still asks for a read-back when the result is unknown", async () => {
    await oneProof();
    serverFns.record.mockRejectedValue(new Error("lost response"));
    await saveAmount("1000");
    expect(await screen.findByText(/未能確認付款覆核結果/)).toBeTruthy();
  });
  it("warns when the amount is more than what is owed", async () => {
    await oneProof();
    fireEvent.change(await screen.findByLabelText("憑證金額"), { target: { value: "1800.01" } });
    expect(screen.getByText(/高於餘額 HK\$1,800\.00/)).toBeTruthy();
  });
  it("shows a returned proof without an entry form", async () => {
    await oneProof({
      reviewStatus: "rejected",
      rejectionReason: "unreadable: 無法辨認／影像不清 — 第 2 頁",
    });
    expect(await screen.findByText(/已退回：無法辨認／影像不清 — 第 2 頁/)).toBeTruthy();
    expect(screen.queryByLabelText("憑證金額")).toBeNull();
    expect(screen.queryByRole("button", { name: "退回補傳" })).toBeNull();
  });
  it("does not call a payment marked received 未收款", async () => {
    await oneProof({}, { status: "Payment received" });
    expect(screen.getByText("已標記為已付款，未有已核對憑證")).toBeTruthy();
    expect(screen.queryByText("未收款")).toBeNull();
  });
  it("does not claim there is nothing to review when the query failed", async () => {
    // On error `data` is undefined so the filtered list is empty, and isLoading is
    // false because the status is `error`. Without an isError guard the screen
    // renders "unavailable" and "nothing to review" at the same time.
    serverFns.listAnnualReturnCases.mockRejectedValue(new Error("boom"));
    serverFns.listDocuments.mockRejectedValue(new Error("boom"));
    renderPayments();

    await screen.findByRole("alert");

    expect(screen.queryByText("沒有待覆核的付款憑證。")).toBeNull();
  });

  it.each(["cases", "documents", "both"])(
    "recovers failed %s reads in place without replaying payment writes",
    async (failed) => {
      serverFns.listAnnualReturnCases.mockResolvedValue([]);
      serverFns.listDocuments.mockResolvedValue([]);
      if (failed !== "documents")
        serverFns.listAnnualReturnCases.mockRejectedValueOnce(new Error("Temporary case failure"));
      if (failed !== "cases")
        serverFns.listDocuments.mockRejectedValueOnce(new Error("Temporary document failure"));
      renderPayments();
      await screen.findByRole("alert");
      expect(screen.queryByText("沒有待覆核的付款憑證。")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "重新載入付款資料" }));
      expect(await screen.findByText("沒有待覆核的付款憑證。")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(serverFns.listAnnualReturnCases).toHaveBeenCalledTimes(failed === "documents" ? 1 : 2);
      expect(serverFns.listDocuments).toHaveBeenCalledTimes(failed === "cases" ? 1 : 2);
      expect(serverFns.record).not.toHaveBeenCalled();
      expect(serverFns.review).not.toHaveBeenCalled();
    },
  );

  it("shows loading instead of another retry while the failed initial read recovers", async () => {
    let finish!: (documents: []) => void;
    serverFns.listAnnualReturnCases.mockResolvedValue([]);
    serverFns.listDocuments
      .mockRejectedValueOnce(new Error("Temporary document failure"))
      .mockImplementationOnce(
        () =>
          new Promise<[]>((resolve) => {
            finish = resolve;
          }),
      );
    renderPayments();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "重新載入付款資料" }));
    expect(await screen.findByRole("status")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重新載入付款資料" })).toBeNull();
    expect(serverFns.listDocuments).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("沒有待覆核的付款憑證。")).toBeNull();
    finish([]);
    expect(await screen.findByText("沒有待覆核的付款憑證。")).toBeTruthy();
    expect(serverFns.record).not.toHaveBeenCalled();
    expect(serverFns.review).not.toHaveBeenCalled();
  });

  it("still shows the empty state when the queries succeed with nothing to review", async () => {
    serverFns.listAnnualReturnCases.mockResolvedValue([]);
    serverFns.listDocuments.mockResolvedValue([]);
    renderPayments();

    expect(await screen.findByText("沒有待覆核的付款憑證。")).toBeTruthy();
  });
});
