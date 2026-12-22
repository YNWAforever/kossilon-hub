// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { annualReturnQueryKeys } from "../query-keys";
import type { AnnualReturnCase } from "../types";
import { annualReturnReminderCommandStorageKey } from "../reminder-command";
import { ProductionAnnualReturnCaseDetail } from "./production-case-detail";

const serverFns = vi.hoisted(() => ({
  getAnnualReturnCase: vi.fn(),
  listAnnualReturnCaseNotes: vi.fn(),
  listAnnualReturnCaseHistory: vi.fn(),
  listAnnualReturnReminderEvidence: vi.fn(),
  listAnnualReturnCaseFindings: vi.fn(),
  listAnnualReturnCaseParties: vi.fn(),
  assignAnnualReturnCaseOwner: vi.fn(),
  updateAnnualReturnStatus: vi.fn(),
  stepBackAnnualReturnCase: vi.fn(),
  updateAnnualReturnChecklistItem: vi.fn(),
  updateAnnualReturnPayment: vi.fn(),
  addAnnualReturnCaseNote: vi.fn(),
  queueAnnualReturnWhatsAppReminderMessage: vi.fn(),
  readAnnualReturnReminderCommand: vi.fn(),
  updateAnnualReturnFilingProof: vi.fn(),
  listAssignableStaff: vi.fn(),
}));

// The Owner ID and receipt-document UUID boxes became scoped pickers, so the
// screen now reads two lists. Mocked here rather than stubbed per-test so every
// existing assertion keeps exercising the same commands.
const documentServerFns = vi.hoisted(() => ({
  listDocuments: vi.fn(),
  downloadDocumentSlice: vi.fn(),
}));

vi.mock("../server-fns", () => serverFns);
const getCaseHandoffs = vi.hoisted(() => vi.fn());
vi.mock("../handoff-server-fns", () => ({
  getCaseHandoffs: getCaseHandoffs.mockResolvedValue({
    preview: { readyForApproval: false, sourceVersion: null, manifestSha256: null, blockers: [] },
    handoffs: [],
    returns: [],
    connectorConfigured: false,
  }),
  runHandoffCommand: vi.fn(),
}));
vi.mock("@/features/documents/server-fns", () => ({
  ...documentServerFns,
  listDocumentPage: async (input: unknown) => ({
    documents: await documentServerFns.listDocuments(input),
    nextCursor: null,
  }),
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => undefined,
  Link: ({ children }: { children: ReactNode }) => <a href="/annual-returns">{children}</a>,
}));

const caseId = "11111111-1111-4111-8111-111111111111";
const ownerId = "22222222-2222-4222-8222-222222222222";
const nextOwnerId = "33333333-3333-4333-8333-333333333333";
const checklistItemId = "44444444-4444-4444-8444-444444444444";
const checklistDocumentId = "55555555-5555-4555-8555-555555555555";
const paymentProofId = "66666666-6666-4666-8666-666666666666";
const receiptId = "77777777-7777-4777-8777-777777777777";

const caseItem: AnnualReturnCase = {
  readiness: {
    sourceVersion: "a".repeat(32),
    readyToPrepare: true,
    readyForApproval: true,
    readyToTransmit: false,
    manifestPayload: null,
    blockers: [],
  },
  id: caseId,
  companyId: "88888888-8888-4888-8888-888888888888",
  companyTeamId: "99999999-9999-4999-8999-999999999999",
  companyName: "Acme Company Limited",
  returnYear: 2026,
  madeUpDate: "2026-06-30",
  filingDueDate: "2026-08-12",
  currentStatus: "Upcoming",
  riskLevel: "green",
  ownerId,
  ownerName: "Ada Chan",
  reviewerId: null,
  reviewerName: null,
  remindersSent: 0,
  filingReference: null,
  confirmationDocumentId: null,
  lockedAt: null,
  completedAt: null,
  checklist: [
    {
      id: checklistItemId,
      caseId,
      itemLabel: "Signed NAR1",
      required: true,
      status: "Verified",
      dueDate: "2026-08-01",
      receivedAt: "2026-07-10T00:00:00.000Z",
      verifiedAt: "2026-07-11T00:00:00.000Z",
      documentId: checklistDocumentId,
    },
  ],
  payment: {
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    caseId,
    invoiceNumber: "INV-2026-001",
    amount: 1800,
    currency: "HKD",
    status: "Payment received",
    dueDate: "2026-08-01",
    paidAt: "2026-07-11T00:00:00.000Z",
    paymentProofDocumentId: paymentProofId,
  },
};

function renderDetail(
  returnTo?: string,
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  }),
  options: { reminderChannelConfigured?: boolean } = {},
) {
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <ProductionAnnualReturnCaseDetail
        caseId={caseId}
        returnTo={returnTo}
        reminderChannelConfigured={options.reminderChannelConfigured}
      />
    </QueryClientProvider>,
  );

  return { queryClient, invalidateSpy, rerender: rendered.rerender };
}

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  sessionStorage.clear();
  vi.clearAllMocks();
  serverFns.getAnnualReturnCase.mockReset();
  serverFns.getAnnualReturnCase.mockResolvedValue(caseItem);
  serverFns.listAnnualReturnCaseNotes.mockReset();
  serverFns.listAnnualReturnCaseNotes.mockResolvedValue([]);
  serverFns.listAnnualReturnCaseHistory.mockReset();
  serverFns.listAnnualReturnCaseHistory.mockResolvedValue([]);
  serverFns.listAnnualReturnReminderEvidence.mockReset();
  serverFns.listAnnualReturnReminderEvidence.mockResolvedValue({ remindersSent: 0, events: [] });
  serverFns.listAnnualReturnCaseFindings.mockResolvedValue([]);
  serverFns.listAnnualReturnCaseParties.mockResolvedValue([]);
  serverFns.assignAnnualReturnCaseOwner.mockResolvedValue(caseItem);
  serverFns.updateAnnualReturnStatus.mockResolvedValue(caseItem);
  serverFns.updateAnnualReturnChecklistItem.mockResolvedValue(caseItem);
  serverFns.updateAnnualReturnPayment.mockResolvedValue(caseItem);
  serverFns.addAnnualReturnCaseNote.mockReset();
  serverFns.addAnnualReturnCaseNote.mockResolvedValue({});
  serverFns.queueAnnualReturnWhatsAppReminderMessage.mockResolvedValue({});
  serverFns.readAnnualReturnReminderCommand.mockResolvedValue({
    state: "queued",
    messageId: "message-1",
  });
  serverFns.updateAnnualReturnFilingProof.mockResolvedValue(caseItem);
  serverFns.listAssignableStaff.mockResolvedValue([
    { id: ownerId, name: "Iris Wong", role: "Staff", teamId: null, teamName: "Annual return" },
    { id: nextOwnerId, name: "Calvin Ho", role: "Staff", teamId: null, teamName: "Annual return" },
  ]);
  documentServerFns.listDocuments.mockResolvedValue([
    {
      id: receiptId,
      companyId: caseItem.companyId,
      caseId,
      category: "receipt",
      fileName: "filing-receipt.pdf",
      objectKey: "documents/receipt",
      contentType: "application/pdf",
      sizeBytes: 4,
      checksum: "a".repeat(64),
      uploadStatus: "available",
      // A picker that offers a file whose only "clean" came from the fixture
      // scanner would be offering unverified evidence, so the fixture is a real
      // provider verdict.
      scanVerdictSource: "provider",
      reviewStatus: "verified",
      uploadedBy: null,
      uploadedAt: "2026-07-12T00:00:00.000Z",
    },
    {
      id: paymentProofId,
      companyId: caseItem.companyId,
      caseId,
      category: "payment",
      fileName: "payment-proof.pdf",
      objectKey: "documents/payment",
      contentType: "application/pdf",
      sizeBytes: 4,
      checksum: "b".repeat(64),
      uploadStatus: "available",
      scanVerdictSource: "provider",
      reviewStatus: "verified",
      uploadedBy: null,
      uploadedAt: "2026-07-12T00:00:00.000Z",
    },
  ]);
});

describe("ProductionAnnualReturnCaseDetail", () => {
  it("treats a malformed case link as not found instead of loading forever", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProductionAnnualReturnCaseDetail caseId="not-a-case" />
      </QueryClientProvider>,
    );

    expect(await screen.findByRole("heading", { name: "找不到案件" })).toBeTruthy();
    expect(screen.queryByText("正在載入周年申報案件")).toBeNull();
    expect(serverFns.getAnnualReturnCase).not.toHaveBeenCalled();
  });

  it("offers 處理 only for blockers whose fix lives on another page", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      readiness: {
        ...caseItem.readiness!,
        readyToPrepare: false,
        blockers: [
          {
            code: "required_document_missing",
            stage: "prepare",
            message: "CDD 尚欠可用文件。",
            action: `/documents?caseId=${caseId}`,
          },
          {
            code: "party_applicability_unknown",
            stage: "prepare",
            message: "案件人士尚未確認。",
            action: `/annual-returns/${caseId}`,
          },
        ],
      },
    });
    renderDetail();

    const list = await screen.findByLabelText("交件阻礙事項");
    const rows = within(list).getAllByRole("listitem");
    expect(within(rows[0]).getByRole("link", { name: "處理" })).toBeTruthy();
    expect(within(rows[1]).queryByRole("link", { name: "處理" })).toBeNull();
  });

  it("disables preparation for unknown current evidence and shows an actionable blocker", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({ ...caseItem, readiness: undefined });
    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    expect(
      (screen.getByRole("button", { name: "準備交件套件" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(screen.getByLabelText("交件阻礙事項").textContent).toContain("未取得當前付款");
    expect(serverFns.updateAnnualReturnStatus).not.toHaveBeenCalled();
  });
  it("does not offer a WhatsApp reminder when no channel can carry it", async () => {
    renderDetail(undefined, undefined, { reminderChannelConfigured: false });

    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
    expect(await screen.findByText("WhatsApp 提醒")).toBeTruthy();

    expect(screen.queryByRole("button", { name: "發送提醒" })).toBeNull();
    expect(screen.queryByLabelText("提醒收件人姓名")).toBeNull();
    expect(screen.getByText(/未設定 WhatsApp/)).toBeTruthy();
  });

  it("clicks every production command with case-scoped payloads and refreshes cache", async () => {
    const paidCase: AnnualReturnCase = { ...caseItem, currentStatus: "Payment received" };
    serverFns.getAnnualReturnCase.mockResolvedValue(paidCase);
    const { queryClient, invalidateSpy } = renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });

    // The picker offers people by name; the payload is still the id, which is
    // the point -- no staff member has to know or type one.
    const ownerPicker = await screen.findByLabelText("負責同事");
    expect(within(ownerPicker as HTMLSelectElement).getByText(/Calvin Ho/)).toBeTruthy();
    fireEvent.change(ownerPicker, { target: { value: nextOwnerId } });
    fireEvent.click(screen.getByRole("button", { name: "分配" }));

    fireEvent.change(screen.getByLabelText("案件狀態"), {
      target: { value: "NAR1 prepared" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新" }));

    fireEvent.click(screen.getByRole("button", { name: "標記為缺少" }));

    fireEvent.click(screen.getByRole("tab", { name: "付款" }));
    fireEvent.change(screen.getByLabelText("付款狀態"), {
      target: { value: "Payment pending" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新付款" }));
    fireEvent.click(screen.getByRole("tab", { name: "現在要做" }));

    fireEvent.change(screen.getByLabelText("案件備註"), {
      target: { value: "Checked with the client." },
    });
    fireEvent.click(screen.getByRole("button", { name: "加入備註" }));

    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
    fireEvent.change(screen.getByLabelText("提醒收件人姓名"), {
      target: { value: "Ada Chan" },
    });
    fireEvent.change(screen.getByLabelText("提醒電話號碼"), {
      target: { value: "+85291234567" },
    });
    fireEvent.click(screen.getByRole("button", { name: "發送提醒" }));
    fireEvent.click(screen.getByRole("tab", { name: "現在要做" }));

    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "準備交件套件" }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(screen.getByRole("button", { name: "準備交件套件" }));

    fireEvent.change(screen.getByLabelText("遞交編號"), {
      target: { value: "NAR1-2026-001" },
    });
    const receiptPicker = await screen.findByLabelText("已核對回條文件");
    expect(
      within(receiptPicker as HTMLSelectElement).getByText(/filing-receipt\.pdf/),
    ).toBeTruthy();
    fireEvent.change(receiptPicker, { target: { value: receiptId } });
    fireEvent.click(screen.getByRole("button", { name: "接納回條" }));

    await waitFor(() => {
      expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledWith({
        data: { caseId, ownerId: nextOwnerId },
      });
      expect(serverFns.updateAnnualReturnStatus).toHaveBeenNthCalledWith(1, {
        data: { caseId, nextStatus: "NAR1 prepared", expectedVersion: "a".repeat(32) },
      });
      expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledWith({
        data: {
          caseId,
          itemId: checklistItemId,
          status: "Missing",
          documentId: null,
        },
      });
      expect(serverFns.updateAnnualReturnPayment).toHaveBeenCalledWith({
        data: {
          caseId,
          status: "Payment pending",
          paymentProofDocumentId: null,
        },
      });
      expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledWith({
        data: { caseId, body: "Checked with the client." },
      });
      expect(serverFns.queueAnnualReturnWhatsAppReminderMessage).toHaveBeenCalledWith({
        data: {
          caseId,
          recipientName: "Ada Chan",
          recipientPhone: "+85291234567",
          commandUuid: expect.stringMatching(
            /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
          ),
        },
      });
      const sentCommand =
        serverFns.queueAnnualReturnWhatsAppReminderMessage.mock.calls[0][0].data.commandUuid;
      expect(
        sessionStorage.getItem(
          annualReturnReminderCommandStorageKey({
            actorScope: "session",
            caseId,
            recipientName: "Ada Chan",
            recipientPhone: "+85291234567",
          }),
        ),
      ).toContain(sentCommand);
      expect(serverFns.updateAnnualReturnStatus).toHaveBeenNthCalledWith(2, {
        data: { caseId, nextStatus: "NAR1 prepared", expectedVersion: "a".repeat(32) },
      });
      expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledWith({
        data: {
          caseId,
          filingReference: "NAR1-2026-001",
          confirmationDocumentId: receiptId,
        },
      });
    });

    expect(invalidateSpy).toHaveBeenCalled();
    expect(queryClient.getQueryData(annualReturnQueryKeys.detail(caseId))).toEqual(paidCase);
    await waitFor(() =>
      expect(vi.mocked(toast.success).mock.calls.map(([message]) => message)).toEqual(
        expect.arrayContaining([
          "已分配負責同事。",
          "已更新案件狀態。",
          "已更新付款。",
          "已加入備註。",
          "已排入 WhatsApp 提醒。",
          "已準備文件套件。",
          "已接納回條。",
        ]),
      ),
    );
  });

  it("disables only the owner control while assignment is pending", async () => {
    let resolveAssignment!: (value: AnnualReturnCase) => void;
    serverFns.assignAnnualReturnCaseOwner.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveAssignment = resolve;
        }),
    );

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.change(screen.getByLabelText("案件狀態"), {
      target: { value: "Client reminder sent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "分配" }));

    await waitFor(() =>
      expect((screen.getByRole("button", { name: "分配" }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );
    expect((screen.getByRole("button", { name: "更新" }) as HTMLButtonElement).disabled).toBe(
      false,
    );

    await act(async () => resolveAssignment(caseItem));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "分配" }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
  });

  it("disables only the checklist row whose mutation is pending", async () => {
    const secondItemId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      checklist: [
        ...caseItem.checklist,
        {
          ...caseItem.checklist[0],
          id: secondItemId,
          itemLabel: "Director details",
        },
      ],
    });
    const checklistResolvers: Array<(value: AnnualReturnCase) => void> = [];
    serverFns.updateAnnualReturnChecklistItem.mockImplementation(
      () =>
        new Promise((resolve) => {
          checklistResolvers.push(resolve);
        }),
    );

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    const checklistButtons = screen.getAllByRole("button", { name: "標記為缺少" });
    fireEvent.click(checklistButtons[0]);

    await waitFor(() => expect((checklistButtons[0] as HTMLButtonElement).disabled).toBe(true));
    expect((checklistButtons[1] as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(checklistButtons[1]);
    await waitFor(() => {
      expect((checklistButtons[0] as HTMLButtonElement).disabled).toBe(true);
      expect((checklistButtons[1] as HTMLButtonElement).disabled).toBe(true);
    });
    expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(2);

    await act(async () => {
      checklistResolvers.forEach((resolve) => resolve(caseItem));
    });
  });
  it("retains note text and renders the error after a failed command", async () => {
    serverFns.addAnnualReturnCaseNote.mockRejectedValue(new Error("Unable to save note."));

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    const note = screen.getByLabelText("案件備註");
    fireEvent.change(note, { target: { value: "Keep this draft." } });
    fireEvent.click(screen.getByRole("button", { name: "加入備註" }));

    expect((await screen.findByRole("alert")).textContent).toContain("未能儲存備註。");
    expect((note as HTMLTextAreaElement).value).toBe("Keep this draft.");
    expect((screen.getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("renders merged audit history entries newest first", async () => {
    serverFns.listAnnualReturnCaseHistory.mockResolvedValue([
      {
        kind: "audit",
        id: "a1000000-0000-0000-0000-000000000001",
        createdAt: "2026-08-01T09:00:00.000Z",
        actorId: ownerId,
        actorName: null,
        actorRole: "Staff",
        action: "add_note",
        result: "succeeded",
        summary: "Checked with the client.",
        metadata: {},
      },
      {
        kind: "assignment",
        id: "b1000000-0000-0000-0000-000000000001",
        createdAt: "2026-08-02T09:00:00.000Z",
        workItemId: "c1000000-0000-0000-0000-000000000001",
        previousAssigneeId: ownerId,
        previousAssigneeName: "Ada Chan",
        assignedToId: nextOwnerId,
        assignedToName: "Ken Wong",
        assignedById: ownerId,
        assignedByName: "Mei Lam",
        decision: "manual",
        overrideReason: null,
        recommendationRank: null,
        recommendationScore: null,
        recommendationFactors: {},
      },
    ]);

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));

    const history = (await screen.findByText("審計記錄")).closest("section")!;
    await within(history).findByText("分配：手動");
    const [firstEntry, secondEntry] = within(history).getAllByRole("listitem");
    expect(firstEntry.textContent).toContain("分配：手動");
    expect(secondEntry.textContent).toContain("已加入備註");
    expect(firstEntry.textContent).toContain("操作人：Mei Lam");
    expect(secondEntry.textContent).toContain("操作人：系統");
  });

  it("shows an empty state when no history exists", async () => {
    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));

    expect(await screen.findByText("暫時沒有記錄。")).toBeTruthy();
  });
});

function expectNoCaseCommands() {
  for (const command of [
    serverFns.assignAnnualReturnCaseOwner,
    serverFns.updateAnnualReturnStatus,
    serverFns.updateAnnualReturnChecklistItem,
    serverFns.updateAnnualReturnPayment,
    serverFns.addAnnualReturnCaseNote,
    serverFns.queueAnnualReturnWhatsAppReminderMessage,
    serverFns.updateAnnualReturnFilingProof,
  ])
    expect(command).not.toHaveBeenCalled();
}

it("recovers the exact case/readiness with no command replay and uses the fresh source version only on explicit action", async () => {
  serverFns.getAnnualReturnCase.mockRejectedValueOnce(new Error("Temporary case failure"));
  renderDetail("/today?view=blocked&q=Acme");
  await screen.findByRole("heading", { name: "無法載入周年申報案件" });
  expect(screen.getByRole("link", { name: "返回主頁" }).getAttribute("href")).toBe(
    "/today?view=blocked&q=Acme",
  );
  const retry = screen.getByRole("button", { name: "重新載入案件資料" });
  serverFns.getAnnualReturnCase.mockResolvedValue({
    ...caseItem,
    readiness: { ...caseItem.readiness!, sourceVersion: "b".repeat(32), readyToPrepare: false },
  });
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2);
  expect(serverFns.getAnnualReturnCase).toHaveBeenLastCalledWith({ data: { id: caseId } });
  expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(1);
  expect(serverFns.listAnnualReturnCaseHistory).toHaveBeenCalledTimes(1);
  expect((screen.getByRole("button", { name: "準備交件套件" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expectNoCaseCommands();
  fireEvent.change(screen.getByLabelText("案件狀態"), {
    target: { value: "Client reminder sent" },
  });
  fireEvent.click(screen.getByRole("button", { name: "更新" }));
  await waitFor(() =>
    expect(serverFns.updateAnnualReturnStatus).toHaveBeenCalledWith({
      data: { caseId, nextStatus: "Client reminder sent", expectedVersion: "b".repeat(32) },
    }),
  );
});

it("deduplicates pending initial-case recovery and keeps commands unavailable", async () => {
  serverFns.getAnnualReturnCase.mockRejectedValueOnce(new Error("Temporary failure"));
  renderDetail();
  const retry = await screen.findByRole("button", { name: "重新載入案件資料" });
  let finish!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise<AnnualReturnCase>((resolve) => {
        finish = resolve;
      }),
  );
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "準備交件套件" })).toBeNull();
  expectNoCaseCommands();
  await act(async () => {
    finish(caseItem);
  });
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2);
  expectNoCaseCommands();
});

it("keeps a repeated failed case recovery closed and offers another explicit read retry", async () => {
  serverFns.getAnnualReturnCase.mockRejectedValue(new Error("Read denied"));
  renderDetail();
  fireEvent.click(await screen.findByRole("button", { name: "重新載入案件資料" }));
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  const retry = await screen.findByRole("button", { name: "重新載入案件資料" });
  await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
  expect(screen.queryByRole("heading", { name: "Acme Company Limited" })).toBeNull();
  expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "找不到案件" })).toBeNull();
  expectNoCaseCommands();
});

it("steps a case back only with a reason", async () => {
  const signing = { ...caseItem, currentStatus: "Signature pending" as const };
  serverFns.getAnnualReturnCase.mockResolvedValue(signing);
  serverFns.stepBackAnnualReturnCase.mockResolvedValue({
    ...signing,
    currentStatus: "NAR1 prepared",
  });
  renderDetail();
  const button = (await screen.findByRole("button", {
    name: "退回至「NAR1 已擬備」",
  })) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.change(screen.getByLabelText("退回原因"), { target: { value: "簽署頁不符" } });
  const packageReads = getCaseHandoffs.mock.calls.length;
  fireEvent.click(button);
  await waitFor(() =>
    expect(serverFns.stepBackAnnualReturnCase).toHaveBeenCalledWith({
      data: { caseId, expectedStatus: "Signature pending", reason: "簽署頁不符" },
    }),
  );
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已退回上一步。"));
  // Approval names the package version, so it must follow the case.
  await waitFor(() => expect(getCaseHandoffs.mock.calls.length).toBeGreaterThan(packageReads));
});

it("offers no step back from a status that has none", async () => {
  renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(screen.queryByLabelText("退回原因")).toBeNull();
});

it("treats a missing recovery result as not found without exposing commands", async () => {
  serverFns.getAnnualReturnCase.mockRejectedValueOnce(new Error("Unavailable"));
  renderDetail();
  const retry = await screen.findByRole("button", { name: "重新載入案件資料" });
  serverFns.getAnnualReturnCase.mockResolvedValue(null);
  fireEvent.click(retry);
  expect(await screen.findByRole("heading", { name: "找不到案件" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "準備交件套件" })).toBeNull();
  expectNoCaseCommands();
});

it("hides cached case commands after a denied refresh and respects a newly locked recovery result", async () => {
  const { queryClient } = renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  serverFns.getAnnualReturnCase.mockRejectedValue(new Error("Refresh denied"));
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: annualReturnQueryKeys.detail(caseId),
      exact: true,
    });
  });
  const retry = await screen.findByRole("button", { name: "重新載入案件資料" });
  expect(screen.queryByRole("heading", { name: "Acme Company Limited" })).toBeNull();
  expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
  let finish!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise<AnnualReturnCase>((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(retry);
  await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(true));
  expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
  await act(async () => {
    finish({ ...caseItem, lockedAt: "2026-10-27T00:00:00Z" });
  });
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  for (const name of ["更新", "準備交件套件", "分配", "接納回條", "加入備註"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "案件備註" })).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "付款" }));
  expect(screen.queryByRole("button", { name: "更新付款" })).toBeNull();
  expectNoCaseCommands();
});

const contextReads = [
  {
    name: "notes",
    heading: "備註",
    retry: "重新載入備註",
    empty: "暫時沒有備註。",
    read: serverFns.listAnnualReturnCaseNotes,
    other: serverFns.listAnnualReturnCaseHistory,
    key: annualReturnQueryKeys.notes(caseId),
    text: "Recovered notes",
    data: [{ id: "saved-note", body: "Recovered notes", createdAt: "2026-10-27T09:00:00Z" }],
  },
  {
    name: "history",
    heading: "審計記錄",
    retry: "重新載入審計記錄",
    empty: "暫時沒有記錄。",
    read: serverFns.listAnnualReturnCaseHistory,
    other: serverFns.listAnnualReturnCaseNotes,
    key: annualReturnQueryKeys.history(caseId),
    text: "Recovered history",
    data: [
      {
        kind: "audit",
        id: "saved-audit",
        createdAt: "2026-10-27T09:00:00Z",
        actorId: ownerId,
        actorName: "Ada Chan",
        actorRole: "Staff",
        action: "add_note",
        result: "succeeded",
        summary: "Recovered history",
        metadata: {},
      },
    ],
  },
];

it.each(contextReads)(
  "recovers failed $name reads independently while preserving the unsaved note draft",
  async (context) => {
    context.read.mockRejectedValueOnce(new Error("Context read unavailable"));
    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.change(screen.getByLabelText("案件備註"), {
      target: { value: "Unsaved follow-up draft" },
    });
    if (context.name === "history")
      fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
    const panel = within(
      screen.getByRole("heading", { name: context.heading }).closest("section")!,
    );
    await panel.findByRole("alert");
    expect(panel.queryByText(context.empty)).toBeNull();
    const retry = panel.getByRole("button", { name: context.retry });
    let finish!: (value: unknown) => void;
    context.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    act(() => {
      retry.click();
      retry.click();
    });
    await waitFor(() => expect(context.read).toHaveBeenCalledTimes(2));
    expect(await panel.findByRole("status")).toBeTruthy();
    expect(panel.queryByText(context.empty)).toBeNull();
    expectNoCaseCommands();
    await act(async () => {
      finish(context.data);
    });
    expect(await panel.findByText(context.text)).toBeTruthy();
    expect(panel.queryByRole("alert")).toBeNull();
    if (context.name === "history") fireEvent.click(screen.getByRole("tab", { name: "現在要做" }));
    expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(
      "Unsaved follow-up draft",
    );
    expect(context.read).toHaveBeenLastCalledWith({ data: { caseId } });
    expect(context.other).toHaveBeenCalledTimes(1);
    expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(1);
    expectNoCaseCommands();
  },
);

it.each(contextReads)(
  "keeps cached $name hidden after denial and recovers repeated failures only through its own list",
  async (context) => {
    context.read.mockResolvedValue(context.data);
    const { queryClient } = renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    if (context.name === "history")
      fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
    const panel = within(
      screen.getByRole("heading", { name: context.heading }).closest("section")!,
    );
    await panel.findByText(context.text);
    context.read.mockRejectedValue(new Error("Read denied"));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: context.key, exact: true });
    });
    await panel.findByRole("alert");
    expect(panel.queryByText(context.text)).toBeNull();
    expect(panel.queryByText(context.empty)).toBeNull();
    let reject!: (reason: Error) => void;
    context.read.mockImplementationOnce(
      () =>
        new Promise((_, fail) => {
          reject = fail;
        }),
    );
    const retry = panel.getByRole("button", { name: context.retry });
    act(() => {
      retry.click();
      retry.click();
    });
    await waitFor(() => expect(context.read).toHaveBeenCalledTimes(3));
    expect((retry as HTMLButtonElement).disabled).toBe(true);
    expect(panel.queryByText(context.text)).toBeNull();
    await act(async () => {
      reject(new Error("Still denied"));
    });
    await waitFor(() =>
      expect(
        (panel.getByRole("button", { name: context.retry }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    expect(panel.queryByText(context.empty)).toBeNull();
    context.read.mockResolvedValue([]);
    fireEvent.click(panel.getByRole("button", { name: context.retry }));
    expect(await panel.findByText(context.empty)).toBeTruthy();
    expect(panel.queryByRole("alert")).toBeNull();
    expect(context.other).toHaveBeenCalledTimes(1);
    expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(1);
    expectNoCaseCommands();
  },
);

it("does not retry failed history when explicitly recovering failed notes", async () => {
  serverFns.listAnnualReturnCaseNotes.mockRejectedValue(new Error("Notes unavailable"));
  serverFns.listAnnualReturnCaseHistory.mockRejectedValue(new Error("History unavailable"));
  renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  const notes = () => within(screen.getByRole("heading", { name: "備註" }).closest("section")!);
  const history = () =>
    within(screen.getByRole("heading", { name: "審計記錄" }).closest("section")!);
  await notes().findByRole("alert");
  fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
  await history().findByRole("alert");
  serverFns.listAnnualReturnCaseNotes.mockResolvedValue(contextReads[0].data);
  fireEvent.click(screen.getByRole("tab", { name: "現在要做" }));
  fireEvent.click(notes().getByRole("button", { name: "重新載入備註" }));
  await notes().findByText("Recovered notes");
  fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));
  expect(history().getByRole("button", { name: "重新載入審計記錄" })).toBeTruthy();
  expect(history().queryByText("暫時沒有記錄。")).toBeNull();
  expect(serverFns.listAnnualReturnCaseHistory).toHaveBeenCalledTimes(1);
  expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2);
  expectNoCaseCommands();
});

function notePanel() {
  return within(screen.getByRole("heading", { name: "備註" }).closest("section")!);
}
async function uncertainNote() {
  serverFns.addAnnualReturnCaseNote.mockRejectedValueOnce(new Error("Note response lost"));
  const rendered = renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "Keep this draft." } });
  fireEvent.click(screen.getByRole("button", { name: "加入備註" }));
  await notePanel().findByRole("button", { name: "重新核對備註結果" });
  return rendered;
}

it("reads back an uncertain saved note without replaying it or clearing the retained draft", async () => {
  const { queryClient } = await uncertainNote();
  const panel = notePanel();
  expect((panel.getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  let finish!: (value: unknown) => void;
  serverFns.listAnnualReturnCaseNotes.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const retry = panel.getByRole("button", { name: "重新核對備註結果" });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  await act(async () => {
    finish([{ id: "saved-note", body: "Keep this draft.", createdAt: "2026-10-27T09:00:00Z" }]);
  });
  expect(await panel.findByText("Keep this draft.", { selector: "p" })).toBeTruthy();
  expect(panel.getByText(/草稿仍保留/)).toBeTruthy();
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe("Keep this draft.");
  expect(panel.queryByRole("alert")).toBeNull();
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  expect(serverFns.listAnnualReturnCaseHistory).toHaveBeenCalledTimes(2);
  expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(1);
  expect(toast.success).not.toHaveBeenCalled();
  queryClient.clear();
});

it("keeps note writes blocked through failed recovery and background success while preserving edited drafts", async () => {
  const { queryClient } = await uncertainNote();
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "Revised follow-up" } });
  serverFns.listAnnualReturnCaseNotes.mockRejectedValueOnce(new Error("Read denied"));
  fireEvent.click(notePanel().getByRole("button", { name: "重新核對備註結果" }));
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
  await waitFor(() =>
    expect(
      (notePanel().getByRole("button", { name: "重新核對備註結果" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  await act(async () => {
    await queryClient.invalidateQueries({
      queryKey: annualReturnQueryKeys.notes(caseId),
      exact: true,
    });
  });
  expect(
    (notePanel().getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(
    "Revised follow-up",
  );
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  fireEvent.click(notePanel().getByRole("button", { name: "重新核對備註結果" }));
  await notePanel().findByText(/草稿仍保留/);
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  fireEvent.click(notePanel().getByRole("button", { name: "加入備註" }));
  await waitFor(() => expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(2));
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenLastCalledWith({
    data: { caseId, body: "Revised follow-up" },
  });
  await waitFor(() =>
    expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(""),
  );
  queryClient.clear();
});

it("admits one same-turn note submission and overrides configured automatic write retries", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 1, retryDelay: 0 } },
  });
  let reject!: (reason: Error) => void;
  serverFns.addAnnualReturnCaseNote.mockImplementation(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  renderDetail(undefined, client);
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "One note only" } });
  const button = screen.getByRole("button", { name: "加入備註" });
  act(() => {
    button.click();
    button.click();
  });
  await waitFor(() => expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1));
  serverFns.addAnnualReturnCaseNote.mockRejectedValue(new Error("Unknown result"));
  await act(async () => {
    reject(new Error("Response lost"));
  });
  await notePanel().findByRole("button", { name: "重新核對備註結果" });
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  client.clear();
});

it("does not unlock note writes from query cancellation or cache changes while independent readback is pending", async () => {
  const { queryClient } = await uncertainNote();
  let finish!: (value: unknown) => void;
  serverFns.listAnnualReturnCaseNotes.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fireEvent.click(notePanel().getByRole("button", { name: "重新核對備註結果" }));
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
  await act(async () => {
    await queryClient.cancelQueries({ queryKey: annualReturnQueryKeys.notes(caseId), exact: true });
  });
  act(() => {
    queryClient.setQueryData(annualReturnQueryKeys.notes(caseId), []);
  });
  expect(
    (notePanel().getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(
    (notePanel().getByRole("button", { name: "重新核對備註結果" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  await act(async () => {
    finish([]);
  });
  await notePanel().findByText(/草稿仍保留/);
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  queryClient.clear();
});

it("does not mistake an older pending notes read for reconciliation after an uncertain create", async () => {
  let reject!: (reason: Error) => void;
  serverFns.addAnnualReturnCaseNote.mockImplementationOnce(
    () =>
      new Promise((_, fail) => {
        reject = fail;
      }),
  );
  const { queryClient } = renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "Pending note" } });
  fireEvent.click(screen.getByRole("button", { name: "加入備註" }));
  await waitFor(() => expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1));
  let finishOld!: (value: unknown) => void;
  serverFns.listAnnualReturnCaseNotes
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve;
        }),
    )
    .mockRejectedValueOnce(new Error("Fresh read denied"));
  act(() => {
    void queryClient.invalidateQueries({
      queryKey: annualReturnQueryKeys.notes(caseId),
      exact: true,
    });
  });
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
  await act(async () => {
    reject(new Error("Unknown result"));
  });
  fireEvent.click(await notePanel().findByRole("button", { name: "重新核對備註結果" }));
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(3));
  await act(async () => {
    finishOld([]);
  });
  await waitFor(() =>
    expect(
      (notePanel().getByRole("button", { name: "重新核對備註結果" }) as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  expect(
    (notePanel().getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  queryClient.clear();
});

it.each([null, undefined])(
  "keeps the note draft blocked on unavailable readback: %s",
  async (data) => {
    await uncertainNote();
    serverFns.listAnnualReturnCaseNotes.mockResolvedValueOnce(data);
    fireEvent.click(notePanel().getByRole("button", { name: "重新核對備註結果" }));
    await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        (notePanel().getByRole("button", { name: "重新核對備註結果" }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
    expect(
      (notePanel().getByRole("button", { name: "加入備註" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(
      "Keep this draft.",
    );
    expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  },
);

it("keeps a newer draft typed during a successful pending submission", async () => {
  let finish!: (value: unknown) => void;
  serverFns.addAnnualReturnCaseNote.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  renderDetail();
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "Submitted draft" } });
  fireEvent.click(screen.getByRole("button", { name: "加入備註" }));
  await waitFor(() => expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1));
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "New unsaved draft" } });
  await act(async () => {
    finish({});
  });
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(
    "New unsaved draft",
  );
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenLastCalledWith({
    data: { caseId, body: "Submitted draft" },
  });
});

it("isolates note uncertainty and late recovery from a newly opened case draft", async () => {
  const { queryClient, rerender } = await uncertainNote();
  let finishOld!: (value: unknown) => void;
  serverFns.listAnnualReturnCaseNotes.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishOld = resolve;
      }),
  );
  fireEvent.click(notePanel().getByRole("button", { name: "重新核對備註結果" }));
  await waitFor(() => expect(serverFns.listAnnualReturnCaseNotes).toHaveBeenCalledTimes(2));
  const newCaseId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  serverFns.getAnnualReturnCase.mockResolvedValue({ ...caseItem, id: newCaseId });
  rerender(
    <QueryClientProvider client={queryClient}>
      <ProductionAnnualReturnCaseDetail caseId={newCaseId} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe("");
  fireEvent.change(screen.getByLabelText("案件備註"), { target: { value: "New case draft" } });
  await act(async () => {
    finishOld([]);
  });
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe("New case draft");
  expect(notePanel().queryByRole("button", { name: "重新核對備註結果" })).toBeNull();
  expect(serverFns.addAnnualReturnCaseNote).toHaveBeenCalledTimes(1);
  queryClient.clear();
});

async function failReadinessCommand(kind: "checklist" | "status" | "packet", client?: QueryClient) {
  if (kind === "checklist")
    serverFns.updateAnnualReturnChecklistItem.mockRejectedValue(new Error("lost response"));
  else serverFns.updateAnnualReturnStatus.mockRejectedValue(new Error("lost response"));
  if (kind === "packet")
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      currentStatus: "Payment received",
    });
  renderDetail(undefined, client);
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  if (kind === "status") {
    fireEvent.change(screen.getByLabelText("案件狀態"), {
      target: { value: "Client reminder sent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
  } else
    fireEvent.click(
      screen.getByRole("button", { name: kind === "checklist" ? "標記為缺少" : "準備交件套件" }),
    );
  return screen.findByRole("button", { name: "重新核對案件結果" });
}

it.each(["checklist", "status", "packet"] as const)(
  "reconciles uncertain %s with a fresh case read and no write replay",
  async (kind) => {
    const retry = await failReadinessCommand(kind);
    expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
    expect(screen.queryByRole("button", { name: "分配" })).toBeNull();
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      readiness: { ...caseItem.readiness!, sourceVersion: "c".repeat(32) },
      checklist: [{ ...caseItem.checklist[0], status: "Missing", documentId: null }],
    });
    fireEvent.click(retry);
    await screen.findByRole("button", { name: "標記為已收到" });
    expect(serverFns.getAnnualReturnCase).toHaveBeenLastCalledWith({ data: { id: caseId } });
    expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(
      kind === "checklist" ? 1 : 0,
    );
    expect(serverFns.updateAnnualReturnStatus).toHaveBeenCalledTimes(kind === "checklist" ? 0 : 1);
    serverFns.updateAnnualReturnStatus.mockResolvedValue(caseItem);
    fireEvent.change(screen.getByLabelText("案件狀態"), {
      target: { value: "Client reminder sent" },
    });
    fireEvent.click(screen.getByRole("button", { name: "更新" }));
    await waitFor(() =>
      expect(serverFns.updateAnnualReturnStatus).toHaveBeenLastCalledWith({
        data: { caseId, nextStatus: "Client reminder sent", expectedVersion: "c".repeat(32) },
      }),
    );
  },
);

it.each([null, { ...caseItem, id: ownerId }, { ...caseItem, readiness: null }])(
  "keeps unavailable readiness readback blocked: %j",
  async (fresh) => {
    const retry = await failReadinessCommand("checklist");
    serverFns.getAnnualReturnCase.mockResolvedValue(fresh);
    fireEvent.click(retry);
    await screen.findByText("尚未核實案件結果。請稍後重新核對；沒有重試寫入。");
    expect(screen.queryByRole("button", { name: "標記為缺少" })).toBeNull();
    expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(1);
  },
);

it("deduplicates pending readback and ignores cache changes until the independent read succeeds", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const retry = await failReadinessCommand("status", client);
  let resolve!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    await client.cancelQueries();
    client.setQueryData(annualReturnQueryKeys.detail(caseId), caseItem);
  });
  expect(screen.queryByRole("button", { name: "更新" })).toBeNull();
  await act(async () => resolve({ ...caseItem, lockedAt: "2026-10-27T00:00:00Z" }));
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(screen.queryByRole("button", { name: "標記為缺少" })).toBeNull();
  expect(serverFns.updateAnnualReturnStatus).toHaveBeenCalledTimes(1);
});

it("keeps failed readback recoverable without replay", async () => {
  const retry = await failReadinessCommand("checklist");
  serverFns.getAnnualReturnCase.mockRejectedValueOnce(new Error("private read failure"));
  fireEvent.click(retry);
  await screen.findByText("尚未核實案件結果。請稍後重新核對；沒有重試寫入。");
  expect(screen.queryByText("private read failure")).toBeNull();
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(1);
});

it("does not publish a late reconciliation after leaving the case", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const retry = await failReadinessCommand("checklist", client);
  let resolve!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  fireEvent.click(retry);
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  cleanup();
  await act(async () => resolve({ ...caseItem, companyName: "Late response" }));
  expect(
    client.getQueryData<AnnualReturnCase>(annualReturnQueryKeys.detail(caseId))?.companyName,
  ).toBe(caseItem.companyName);
});

it("deduplicates same-turn checklist submissions and suppresses configured mutation retries", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 2, retryDelay: 0 } },
  });
  serverFns.updateAnnualReturnChecklistItem.mockRejectedValue(new Error("unknown"));
  renderDetail(undefined, client);
  const submit = await screen.findByRole("button", { name: "標記為缺少" });
  act(() => {
    submit.click();
    submit.click();
  });
  await screen.findByRole("button", { name: "重新核對案件結果" });
  expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(1);
});

it("waits for an already pending case command before allowing readback", async () => {
  let settleOwner!: (value: AnnualReturnCase) => void;
  serverFns.assignAnnualReturnCaseOwner.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settleOwner = resolve;
      }),
  );
  serverFns.updateAnnualReturnChecklistItem.mockRejectedValue(new Error("unknown"));
  renderDetail();
  await screen.findByLabelText("負責同事");
  fireEvent.click(screen.getByRole("button", { name: "分配" }));
  await waitFor(() => expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByRole("button", { name: "標記為缺少" }));
  const retry = await screen.findByRole("button", { name: "重新核對案件結果" });
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(retry);
  expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(1);
  await act(async () => settleOwner(caseItem));
  await waitFor(() => expect((retry as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(retry);
  await screen.findByRole("heading", { name: "Acme Company Limited" });
  expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledTimes(1);
});

async function failOwnerCommand(client?: QueryClient) {
  serverFns.assignAnnualReturnCaseOwner.mockRejectedValue(
    new Error("private unknown owner result"),
  );
  const rendered = renderDetail(undefined, client);
  const picker = await screen.findByLabelText("負責同事");
  await waitFor(() => expect(within(picker as HTMLElement).queryByText(/Calvin Ho/)).toBeTruthy());
  fireEvent.change(picker, { target: { value: nextOwnerId } });
  fireEvent.click(screen.getByRole("button", { name: "分配" }));
  await screen.findByRole("button", { name: "重新核對案件結果" });
  return rendered;
}

it.each([ownerId, nextOwnerId])(
  "restores the read-back owner %s after uncertainty without replaying assignment",
  async (freshOwner) => {
    await failOwnerCommand();
    expect(screen.queryByRole("button", { name: "分配" })).toBeNull();
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      ownerId: freshOwner,
      ownerName: "Fresh owner",
    });
    fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
    const picker = await screen.findByLabelText("負責同事");
    expect((picker as HTMLSelectElement).value).toBe(freshOwner);
    expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1);
    expect(serverFns.getAnnualReturnCase).toHaveBeenLastCalledWith({ data: { id: caseId } });
    serverFns.assignAnnualReturnCaseOwner.mockResolvedValue(caseItem);
    fireEvent.change(picker, { target: { value: ownerId } });
    fireEvent.click(screen.getByRole("button", { name: "分配" }));
    await waitFor(() => expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(2));
    expect(serverFns.assignAnnualReturnCaseOwner.mock.calls[1][0]).toEqual({
      data: { caseId, ownerId },
    });
  },
);

it.each([null, { ...caseItem, id: nextOwnerId }, { ...caseItem, ownerId: "unverified" }])(
  "keeps unavailable owner readback blocked: %j",
  async (fresh) => {
    await failOwnerCommand();
    serverFns.getAnnualReturnCase.mockResolvedValue(fresh);
    fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
    await screen.findByText("尚未核實案件結果。請稍後重新核對；沒有重試寫入。");
    expect(screen.queryByRole("button", { name: "分配" })).toBeNull();
    expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1);
  },
);

it("deduplicates owner submissions even with mutation retry defaults enabled", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 2, retryDelay: 0 } },
  });
  serverFns.assignAnnualReturnCaseOwner.mockRejectedValue(new Error("unknown"));
  renderDetail(undefined, client);
  await screen.findByLabelText("負責同事");
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "分配" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  const submit = screen.getByRole("button", { name: "分配" });
  act(() => {
    submit.click();
    submit.click();
  });
  await screen.findByRole("button", { name: "重新核對案件結果" });
  expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1);
});

it("keeps owner writes blocked during independent readback despite cache updates and cancellation", async () => {
  const { queryClient } = await failOwnerCommand();
  let resolve!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const retry = screen.getByRole("button", { name: "重新核對案件結果" });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  expect((retry as HTMLButtonElement).disabled).toBe(true);
  await act(async () => {
    await queryClient.cancelQueries();
    queryClient.setQueryData(annualReturnQueryKeys.detail(caseId), {
      ...caseItem,
      ownerId: nextOwnerId,
    });
  });
  expect(screen.queryByRole("button", { name: "分配" })).toBeNull();
  await act(async () => resolve({ ...caseItem, lockedAt: "2026-10-27T00:00:00Z" }));
  expect(await screen.findByText(caseItem.ownerName)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "分配" })).toBeNull();
  expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1);
});

it("retains note drafts and allows owner read retry after denial", async () => {
  serverFns.assignAnnualReturnCaseOwner.mockRejectedValue(new Error("unknown"));
  renderDetail();
  await screen.findByLabelText("負責同事");
  fireEvent.change(screen.getByLabelText("案件備註"), {
    target: { value: "Unsaved unrelated note" },
  });
  fireEvent.click(screen.getByRole("button", { name: "分配" }));
  const retry = await screen.findByRole("button", { name: "重新核對案件結果" });
  serverFns.getAnnualReturnCase.mockRejectedValueOnce(new Error("denied"));
  fireEvent.click(retry);
  await screen.findByText("尚未核實案件結果。請稍後重新核對；沒有重試寫入。");
  fireEvent.click(retry);
  await screen.findByLabelText("負責同事");
  expect((screen.getByLabelText("案件備註") as HTMLTextAreaElement).value).toBe(
    "Unsaved unrelated note",
  );
  expect(serverFns.assignAnnualReturnCaseOwner).toHaveBeenCalledTimes(1);
  expect(serverFns.addAnnualReturnCaseNote).not.toHaveBeenCalled();
});

it("discards owner recovery after leaving the keyed case lifetime", async () => {
  const { queryClient } = await failOwnerCommand();
  let resolve!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  cleanup();
  const before = queryClient.getQueryData(annualReturnQueryKeys.detail(caseId));
  await act(async () => resolve({ ...caseItem, ownerId: nextOwnerId }));
  expect(queryClient.getQueryData(annualReturnQueryKeys.detail(caseId))).toEqual(before);
});

async function failReceiptCommand(client?: QueryClient) {
  serverFns.updateAnnualReturnFilingProof.mockRejectedValue(
    new Error("private unknown receipt result"),
  );
  const rendered = renderDetail(undefined, client);
  await screen.findByLabelText("已核對回條文件");
  fireEvent.change(screen.getByLabelText("遞交編號"), { target: { value: "ATTEMPT-REF" } });
  await waitFor(() =>
    expect(
      within(screen.getByLabelText("已核對回條文件")).queryByText(/filing-receipt.pdf/),
    ).toBeTruthy(),
  );
  fireEvent.change(screen.getByLabelText("已核對回條文件"), { target: { value: receiptId } });
  fireEvent.click(screen.getByRole("button", { name: "接納回條" }));
  await screen.findByRole("button", { name: "重新核對案件結果" });
  return rendered;
}

it.each(["ATTEMPT-REF", "OTHER-ACCEPTED-REF"])(
  "restores read-back receipt %s without replay or replacement",
  async (filingReference) => {
    await failReceiptCommand();
    expect(screen.queryByRole("button", { name: "接納回條" })).toBeNull();
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      filingReference,
      confirmationDocumentId: receiptId,
    });
    fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
    const reference = await screen.findByLabelText("遞交編號");
    expect((reference as HTMLInputElement).value).toBe(filingReference);
    expect((reference as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByLabelText("已核對回條文件") as HTMLSelectElement).value).toBe(receiptId);
    expect((screen.getByRole("button", { name: "接納回條" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(1);
  },
);

it("retains the draft after empty receipt readback and submits only a new explicit action", async () => {
  await failReceiptCommand();
  fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
  const reference = await screen.findByLabelText("遞交編號");
  expect((reference as HTMLInputElement).value).toBe("ATTEMPT-REF");
  expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(1);
  serverFns.updateAnnualReturnFilingProof.mockResolvedValue({
    ...caseItem,
    filingReference: "NEW-REF",
    confirmationDocumentId: receiptId,
  });
  fireEvent.change(reference, { target: { value: "NEW-REF" } });
  await waitFor(() =>
    expect((screen.getByRole("button", { name: "接納回條" }) as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole("button", { name: "接納回條" }));
  await waitFor(() => expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(2));
  expect(serverFns.updateAnnualReturnFilingProof.mock.calls[1][0]).toEqual({
    data: { caseId, filingReference: "NEW-REF", confirmationDocumentId: receiptId },
  });
});

it.each([
  { filingReference: "REF", confirmationDocumentId: null },
  { filingReference: null, confirmationDocumentId: receiptId },
  { filingReference: "REF", confirmationDocumentId: "invalid" },
])("keeps incomplete receipt readback blocked: %j", async (pair) => {
  await failReceiptCommand();
  serverFns.getAnnualReturnCase.mockResolvedValue({ ...caseItem, ...pair });
  fireEvent.click(screen.getByRole("button", { name: "重新核對案件結果" }));
  await screen.findByText("尚未核實案件結果。請稍後重新核對；沒有重試寫入。");
  expect(screen.queryByRole("button", { name: "接納回條" })).toBeNull();
  expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(1);
});

it("deduplicates receipt submissions and suppresses configured mutation retries", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: 2, retryDelay: 0 } },
  });
  serverFns.updateAnnualReturnFilingProof.mockRejectedValue(new Error("unknown"));
  renderDetail(undefined, client);
  await screen.findByLabelText("已核對回條文件");
  fireEvent.change(screen.getByLabelText("遞交編號"), { target: { value: "REF" } });
  await waitFor(() =>
    expect(
      within(screen.getByLabelText("已核對回條文件")).queryByText(/filing-receipt.pdf/),
    ).toBeTruthy(),
  );
  fireEvent.change(screen.getByLabelText("已核對回條文件"), { target: { value: receiptId } });
  const submit = screen.getByRole("button", { name: "接納回條" });
  act(() => {
    submit.click();
    submit.click();
  });
  await screen.findByRole("button", { name: "重新核對案件結果" });
  expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(1);
});

it("keeps receipt recovery pending through cache changes and honors a fresh completed case", async () => {
  const { queryClient } = await failReceiptCommand();
  let resolve!: (value: AnnualReturnCase) => void;
  serverFns.getAnnualReturnCase.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const retry = screen.getByRole("button", { name: "重新核對案件結果" });
  act(() => {
    retry.click();
    retry.click();
  });
  await waitFor(() => expect(serverFns.getAnnualReturnCase).toHaveBeenCalledTimes(2));
  await act(async () => {
    await queryClient.cancelQueries();
    queryClient.setQueryData(annualReturnQueryKeys.detail(caseId), caseItem);
  });
  expect(screen.queryByRole("button", { name: "接納回條" })).toBeNull();
  await act(async () =>
    resolve({
      ...caseItem,
      currentStatus: "Completed",
      completedAt: "2026-10-27T00:00:00Z",
      filingReference: "SAVED",
      confirmationDocumentId: receiptId,
    }),
  );
  expect(await screen.findByText("遞交編號：SAVED")).toBeTruthy();
  for (const name of ["接納回條", "分配"])
    expect(screen.queryByRole("button", { name })).toBeNull();
  expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledTimes(1);
});

it("shows the immutable stored pair rather than an unsaved draft after background readback", async () => {
  const { queryClient } = renderDetail();
  await screen.findByLabelText("遞交編號");
  fireEvent.change(screen.getByLabelText("遞交編號"), { target: { value: "LOCAL-DRAFT" } });
  serverFns.getAnnualReturnCase.mockResolvedValue({
    ...caseItem,
    filingReference: "OTHER-STORED-REF",
    confirmationDocumentId: receiptId,
  });
  await act(async () => {
    await queryClient.refetchQueries({
      queryKey: annualReturnQueryKeys.detail(caseId),
      exact: true,
    });
  });
  await waitFor(() =>
    expect((screen.getByLabelText("遞交編號") as HTMLInputElement).value).toBe("OTHER-STORED-REF"),
  );
  expect((screen.getByLabelText("已核對回條文件") as HTMLSelectElement).value).toBe(receiptId);
  expect((screen.getByRole("button", { name: "接納回條" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(serverFns.updateAnnualReturnFilingProof).not.toHaveBeenCalled();
});

/**
 * The delivery ledger is the only place a staff member can see what happened to
 * an automated reminder after it was queued. These pull it through the real
 * server-fn mock surface, so a broken query key or an exception swallowed by the
 * component fails the test rather than rendering a blank section.
 */
describe("ProductionAnnualReturnCaseDetail guided next steps", () => {
  // The server allows this step from 已付款 only.
  it("does not offer to prepare a package that is already prepared", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      currentStatus: "Signature pending",
    });
    renderDetail();
    expect(await screen.findByText(/套件已準備/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "準備交件套件" })).toBeNull();
  });
  it("says which status comes before preparing the package", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      currentStatus: "Documents pending",
    });
    renderDetail();
    const prepare = await screen.findByRole("button", { name: "準備交件套件" });
    expect((prepare as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/案件狀態更新至「已付款」後/)).toBeTruthy();
  });
  // The server accepts nothing else, so any other choice could only be refused.
  it("offers only payment files as payment proof and only receipts as a filing receipt", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue(caseItem);
    const [example] = await documentServerFns.listDocuments();
    documentServerFns.listDocuments.mockResolvedValue(
      ["registry", "payment", "receipt"].map((category) => ({
        ...example,
        id: crypto.randomUUID(),
        category,
        fileName: `${category}-file.pdf`,
      })),
    );
    renderDetail();
    const receipt = await screen.findByLabelText("已核對回條文件");
    await within(receipt).findByText(/receipt-file/);
    expect(within(receipt).queryByText(/registry-file|payment-file/)).toBeNull();
  });
  it("keeps the inline checklist open until the required item is verified", async () => {
    const pendingCase: AnnualReturnCase = {
      ...caseItem,
      currentStatus: "Payment received",
      readiness: { ...caseItem.readiness!, readyToPrepare: false },
      checklist: [{ ...caseItem.checklist[0]!, status: "Missing" }],
    };
    let serverCase = pendingCase;
    serverFns.getAnnualReturnCase.mockImplementation(async () => structuredClone(serverCase));
    serverFns.updateAnnualReturnChecklistItem.mockImplementation(
      async ({
        data,
      }: {
        data: {
          itemId: string;
          status: "Missing" | "Received" | "Verified" | "Rejected";
        };
      }) => {
        serverCase = {
          ...serverCase,
          checklist: serverCase.checklist.map((item) =>
            item.id === data.itemId ? { ...item, status: data.status } : item,
          ),
        };
        return structuredClone(serverCase);
      },
    );

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    expect(screen.getByRole("button", { name: "標記為已收到" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));
    expect(screen.queryByRole("button", { name: "標記為已收到" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "標記為已收到（下一步）" }));

    await waitFor(() =>
      expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenCalledWith({
        data: {
          caseId,
          itemId: checklistItemId,
          status: "Received",
          documentId: checklistDocumentId,
        },
      }),
    );
    expect(await screen.findByRole("button", { name: "核對證明（下一步）" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "下一步操作" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "核對證明（下一步）" }));
    await waitFor(() =>
      expect(serverFns.updateAnnualReturnChecklistItem).toHaveBeenLastCalledWith({
        data: {
          caseId,
          itemId: checklistItemId,
          status: "Verified",
          documentId: checklistDocumentId,
        },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "下一步操作" })).toBeNull());
  });

  it("keeps one payment update control while the inline next step is open", async () => {
    const pendingPayment: AnnualReturnCase = {
      ...caseItem,
      currentStatus: "Payment received",
      readiness: { ...caseItem.readiness!, readyToPrepare: false },
      payment: { ...caseItem.payment!, status: "Payment pending" },
    };
    serverFns.getAnnualReturnCase.mockResolvedValue(pendingPayment);
    serverFns.updateAnnualReturnPayment.mockResolvedValue(pendingPayment);

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "付款" }));
    expect(screen.getByRole("button", { name: "更新付款" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));
    expect(screen.queryByRole("button", { name: "更新付款" })).toBeNull();
    expect(screen.getByText(/請使用上方.*下一步/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "確認付款更新" }));

    await waitFor(() =>
      expect(serverFns.updateAnnualReturnPayment).toHaveBeenCalledWith({
        data: { caseId, status: "Payment pending", paymentProofDocumentId: null },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "下一步操作" })).toBeNull());
    expect(screen.getByRole("button", { name: "更新付款" })).toBeTruthy();
  });

  it("offers receipt acceptance inline only once the case is marked Filed", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({
      ...caseItem,
      currentStatus: "Ready to file",
    });
    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    const readyStep = within(screen.getByRole("region", { name: "下一步" }));
    expect(readyStep.getByText("完成實際遞交並更新狀態")).toBeTruthy();
    expect(readyStep.queryByText("接納遞交回條")).toBeNull();
    expect(readyStep.queryByRole("button", { name: "處理下一步" })).toBeNull();
    cleanup();

    const filed: AnnualReturnCase = {
      ...caseItem,
      currentStatus: "Filed",
      readiness: { ...caseItem.readiness!, readyToPrepare: false },
    };
    serverFns.getAnnualReturnCase.mockResolvedValue(filed);
    serverFns.updateAnnualReturnFilingProof.mockResolvedValue({
      ...filed,
      filingReference: "NAR1-2026-001",
      confirmationDocumentId: receiptId,
    });
    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));

    expect(screen.queryByLabelText("遞交編號")).toBeNull();
    const reference = screen.getByLabelText("下一步遞交編號");
    fireEvent.change(reference, { target: { value: "NAR1-2026-001" } });
    const receiptPicker = screen.getByLabelText("下一步已核對回條文件");
    await waitFor(() =>
      expect(within(receiptPicker).queryByText(/filing-receipt\.pdf/)).toBeTruthy(),
    );
    fireEvent.change(receiptPicker, { target: { value: receiptId } });
    fireEvent.click(screen.getByRole("button", { name: "接納回條（下一步）" }));

    await waitFor(() =>
      expect(serverFns.updateAnnualReturnFilingProof).toHaveBeenCalledWith({
        data: {
          caseId,
          filingReference: "NAR1-2026-001",
          confirmationDocumentId: receiptId,
        },
      }),
    );
  });
});

describe("ProductionAnnualReturnCaseDetail delivery evidence", () => {
  const reminderOutboxId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

  function queuedEvent(overrides: Record<string, unknown> = {}) {
    return {
      eventType: "annual_return_reminder_queued",
      metadata: {
        outboxId: reminderOutboxId,
        milestone: "1_month",
        channel: "email",
        ...overrides,
      },
      createdAt: "2026-07-12T00:00:00.000Z",
    };
  }

  function acceptedEvent() {
    return {
      eventType: "annual_return_reminder_sent",
      metadata: {
        outboxId: reminderOutboxId,
        milestone: "1_month",
        channel: "email",
        providerMessageId: "wamid.evidence",
      },
      createdAt: "2026-07-12T00:05:00.000Z",
    };
  }

  it("shows an unresolved provider outcome instead of claiming the reminder was sent", async () => {
    serverFns.listAnnualReturnReminderEvidence.mockResolvedValue({
      remindersSent: 1,
      events: [
        queuedEvent(),
        {
          eventType: "annual_return_reminder_outcome_unknown",
          metadata: { outboxId: reminderOutboxId, milestone: "1_month", channel: "email" },
          createdAt: "2026-07-12T00:05:00.000Z",
        },
      ],
    });

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));

    expect(await screen.findByText(/送出結果未確定/)).toBeTruthy();
    expect(screen.queryByText(/供應商已接受/)).toBeNull();
  });

  it("cautions when several reminders are counted but only one has accepted evidence", async () => {
    serverFns.getAnnualReturnCase.mockResolvedValue({ ...caseItem, remindersSent: 3 });
    serverFns.listAnnualReturnReminderEvidence.mockResolvedValue({
      remindersSent: 3,
      events: [queuedEvent(), acceptedEvent()],
    });

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));

    expect(await screen.findByText(/供應商已接受/)).toBeTruthy();
    expect(screen.getByText(reminderOutboxId)).toBeTruthy();
    expect(screen.getByText("wamid.evidence")).toBeTruthy();
    expect(await screen.findByText(/未經供應商確認/)).toBeTruthy();
  });

  it("never infers that the client confirmed from an inbound message", async () => {
    serverFns.listAnnualReturnReminderEvidence.mockResolvedValue({
      remindersSent: 1,
      events: [
        queuedEvent(),
        acceptedEvent(),
        {
          eventType: "whatsapp_message_inbound",
          metadata: { body: "收到，明天回覆你" },
          createdAt: "2026-07-12T00:10:00.000Z",
        },
      ],
    });

    renderDetail();
    await screen.findByRole("heading", { name: "Acme Company Limited" });
    fireEvent.click(screen.getByRole("tab", { name: "提醒與記錄" }));

    expect(await screen.findByText(/供應商已接受/)).toBeTruthy();
    expect(screen.queryByText(/客戶.*(確認|收到)/)).toBeNull();
    expect(screen.queryByText(/已回覆/)).toBeNull();
  });
});

it("offers only the current status and the next one", async () => {
  renderDetail();
  const select = (await screen.findByLabelText("案件狀態")) as HTMLSelectElement;
  expect([...select.options].map((option) => option.value)).toEqual([
    "Upcoming",
    "Client reminder sent",
  ]);
});

it("keeps the case open and says why when the server refuses a command", async () => {
  serverFns.updateAnnualReturnStatus.mockRejectedValue(
    new Error("Cannot move from Documents pending to Client reminder sent."),
  );
  renderDetail();
  fireEvent.change(await screen.findByLabelText("案件狀態"), {
    target: { value: "Client reminder sent" },
  });
  const reads = serverFns.getAnnualReturnCase.mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: "更新" }));

  expect(await screen.findByText(/未能直接轉到所選狀態/)).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Acme Company Limited" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "重新核對案件結果" })).toBeNull();
  // The refusal usually means the page is out of date, so it reads again.
  await waitFor(() =>
    expect(serverFns.getAnnualReturnCase.mock.calls.length).toBeGreaterThan(reads),
  );
});
