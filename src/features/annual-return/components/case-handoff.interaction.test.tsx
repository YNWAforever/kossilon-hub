// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { CaseHandoff } from "./case-handoff";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  command: vi.fn(),
  export: vi.fn(),
  documents: vi.fn(),
}));
vi.mock("../handoff-server-fns", () => ({
  getCaseHandoffs: mocks.get,
  runHandoffCommand: mocks.command,
  exportApprovedHandoff: mocks.export,
}));
vi.mock("../server-fns", () => ({ listAssignableStaff: vi.fn(async () => []) }));
vi.mock("@/features/documents/server-fns", () => ({
  listDocumentPage: async (input: unknown) => ({
    documents: await mocks.documents(input),
    nextCursor: null,
  }),
}));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
describe("human package approval and manual submission UI", () => {
  it("accepts second-precision actual submission within the approval minute", async () => {
    mocks.get.mockResolvedValue({
      preview: {
        readyForApproval: true,
        sourceVersion: "v1",
        manifestSha256: "a".repeat(64),
        blockers: [],
      },
      handoffs: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          manifestSha256: "a".repeat(64),
          status: "prepared",
          deliveryFact: "exported",
          exportedAt: "2026-10-02T03:45:10Z",
          createdAt: "2026-10-02T03:45:05Z",
        },
      ],
      returns: [],
      connectorConfigured: false,
    });
    mocks.documents.mockResolvedValue([]);
    mocks.command.mockResolvedValue({});
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          })
        }
      >
        <CaseHandoff caseId="11111111-1111-4111-8111-111111111111" locked={false} />
      </QueryClientProvider>,
    );
    const time = await screen.findByLabelText("實際提交時間");
    expect((time as HTMLInputElement).step).toBe("1");
    fireEvent.change(time, { target: { value: "2026-10-02T11:45:30" } });
    fireEvent.change(screen.getByLabelText("人工提交參考"), {
      target: { value: "Synthetic within-minute" },
    });
    fireEvent.change(screen.getByLabelText("操作說明"), {
      target: { value: "No actual external submission claimed" },
    });
    fireEvent.click(screen.getByRole("button", { name: "記錄人工提交（無系統收據）" }));
    await waitFor(() =>
      expect(mocks.command).toHaveBeenCalledWith({
        data: expect.objectContaining({
          command: "manual_submission",
          occurredAt: new Date("2026-10-02T11:45:30").toISOString(),
        }),
      }),
    );
  });
  it("requires current manifest confirmation and keeps empty manual records distinct from connector health", async () => {
    mocks.get.mockResolvedValue({
      preview: {
        readyForApproval: true,
        sourceVersion: "v1",
        manifestSha256: "a".repeat(64),
        blockers: [],
      },
      handoffs: [],
      returns: [],
      connectorConfigured: false,
    });
    mocks.documents.mockResolvedValue([]);
    mocks.command.mockResolvedValue({ id: "package" });
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
          })
        }
      >
        <CaseHandoff caseId="11111111-1111-4111-8111-111111111111" locked={false} />
      </QueryClientProvider>,
    );
    const button = await screen.findByRole("button", { name: "批准當前套件" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/未配置外部交件連接器/)).toBeTruthy();
    expect(screen.getByText(/未有人工交件或回件紀錄/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /已核對當前文件/ }));
    fireEvent.click(button);
    await waitFor(() =>
      expect(mocks.command).toHaveBeenCalledWith({
        data: {
          command: "approve",
          caseId: "11111111-1111-4111-8111-111111111111",
          expectedVersion: "v1",
          manifestSha256: "a".repeat(64),
        },
      }),
    );
    expect(mocks.export).not.toHaveBeenCalled();
  });
});

describe("package records", () => {
  const prepared = {
    preview: {
      readyForApproval: false,
      sourceVersion: "v1",
      manifestSha256: "a".repeat(64),
      blockers: [{ code: "closed", stage: "approval", message: "closed", action: "/" }],
    },
    handoffs: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        manifestSha256: "a".repeat(64),
        status: "prepared",
        deliveryFact: "exported",
        exportedAt: "2026-10-02T03:45:10Z",
        createdAt: "2026-10-02T03:45:05Z",
      },
    ],
    returns: [],
    connectorConfigured: false,
  };
  const show = (locked: boolean) =>
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CaseHandoff caseId="11111111-1111-4111-8111-111111111111" locked={locked} />
      </QueryClientProvider>,
    );

  it("shows a closed case's packages without any form or outstanding warning", async () => {
    mocks.get.mockResolvedValue(prepared);
    show(true);
    expect(await screen.findByLabelText("交件套件")).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryAllByRole("textbox")).toEqual([]);
    expect(screen.queryByText(/未能批准/)).toBeNull();
  });

  it("tells a withdrawn package apart from the current one", async () => {
    mocks.get.mockResolvedValue({
      ...prepared,
      handoffs: [{ ...prepared.handoffs[0], status: "cancelled", deliveryFact: "prepared" }],
    });
    show(true);
    const picker = await screen.findByLabelText("交件套件");
    expect(picker.textContent).toMatch(/^已撤回/);
    expect(screen.queryByText("已批准套件，未提交")).toBeNull();
  });

  it("reloads the package after a refused command so the next attempt can succeed", async () => {
    mocks.documents.mockResolvedValue([]);
    mocks.get.mockResolvedValue(prepared);
    mocks.command.mockRejectedValue(new Error("Approval version changed; refresh preview."));
    show(false);
    fireEvent.change(await screen.findByLabelText("撤回未提交套件原因"), {
      target: { value: "reason" },
    });
    fireEvent.click(screen.getByRole("button", { name: "撤回此批准，重新覆核" }));
    await waitFor(() => expect(mocks.get).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("alert").textContent).toContain("已重新載入套件");
  });

  it("fills in the package's own manifest number instead of asking staff to type 64 characters", async () => {
    mocks.documents.mockResolvedValue([]);
    mocks.get.mockResolvedValue({
      ...prepared,
      handoffs: [
        {
          ...prepared.handoffs[0],
          status: "submitted",
          manualRecordedAt: "2026-10-02T04:00:00Z",
          manualOccurredAt: "2026-10-02T03:59:00Z",
        },
      ],
    });
    show(false);
    fireEvent.click(await screen.findByRole("button", { name: "使用此套件的清單編號" }));
    expect((screen.getByLabelText(/回件指向的清單 SHA256/) as HTMLInputElement).value).toBe(
      "a".repeat(64),
    );
  });
});

describe("approval blockers", () => {
  it("summarises what blocks approval and points at the full list instead of repeating it", async () => {
    mocks.get.mockResolvedValue({
      preview: {
        readyForApproval: false,
        sourceVersion: "v1",
        manifestSha256: null,
        blockers: [
          { code: "a", stage: "prepare", message: "CDD 尚欠可用文件。", action: "/documents" },
          { code: "b", stage: "approval", message: "套件未批准。", action: "/x" },
          { code: "c", stage: "transmit", message: "外部交件未驗證。", action: "/x" },
        ],
      },
      handoffs: [],
      returns: [],
      connectorConfigured: false,
    });
    mocks.documents.mockResolvedValue([]);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CaseHandoff caseId="11111111-1111-4111-8111-111111111111" locked={false} />
      </QueryClientProvider>,
    );

    expect(await screen.findByText(/尚有 2 項事項須先處理/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "查看交件阻礙事項" }).getAttribute("href")).toBe(
      "#case-blockers",
    );
    expect(screen.queryByText("CDD 尚欠可用文件。")).toBeNull();
  });
});

describe("handoff record display", () => {
  const approver = "33333333-3333-4333-8333-333333333333";
  const operator = "44444444-4444-4444-8444-444444444444";
  const renderPanel = () =>
    render(
      <QueryClientProvider client={new QueryClient()}>
        <CaseHandoff caseId="11111111-1111-4111-8111-111111111111" locked={false} />
      </QueryClientProvider>,
    );

  it("shows staff names and Hong Kong times, never user ids or ISO stamps", async () => {
    mocks.get.mockResolvedValue({
      preview: {
        readyForApproval: true,
        sourceVersion: "v1",
        manifestSha256: "a".repeat(64),
        blockers: [],
      },
      handoffs: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          manifestSha256: "a".repeat(64),
          status: "transmitted",
          deliveryFact: "manual_recorded",
          approvedBy: approver,
          approvedByName: "陳大文",
          createdAt: "2026-10-02T03:45:05.000Z",
          exportedAt: "2026-10-02T03:45:10.000Z",
          manualRecordedAt: "2026-10-02T04:00:00.000Z",
          manualRecordedBy: operator,
          manualRecordedByName: null,
          manualOccurredAt: "2026-10-02T03:50:00.000Z",
          manualReference: "REF-1",
          manualNote: "已上載",
        },
      ],
      returns: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          handoffId: "22222222-2222-4222-8222-222222222222",
          outcome: "rejected",
          source: "manual",
          returnedManifestSha256: null,
          reference: "R-1",
          detail: "補件",
          reconciledAt: "2026-10-03T01:00:00.000Z",
          reconciliationNote: "已核對",
          receivedAt: "2026-10-03T00:00:00.000Z",
        },
      ],
      connectorConfigured: false,
    });
    mocks.documents.mockResolvedValue([]);
    const { container } = renderPanel();

    expect(await screen.findByText(/批准人：陳大文/)).toBeTruthy();
    expect(screen.getByText(/核准清單：/)).toBeTruthy();
    expect(screen.getByText(/人工操作員：未知同事/)).toBeTruthy();
    expect(screen.getByText(/操作時間：2026年10月2日 11:50/)).toBeTruthy();
    expect(screen.getByText(/已人手核對：2026年10月3日 09:00/)).toBeTruthy();
    const text = container.textContent ?? "";
    expect(text).not.toContain(approver);
    expect(text).not.toContain(operator);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(text).not.toContain("批准 manifest");
  });

  it("shows a Chinese message when the record cannot load", async () => {
    mocks.get.mockRejectedValue(new Error("Annual return case not found."));
    renderPanel();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("無法載入交件紀錄");
    expect(alert.textContent).not.toContain("not found");
  });
});
