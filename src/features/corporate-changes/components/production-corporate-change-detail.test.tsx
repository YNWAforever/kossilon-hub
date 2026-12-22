// @vitest-environment jsdom

import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CorporateChangeRequestDetail } from "../types";
import { ProductionCorporateChangeDetail } from "./production-corporate-change-detail";

const serverFns = vi.hoisted(() => ({
  getCorporateChangeRequest: vi.fn(),
  completeCorporateChangeRequest: vi.fn(),
  cancelCorporateChangeRequest: vi.fn(),
  transitionCorporateChangeRequestStatus: vi.fn(),
  updateCorporateChangeChecklistItemStatus: vi.fn(),
}));

vi.mock("../server-fns", () => serverFns);
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => undefined,
  Link: ({ children }: { children: ReactNode }) => <a href="/corporate-changes">{children}</a>,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const requestId = "11111111-1111-4111-8111-111111111111";

const baseRequest: CorporateChangeRequestDetail = {
  id: requestId,
  companyId: "company-1",
  companyName: "Harbour Trading Ltd",
  changeType: "address_change",
  status: "Filed with Registrar",
  ownerId: "owner-1",
  quotedFee: 2800,
  currentNameEn: null,
  currentNameZh: null,
  newNameEn: null,
  newNameZh: null,
  transferorShareholdingId: null,
  transfereeShareholdingId: null,
  transfereeNewShareholderName: null,
  transfereeNewShareholderAddress: null,
  sharesTransferred: null,
  consideration: null,
  stampDutyAmount: null,
  officerId: null,
  officerAction: null,
  newOfficerType: null,
  newOfficerName: null,
  newOfficerIdentificationType: null,
  newOfficerIdentificationNumber: null,
  newOfficerAddress: null,
  effectiveDate: null,
  currentRegisteredOffice: null,
  newRegisteredOffice: "88 New Road, Hong Kong",
  completedAt: null,
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
  checklistItems: [
    {
      id: "item-1",
      requestId,
      itemLabel: "NR1 form",
      required: true,
      status: "Verified",
      note: null,
      receivedAt: null,
      verifiedAt: null,
    },
  ],
};

function renderDetail() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

  render(
    <QueryClientProvider client={queryClient}>
      <ProductionCorporateChangeDetail requestId={requestId} />
    </QueryClientProvider>,
  );

  return { queryClient, invalidateSpy };
}

describe("ProductionCorporateChangeDetail", () => {
  beforeEach(() => {
    serverFns.getCorporateChangeRequest.mockReset();
    serverFns.completeCorporateChangeRequest.mockReset();
    serverFns.cancelCorporateChangeRequest.mockReset();
    serverFns.transitionCorporateChangeRequestStatus.mockReset();
    serverFns.updateCorporateChangeChecklistItemStatus.mockReset();

    serverFns.getCorporateChangeRequest.mockResolvedValue(baseRequest);
    serverFns.completeCorporateChangeRequest.mockResolvedValue({ status: "Completed" });
    serverFns.cancelCorporateChangeRequest.mockResolvedValue({ status: "Cancelled" });
    serverFns.transitionCorporateChangeRequestStatus.mockResolvedValue({});
    serverFns.updateCorporateChangeChecklistItemStatus.mockResolvedValue({});

    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  it("says which client the change belongs to", async () => {
    renderDetail();
    expect(await screen.findByText("Harbour Trading Ltd · 更改註冊辦事處地址")).toBeTruthy();
  });

  afterEach(() => {
    cleanup();
  });

  it("enables Complete once status is Filed with Registrar and all required items are Verified", async () => {
    const { invalidateSpy } = renderDetail();

    const completeButton = (await screen.findByRole("button", {
      name: "完成",
    })) as HTMLButtonElement;
    expect(completeButton.disabled).toBe(false);

    fireEvent.click(completeButton);

    await waitFor(() => {
      expect(serverFns.completeCorporateChangeRequest).toHaveBeenCalledWith({
        data: { requestId },
      });
    });

    // A successful completion invalidates the request query so the refreshed status/checklist
    // are refetched, rather than leaving the screen showing stale pre-completion data.
    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ queryKey: ["corporate-change-request", requestId] }),
      );
    });
    expect(toast.success).toHaveBeenCalled();
  });

  it("shows a toast error and leaves Complete usable again when completion fails", async () => {
    serverFns.completeCorporateChangeRequest.mockRejectedValue(new Error("db unavailable"));

    renderDetail();

    const completeButton = (await screen.findByRole("button", {
      name: "完成",
    })) as HTMLButtonElement;

    fireEvent.click(completeButton);

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("未能完成此申請，請再試一次。");
    });

    // The mutation failing must not leave the button stuck disabled — the user should be able
    // to retry immediately.
    expect(completeButton.disabled).toBe(false);
    fireEvent.click(completeButton);
    await waitFor(() => {
      expect(serverFns.completeCorporateChangeRequest).toHaveBeenCalledTimes(2);
    });
  });

  it("shows a toast error when cancelling fails, without invalidating the query", async () => {
    serverFns.cancelCorporateChangeRequest.mockRejectedValue(new Error("network error"));

    const { invalidateSpy } = renderDetail();

    const cancelButton = (await screen.findByRole("button", {
      name: "取消申請",
    })) as HTMLButtonElement;

    fireEvent.click(cancelButton);
    fireEvent.click(await screen.findByRole("button", { name: "確認取消申請" }));

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("未能取消此申請，請再試一次。");
    });
    expect(cancelButton.disabled).toBe(false);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });

  it("shows a toast error when a checklist status update fails, and re-enables the select", async () => {
    serverFns.updateCorporateChangeChecklistItemStatus.mockRejectedValue(new Error("boom"));

    renderDetail();

    const statusSelect = (await screen.findByLabelText(/nr1 form/i)) as HTMLSelectElement;
    fireEvent.change(statusSelect, { target: { value: "Rejected" } });

    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith("未能更新清單項目，請再試一次。");
    });

    // The select must not get stuck disabled after a failed update.
    expect(statusSelect.disabled).toBe(false);
  });

  it("disables Complete when a required checklist item is not yet Verified", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue({
      ...baseRequest,
      checklistItems: [{ ...baseRequest.checklistItems[0], status: "Received" }],
    });

    renderDetail();

    const completeButton = (await screen.findByRole("button", {
      name: "完成",
    })) as HTMLButtonElement;
    expect(completeButton.disabled).toBe(true);
  });

  it("disables Complete when the request status is not Filed with Registrar", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue({
      ...baseRequest,
      status: "Ready to file",
    });

    renderDetail();

    const completeButton = (await screen.findByRole("button", {
      name: "完成",
    })) as HTMLButtonElement;
    expect(completeButton.disabled).toBe(true);
  });

  it("enables Cancel request while the status is not terminal, and calls the cancel fn", async () => {
    renderDetail();

    const cancelButton = (await screen.findByRole("button", {
      name: "取消申請",
    })) as HTMLButtonElement;
    expect(cancelButton.disabled).toBe(false);

    fireEvent.click(cancelButton);
    // One click only asks; nothing is cancelled until the dialog is confirmed.
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("取消後不能復原");
    expect(serverFns.cancelCorporateChangeRequest).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認取消申請" }));

    await waitFor(() => {
      expect(serverFns.cancelCorporateChangeRequest).toHaveBeenCalledWith({ data: { requestId } });
    });
  });

  it.each(["Completed", "Cancelled"] as const)(
    "shows a %s request as a record, with nothing left to change",
    async (status) => {
      serverFns.getCorporateChangeRequest.mockResolvedValue({ ...baseRequest, status });
      renderDetail();
      expect(await screen.findByText("所需文件")).toBeTruthy();
      expect(screen.queryByRole("button", { name: "取消申請" })).toBeNull();
      expect(screen.queryByRole("combobox")).toBeNull();
      expect(screen.getByText("已核對")).toBeTruthy();
    },
  );

  it("shows the summary fields and checklist, and updates a checklist item's status", async () => {
    renderDetail();

    await screen.findByRole("button", { name: "完成" });

    expect(screen.getByText("Harbour Trading Ltd · 更改註冊辦事處地址")).toBeTruthy();
    expect(screen.getByText("已遞交公司註冊處")).toBeTruthy();
    expect(screen.getByText("HK$2,800")).toBeTruthy();
    expect(screen.getByText("NR1 form")).toBeTruthy();

    const statusSelect = screen.getByLabelText(/nr1 form/i);
    fireEvent.change(statusSelect, { target: { value: "Rejected" } });

    await waitFor(() => {
      expect(serverFns.updateCorporateChangeChecklistItemStatus).toHaveBeenCalledWith({
        data: { requestId, itemId: "item-1", status: "Rejected", note: null },
      });
    });
  });

  it("preserves an existing checklist item note when only its status changes", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue({
      ...baseRequest,
      checklistItems: [{ ...baseRequest.checklistItems[0], note: "Called client for original" }],
    });

    renderDetail();

    const statusSelect = await screen.findByLabelText(/nr1 form/i);
    fireEvent.change(statusSelect, { target: { value: "Rejected" } });

    await waitFor(() => {
      expect(serverFns.updateCorporateChangeChecklistItemStatus).toHaveBeenCalledWith({
        data: {
          requestId,
          itemId: "item-1",
          status: "Rejected",
          note: "Called client for original",
        },
      });
    });
  });

  it("marks an optional checklist item as such", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue({
      ...baseRequest,
      checklistItems: [{ ...baseRequest.checklistItems[0], required: false }],
    });

    renderDetail();

    const select = await screen.findByRole("combobox", {
      name: "NR1 註冊辦事處地址變更通知書（NR1 form） 狀態",
    });
    expect(select.parentElement?.textContent).toContain(
      "NR1 註冊辦事處地址變更通知書NR1 form（選填）",
    );
  });

  it("advances a requested change inline and closes the panel after success", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue({
      ...baseRequest,
      status: "Requested",
      checklistItems: [{ ...baseRequest.checklistItems[0], status: "Missing" }],
    });

    renderDetail();
    await screen.findByRole("button", { name: "取消申請" });
    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));

    const advance = screen.getByRole("button", { name: "推進至「待收文件」" });
    fireEvent.click(advance);

    await waitFor(() =>
      expect(serverFns.transitionCorporateChangeRequestStatus).toHaveBeenCalledWith({
        data: { requestId, toStatus: "Documents pending" },
      }),
    );
    expect(toast.success).toHaveBeenCalledWith("已更新申請狀態。");
    await waitFor(() => expect(screen.queryByRole("region", { name: "下一步操作" })).toBeNull());
  });

  it("uses one checklist control while the inline next step is open", async () => {
    let currentRequest: CorporateChangeRequestDetail = {
      ...baseRequest,
      status: "Documents pending",
      checklistItems: [{ ...baseRequest.checklistItems[0], status: "Missing" }],
    };
    serverFns.getCorporateChangeRequest.mockImplementation(async () =>
      structuredClone(currentRequest),
    );
    serverFns.updateCorporateChangeChecklistItemStatus.mockImplementation(
      async ({ data }: { data: { status: "Missing" | "Received" | "Verified" | "Rejected" } }) => {
        currentRequest = {
          ...currentRequest,
          checklistItems: currentRequest.checklistItems.map((item) => ({
            ...item,
            status: data.status,
          })),
        };
        return structuredClone(currentRequest);
      },
    );

    renderDetail();
    const mainSelect = await screen.findByRole("combobox", { name: /nr1 form.*狀態/i });
    fireEvent.click(screen.getByRole("button", { name: "處理下一步" }));

    expect(mainSelect.isConnected).toBe(false);
    const inlineSelect = screen.getByRole("combobox", {
      name: "下一步：NR1 註冊辦事處地址變更通知書（NR1 form） 狀態",
    });
    expect(screen.getAllByRole("combobox")).toHaveLength(1);
    fireEvent.change(inlineSelect, { target: { value: "Received" } });
    await waitFor(() =>
      expect(serverFns.updateCorporateChangeChecklistItemStatus).toHaveBeenCalledWith({
        data: { requestId, itemId: "item-1", status: "Received", note: null },
      }),
    );
    await waitFor(() =>
      expect(
        (
          screen.getByRole("combobox", {
            name: "下一步：NR1 註冊辦事處地址變更通知書（NR1 form） 狀態",
          }) as HTMLSelectElement
        ).value,
      ).toBe("Received"),
    );
    expect(screen.getByRole("region", { name: "下一步操作" })).toBeTruthy();

    fireEvent.change(
      screen.getByRole("combobox", {
        name: "下一步：NR1 註冊辦事處地址變更通知書（NR1 form） 狀態",
      }),
      { target: { value: "Verified" } },
    );
    await waitFor(() =>
      expect(serverFns.updateCorporateChangeChecklistItemStatus).toHaveBeenLastCalledWith({
        data: { requestId, itemId: "item-1", status: "Verified", note: null },
      }),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "下一步操作" })).toBeNull());
  });

  it("shows a loading state before the request resolves", () => {
    serverFns.getCorporateChangeRequest.mockReturnValue(new Promise(() => {}));

    renderDetail();

    expect(screen.getByRole("status").textContent).toContain("正在載入公司變更申請");
  });

  it("shows an error state when the request fails to load", async () => {
    serverFns.getCorporateChangeRequest.mockRejectedValue(new Error("boom"));

    renderDetail();

    expect((await screen.findByRole("alert")).textContent).toBe("未能載入此申請。請稍後再試。");
    expect(screen.getByRole("button", { name: "重試" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "返回公司變更" })).toBeTruthy();
  });

  it("says a request that does not exist is not found, not temporarily unavailable", async () => {
    serverFns.getCorporateChangeRequest.mockResolvedValue(null);

    renderDetail();

    expect(await screen.findByRole("heading", { name: "找不到公司變更申請" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重試" })).toBeNull();
  });

  it("treats a malformed link as not found without asking the server", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProductionCorporateChangeDetail requestId="bad" />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("heading", { name: "找不到公司變更申請" })).toBeTruthy();
    expect(serverFns.getCorporateChangeRequest).not.toHaveBeenCalled();
  });
});
