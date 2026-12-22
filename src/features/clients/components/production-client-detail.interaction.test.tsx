// @vitest-environment jsdom
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import type { ClientAssignmentOptions, ClientDetail } from "../types";
import { ProductionClientDetail } from "./production-client-detail";

const serverFns = vi.hoisted(() => ({
  getClient: vi.fn(),
  listClientAssignmentOptions: vi.fn(),
  removeClientContact: vi.fn(),
  ceaseClientOfficer: vi.fn(),
  ceaseClientShareholding: vi.fn(),
  ceaseClientController: vi.fn(),
  companyWork: vi.fn(),
  documents: vi.fn(),
  download: vi.fn(),
}));
vi.mock("../company-work-server-fns", () => ({ listCompanyWorkPage: serverFns.companyWork }));
vi.mock("@/features/documents/server-fns", () => ({
  listDocumentPage: serverFns.documents,
  downloadDocumentSlice: serverFns.download,
}));
// This child section has its own server read; keep the parent component test
// entirely local rather than invoking an unbound server/DB context.
vi.mock("@/features/service-subscriptions/server-fns", () => ({
  listServiceSubscriptions: async () => [],
  addServiceSubscription: vi.fn(),
  cancelServiceSubscription: vi.fn(),
  renewServiceSubscription: vi.fn(),
}));

vi.mock("../server-fns", () => ({
  getClient: serverFns.getClient,
  listClientAssignmentOptions: serverFns.listClientAssignmentOptions,
  removeClientContact: serverFns.removeClientContact,
  ceaseClientOfficer: serverFns.ceaseClientOfficer,
  ceaseClientShareholding: serverFns.ceaseClientShareholding,
  ceaseClientController: serverFns.ceaseClientController,
}));
vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  Link: ({ children, "aria-label": ariaLabel }: { children: ReactNode; "aria-label"?: string }) => (
    <a href="/clients" aria-label={ariaLabel}>
      {children}
    </a>
  ),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const clientId = "11111111-1111-4111-8111-111111111111";

function makeClient(overrides: Partial<ClientDetail> = {}): ClientDetail {
  return {
    id: clientId,
    companyName: "Acme Company Limited",
    crNumber: "CR1234567",
    brNumber: "BR7654321",
    status: "active",
    ownerId: "22222222-2222-4222-8222-222222222222",
    ownerName: "Ada Chan",
    ownerInitials: "AC",
    teamId: "33333333-3333-4333-8333-333333333333",
    teamName: "Team Alpha",
    arDueDate: "2026-09-11",
    paymentStatus: "Payment pending",
    invoiceAmount: 3000,
    incorporationDate: "2020-01-15",
    annualReturnBasisDate: "2020-01-15",
    registeredOffice: "1 Harbour Road, Hong Kong",
    companySecretary: "Kossilon Secretaries Ltd",
    contacts: [],
    timeline: [],
    annualReturnHistory: [],
    documents: [],
    officers: [],
    shareholdings: [],
    significantControllers: [],
    inspectionRequests: [],
    ...overrides,
  };
}

function makeOptions(): ClientAssignmentOptions {
  return {
    owners: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        name: "Ada Chan",
        teamId: "33333333-3333-4333-8333-333333333333",
      },
    ],
    teams: [{ id: "33333333-3333-4333-8333-333333333333", name: "Team Alpha" }],
  };
}

function renderDetail(returnTo?: string) {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ProductionClientDetail clientId={clientId} returnTo={returnTo} />
    </QueryClientProvider>,
  );
}

describe("production client detail", () => {
  beforeEach(() => {
    serverFns.getClient.mockReset();
    serverFns.listClientAssignmentOptions.mockReset();
    serverFns.removeClientContact.mockReset();
    serverFns.ceaseClientOfficer.mockReset();
    serverFns.ceaseClientShareholding.mockReset();
    serverFns.ceaseClientController.mockReset();
    serverFns.listClientAssignmentOptions.mockResolvedValue(makeOptions());
    serverFns.companyWork
      .mockReset()
      .mockResolvedValue({ items: [], total: 0, unfinished: 0, nextCursor: null });
    serverFns.documents.mockReset().mockResolvedValue({ documents: [], nextCursor: null });
    serverFns.download.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    window.history.replaceState(null, "", "/");
  });

  it("renders the company overview once the query resolves", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    renderDetail();

    expect(await screen.findByText("Acme Company Limited")).toBeTruthy();
    expect(screen.getByText("1 Harbour Road, Hong Kong")).toBeTruthy();
  });

  it("shows dates the way the rest of the app does", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    renderDetail();
    expect((await screen.findAllByText("2020年1月15日")).length).toBe(2);
  });

  it("does not tick off work a new client has never had", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    renderDetail();
    expect(await screen.findByText("尚未開立案件")).toBeTruthy();
    expect(screen.queryByText("目前沒有待處理工作")).toBeNull();
  });

  it("returns to the validated client list filters and cursor", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    const returnTo = "/clients?q=Acme&status=active&cursor=preserved";
    renderDetail(returnTo);
    expect((await screen.findByRole("link", { name: "返回客戶清單" })).getAttribute("href")).toBe(
      returnTo,
    );
  });

  it("returns to the exact Today action-home view from a company link", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    const returnTo = "/today?view=chaseToday&q=Acme";
    renderDetail(returnTo);
    expect((await screen.findByRole("link", { name: "返回主頁" })).getAttribute("href")).toBe(
      returnTo,
    );
  });

  it("falls back to the client list for an unsafe return destination", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    renderDetail("https://untrusted.example/clients");
    expect((await screen.findByRole("link", { name: "返回客戶清單" })).getAttribute("href")).toBe(
      "/clients",
    );
  });

  it("shows a not-found state when the client does not exist", async () => {
    serverFns.getClient.mockResolvedValue(null);
    renderDetail();

    expect(await screen.findByText("找不到客戶")).toBeTruthy();
  });

  it("shows a fixed message on failure and never the raw server error", async () => {
    serverFns.getClient.mockRejectedValue(new Error("connect ECONNREFUSED 10.0.0.4:5432"));
    renderDetail();

    const alert = await screen.findByRole("alert");

    expect(alert.textContent).toContain("客戶資料暫時無法載入");
    expect(alert.textContent).not.toContain("ECONNREFUSED");
  });

  it("retries a failed load and shows the client once it arrives", async () => {
    serverFns.getClient.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(makeClient());
    renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: "重試" }));

    expect(await screen.findByText("Acme Company Limited")).toBeTruthy();
  });

  it("treats a malformed link as not found without asking the server", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProductionClientDetail clientId="not-a-client" />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { name: "找不到客戶" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回客戶清單" })).toBeTruthy();
    expect(serverFns.getClient).not.toHaveBeenCalled();
  });

  it("asks before removing a contact, then removes it", async () => {
    serverFns.getClient.mockResolvedValue(
      makeClient({
        contacts: [
          {
            id: "66666666-6666-4666-8666-666666666666",
            companyId: clientId,
            name: "Ivy Wong",
            role: "Director",
            email: "ivy@example.com",
            phone: null,
            isPrimary: true,
          },
        ],
      }),
    );
    serverFns.removeClientContact.mockResolvedValue(undefined);
    renderDetail();

    await screen.findByText("Ivy Wong");
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    expect(serverFns.removeClientContact).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認移除" }));

    await waitFor(() =>
      expect(serverFns.removeClientContact).toHaveBeenCalledWith({
        data: { companyId: clientId, contactId: "66666666-6666-4666-8666-666666666666" },
      }),
    );
  });

  it("shows a fixed error toast and never the raw server error when contact removal fails", async () => {
    serverFns.getClient.mockResolvedValue(
      makeClient({
        contacts: [
          {
            id: "66666666-6666-4666-8666-666666666666",
            companyId: clientId,
            name: "Ivy Wong",
            role: "Director",
            email: "ivy@example.com",
            phone: null,
            isPrimary: true,
          },
        ],
      }),
    );
    serverFns.removeClientContact.mockRejectedValue(
      new Error("connect ECONNREFUSED 10.0.0.4:5432"),
    );
    renderDetail();

    await screen.findByText("Ivy Wong");
    fireEvent.click(screen.getByRole("button", { name: "移除" }));
    expect(serverFns.removeClientContact).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認移除" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));

    const [message] = vi.mocked(toast.error).mock.calls[0];
    expect(message).not.toContain("ECONNREFUSED");
    expect(message).toBe("未能移除聯絡人，請再試一次。");
    // The contact remains, since the removal failed.
    expect(screen.getByText("Ivy Wong")).toBeTruthy();
  });

  it("links each annual-return history row to its case", async () => {
    serverFns.getClient.mockResolvedValue(
      makeClient({
        annualReturnHistory: [
          {
            id: "77777777-7777-4777-8777-777777777777",
            returnYear: 2026,
            madeUpDate: "2026-01-15",
            filingDueDate: "2026-02-26",
            currentStatus: "Upcoming",
          },
        ],
      }),
    );
    renderDetail();

    expect(await screen.findByText("Acme Company Limited")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "歷史" }));
    expect(await screen.findByText("申報年度 2026")).toBeTruthy();
    expect(screen.queryByText("Upcoming")).toBeNull();
    expect(screen.getByRole("link", { name: "開啟案件" })).toBeTruthy();
  });

  it("shows a status message when assignment options fail to load, and Edit stays hidden", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    serverFns.listClientAssignmentOptions.mockRejectedValue(new Error("boom"));
    renderDetail();

    await screen.findByText("Acme Company Limited");
    const status = await screen.findByRole("status");
    expect(status.textContent).toMatch(/選項暫時無法載入/);
    expect(screen.queryByRole("button", { name: "編輯客戶" })).toBeNull();
  });

  it("renders officers and shareholdings, and ceases an officer on click", async () => {
    serverFns.getClient.mockResolvedValue(
      makeClient({
        officers: [
          {
            id: "officer-1",
            companyId: clientId,
            officerType: "secretary",
            name: "Wong Corporate Secretaries Ltd",
            identificationType: null,
            identificationNumber: null,
            address: null,
            appointmentDate: "2020-01-15",
            cessationDate: null,
          },
        ],
        shareholdings: [
          {
            id: "shareholding-1",
            companyId: clientId,
            shareholderName: "Jane Shareholder",
            shareholderAddress: null,
            shareClass: "Ordinary",
            numberOfShares: 100,
            allotmentDate: "2020-01-15",
            cessationDate: null,
          },
        ],
      }),
    );
    serverFns.ceaseClientOfficer.mockResolvedValue({});
    renderDetail();

    await screen.findByText("Wong Corporate Secretaries Ltd");
    expect(screen.getByText("Jane Shareholder")).toBeTruthy();

    // Both the officer and shareholding rows render a "Cease" button (neither is ceased);
    // the officer section is listed first in the JSX, so index [0] is the officer's button.
    fireEvent.click(screen.getAllByRole("button", { name: "終止" })[0]);
    expect(serverFns.ceaseClientOfficer).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog").textContent).toContain("Wong Corporate Secretaries Ltd");

    // The register needs the day it happened, not the day somebody typed it in.
    const date = screen.getByLabelText("終止日期") as HTMLInputElement;
    expect(date.min).toBe("2020-01-15");
    expect(date.max).toBe(date.value);
    fireEvent.change(date, { target: { value: "2026-03-31" } });
    fireEvent.click(screen.getByRole("button", { name: "確認終止" }));

    await waitFor(() =>
      expect(serverFns.ceaseClientOfficer).toHaveBeenCalledWith({
        data: { companyId: clientId, officerId: "officer-1", cessationDate: "2026-03-31" },
      }),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("已終止任職。"));
  });

  it("renders significant controllers and inspection requests, and ceases a controller on click", async () => {
    serverFns.getClient.mockResolvedValue(
      makeClient({
        significantControllers: [
          {
            id: "controller-1",
            companyId: clientId,
            controllerName: "Jane Controller",
            identificationType: null,
            identificationNumber: null,
            address: null,
            controlBases: ["shares_over_25pct"],
            registeredDate: "2020-01-15",
            cessationDate: null,
            registerUpdateDueDate: null,
          },
        ],
        inspectionRequests: [
          {
            id: "request-1",
            companyId: clientId,
            requesterName: "Officer Lee",
            requesterAuthority: "Companies Registry",
            requestDate: "2026-01-15",
            resolutionNote: null,
            resolvedAt: null,
          },
        ],
      }),
    );
    serverFns.ceaseClientController.mockResolvedValue({});
    renderDetail();

    await screen.findByText("Jane Controller");
    expect(screen.getByText("Officer Lee")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "終止" }));
    expect(serverFns.ceaseClientController).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認終止" }));

    await waitFor(() =>
      expect(serverFns.ceaseClientController).toHaveBeenCalledWith({
        data: expect.objectContaining({ companyId: clientId, controllerId: "controller-1" }),
      }),
    );
  });

  it("shows unfinished work and scoped case links for all three businesses", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    serverFns.companyWork.mockResolvedValue({
      total: 3,
      unfinished: 2,
      nextCursor: null,
      items: [
        {
          id: "ar-case",
          kind: "annual_return",
          title: "2026",
          status: "Documents pending",
          active: true,
        },
        {
          id: "inc-case",
          kind: "incorporation",
          title: "Acme intake",
          status: "Completed",
          active: false,
        },
        {
          id: "change-case",
          kind: "corporate_change",
          title: "name_change",
          status: "Requested",
          active: true,
        },
      ],
    });
    renderDetail();
    await screen.findByText("Acme Company Limited");
    fireEvent.click(screen.getByRole("tab", { name: "周年申報" }));
    expect(await screen.findByText("未完成案件：2")).toBeTruthy();
    expect(screen.getByRole("link", { name: "開啟周年申報案件 2026" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "公司變更" }));
    expect(await screen.findByRole("link", { name: "開啟公司註冊案件 Acme intake" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "開啟公司變更案件 更改公司名稱" })).toBeTruthy();
  });

  it("keeps unsafe metadata visible with a reason and offers safe version-bound file actions", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    const safe = {
      id: "safe-document",
      caseId: "case-a",
      fileName: "safe-proof.pdf",
      category: "payment",
      currentVersionId: "version-a",
      uploadStatus: "available",
      scanVerdictSource: "provider",
      availability: "available",
      reviewStatus: "pending",
    };
    serverFns.documents.mockResolvedValue({
      documents: [
        safe,
        {
          ...safe,
          id: "legacy",
          fileName: "legacy.pdf",
          currentVersionId: null,
          availability: "metadata_only",
        },
      ],
      nextCursor: null,
    });
    renderDetail();
    await screen.findByText("Acme Company Limited");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(await screen.findByRole("button", { name: "預覽 safe-proof.pdf" })).toBeTruthy();
    expect(screen.getByText("legacy.pdf")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "預覽 legacy.pdf" })).toBeNull();
    expect(screen.getByText(/欠缺當前版本或完整上載來源/)).toBeTruthy();
  });

  it("binds preview and failed download to the displayed version and retains its case link", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    const createObjectURL = vi.fn(() => "blob:synthetic-preview");
    vi.stubGlobal(
      "URL",
      Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL: vi.fn() }),
    );
    serverFns.documents.mockResolvedValue({
      documents: [
        {
          id: "safe-document",
          caseId: "case-a",
          fileName: "safe-proof.pdf",
          currentVersionId: "version-a",
          uploadStatus: "available",
          scanVerdictSource: "provider",
          availability: "available",
          reviewStatus: "pending",
        },
      ],
      nextCursor: null,
    });
    serverFns.download
      .mockResolvedValueOnce({
        versionId: "version-a",
        fileName: "proof.pdf",
        contentType: "application/pdf",
        sizeBytes: 4,
        checksum: "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a",
        sliceIndex: 0,
        sliceCount: 1,
        bodyBase64: "AQIDBA==",
      })
      .mockRejectedValueOnce(new Error("Document version changed; reload the current proof."));
    renderDetail();
    await screen.findByText("Acme Company Limited");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    fireEvent.click(await screen.findByRole("button", { name: "預覽 safe-proof.pdf" }));
    expect(await screen.findByTitle("文件預覽 safe-proof.pdf")).toBeTruthy();
    expect(serverFns.download).toHaveBeenCalledWith({
      data: { documentId: "safe-document", sliceIndex: 0, expectedVersionId: "version-a" },
    });
    expect(screen.getByRole("link", { name: "開啟文件所屬案件" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "下載 safe-proof.pdf" }));
    expect(await screen.findByText("下載未能完成或版本已更新，請重新載入文件。")).toBeTruthy();
    expect(serverFns.download).toHaveBeenLastCalledWith({
      data: { documentId: "safe-document", sliceIndex: 0, expectedVersionId: "version-a" },
    });
  });

  it("separates failed work and document reads from empty results", async () => {
    serverFns.getClient.mockResolvedValue(makeClient());
    serverFns.companyWork.mockRejectedValue(new Error("synthetic unavailable"));
    serverFns.documents.mockRejectedValue(new Error("synthetic unavailable"));
    renderDetail();
    await screen.findByText("Acme Company Limited");
    fireEvent.click(screen.getByRole("tab", { name: "周年申報" }));
    expect(await screen.findByText(/案件讀取失敗/)).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(await screen.findByText(/文件讀取失敗/)).toBeTruthy();
    expect(screen.queryByText("此授權範圍未有已關聯案件。")).toBeNull();
    expect(screen.queryByText("此授權範圍未有文件紀錄。")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "付款" }));
    expect(await screen.findByText(/付款案件未能載入/)).toBeTruthy();
  });

  it.each(["contacts", "service-subscriptions"])(
    "reveals the #%s arrival target after the client read resolves",
    async (targetId) => {
      const scrollIntoView = vi.fn();
      const original = Object.getOwnPropertyDescriptor(Element.prototype, "scrollIntoView");
      Object.defineProperty(Element.prototype, "scrollIntoView", {
        configurable: true,
        value: scrollIntoView,
      });
      try {
        serverFns.getClient.mockResolvedValue(makeClient());
        window.history.replaceState(null, "", `/clients/${clientId}#${targetId}`);
        renderDetail();
        await screen.findByText("Acme Company Limited");
        await waitFor(() => expect(document.getElementById(targetId)).toBeTruthy());
        await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
        expect(screen.getByRole("tab", { name: "概覽" }).getAttribute("aria-selected")).toBe(
          "true",
        );
      } finally {
        if (original) Object.defineProperty(Element.prototype, "scrollIntoView", original);
        else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
      }
    },
  );

  it("resets the selected company workspace section when navigating to another company id", async () => {
    const secondId = "99999999-9999-4999-8999-999999999999";
    serverFns.getClient.mockImplementation(({ data }: { data: { id: string } }) =>
      Promise.resolve(
        makeClient({
          id: data.id,
          companyName: data.id === clientId ? "First Company Limited" : "Second Company Limited",
        }),
      ),
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ProductionClientDetail clientId={clientId} />
      </QueryClientProvider>,
    );
    await screen.findByText("First Company Limited");
    fireEvent.click(screen.getByRole("tab", { name: "文件" }));
    expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("true");

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <ProductionClientDetail clientId={secondId} />
      </QueryClientProvider>,
    );
    await screen.findByText("Second Company Limited");
    expect(screen.getByRole("tab", { name: "概覽" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "文件" }).getAttribute("aria-selected")).toBe("false");
  });
});
