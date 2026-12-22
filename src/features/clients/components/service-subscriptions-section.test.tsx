// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { toast } from "sonner";

import type { ServiceSubscription } from "@/features/service-subscriptions/types";
import { ServiceSubscriptionsSection } from "./service-subscriptions-section";

const serverFns = vi.hoisted(() => ({
  listServiceSubscriptions: vi.fn(),
  addServiceSubscription: vi.fn(),
  renewServiceSubscription: vi.fn(),
  cancelServiceSubscription: vi.fn(),
}));

vi.mock("@/features/service-subscriptions/server-fns", () => ({
  listServiceSubscriptions: serverFns.listServiceSubscriptions,
  addServiceSubscription: serverFns.addServiceSubscription,
  renewServiceSubscription: serverFns.renewServiceSubscription,
  cancelServiceSubscription: serverFns.cancelServiceSubscription,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const companyId = "11111111-1111-4111-8111-111111111111";

const secretarySubscription: ServiceSubscription = {
  id: "22222222-2222-4222-8222-222222222222",
  companyId,
  serviceType: "secretary",
  fee: 2800,
  status: "Active",
  renewalDate: "2027-01-01",
  cancelledAt: null,
};

const registeredOfficeSubscription: ServiceSubscription = {
  id: "33333333-3333-4333-8333-333333333333",
  companyId,
  serviceType: "registered_office",
  fee: 2800,
  status: "Active",
  renewalDate: "2027-02-01",
  cancelledAt: null,
};

function renderSection() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ServiceSubscriptionsSection companyId={companyId} />
    </QueryClientProvider>,
  );
}

describe("ServiceSubscriptionsSection", () => {
  beforeEach(() => {
    serverFns.listServiceSubscriptions.mockReset();
    serverFns.addServiceSubscription.mockReset();
    serverFns.renewServiceSubscription.mockReset();
    serverFns.cancelServiceSubscription.mockReset();
    vi.mocked(toast.success).mockReset();
    vi.mocked(toast.error).mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  it("withholds empty-state and add actions after a failed initial read", async () => {
    serverFns.listServiceSubscriptions.mockRejectedValue(new Error("offline"));
    renderSection();
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText("未有服務訂閱紀錄。")).toBeNull();
    expect(screen.queryByRole("button", { name: "新增訂閱" })).toBeNull();
  });

  it("renders each subscription with its fee and renewal date", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);

    renderSection();

    expect(await screen.findByText("公司秘書")).toBeTruthy();
    expect(screen.getByText("HK$2,800")).toBeTruthy();
  });

  it("offers only service types without an active subscription in the add dialog", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);

    renderSection();

    await screen.findByText("公司秘書");
    fireEvent.click(screen.getByRole("button", { name: "新增訂閱" }));

    const select = screen.getByLabelText("服務") as HTMLSelectElement;
    const options = Array.from(select.querySelectorAll("option")).map(
      (option) => option.textContent,
    );

    expect(options).not.toContain("公司秘書");
    expect(options).toContain("註冊辦事處");
  });

  it("calls renewServiceSubscription when Mark renewed is clicked", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);
    serverFns.renewServiceSubscription.mockResolvedValue({
      ...secretarySubscription,
      renewalDate: "2028-01-01",
    });

    renderSection();

    await screen.findByText("公司秘書");
    fireEvent.click(screen.getByRole("button", { name: "標記已續期" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("將「公司秘書」標記為已續期？");
    expect(dialog.textContent).toContain("不能在系統內復原");
    expect(serverFns.renewServiceSubscription).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "確認已續期" }));

    await waitFor(() =>
      expect(serverFns.renewServiceSubscription).toHaveBeenCalledWith({
        data: {
          subscriptionId: secretarySubscription.id,
          companyId,
          expectedRenewalDate: secretarySubscription.renewalDate,
        },
      }),
    );
  });

  it("does nothing when the cancel confirmation is dismissed", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);

    renderSection();

    await screen.findByText("公司秘書");
    fireEvent.click(screen.getByRole("button", { name: "取消訂閱" }));
    await screen.findByRole("alertdialog");
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(serverFns.cancelServiceSubscription).not.toHaveBeenCalled();
  });

  it("calls cancelServiceSubscription when Cancel is clicked", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);
    serverFns.cancelServiceSubscription.mockResolvedValue({
      ...secretarySubscription,
      status: "Cancelled",
      cancelledAt: "2026-08-23T00:00:00.000Z",
    });

    renderSection();

    await screen.findByText("公司秘書");
    fireEvent.click(screen.getByRole("button", { name: "取消訂閱" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("取消「公司秘書」訂閱？");
    expect(dialog.textContent).toContain("取消後不能復原");
    fireEvent.click(screen.getByRole("button", { name: "確認取消訂閱" }));

    await waitFor(() =>
      expect(serverFns.cancelServiceSubscription).toHaveBeenCalledWith({
        data: { subscriptionId: secretarySubscription.id, companyId },
      }),
    );
  });

  it("clears the add-subscription form on reopen after dismissing without submitting", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);

    renderSection();
    await screen.findByText("公司秘書");

    fireEvent.click(screen.getByRole("button", { name: "新增訂閱" }));
    fireEvent.change(screen.getByLabelText("費用（HKD）"), { target: { value: "9999" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));

    fireEvent.click(screen.getByRole("button", { name: "新增訂閱" }));

    expect((screen.getByLabelText("費用（HKD）") as HTMLInputElement).value).toBe("");
  });

  it("defaults the fee to the selected service type's standard rate", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([secretarySubscription]);

    renderSection();
    await screen.findByText("公司秘書");

    fireEvent.click(screen.getByRole("button", { name: "新增訂閱" }));
    fireEvent.change(screen.getByLabelText("服務"), {
      target: { value: "registered_office" },
    });

    expect((screen.getByLabelText("費用（HKD）") as HTMLInputElement).value).toBe("2800");
  });

  it.each(["2026-11-22T07:59:59+08:00", "2026-11-22T08:00:00+08:00"])(
    "submits the full fee and business-date anniversary at %s",
    async (instant) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date(instant));
        serverFns.listServiceSubscriptions.mockResolvedValue([]);
        renderSection();
        fireEvent.click(await screen.findByRole("button", { name: "新增訂閱" }));
        fireEvent.change(screen.getByLabelText("服務"), { target: { value: "secretary" } });
        fireEvent.change(screen.getByLabelText("費用（HKD）"), { target: { value: "2e3" } });
        fireEvent.click(screen.getByRole("button", { name: "新增訂閱" }));
        await waitFor(() =>
          expect(serverFns.addServiceSubscription).toHaveBeenCalledWith({
            data: { companyId, serviceType: "secretary", fee: 2000, renewalDate: "2027-11-22" },
          }),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("only disables the row being acted on, not every subscription's buttons", async () => {
    serverFns.listServiceSubscriptions.mockResolvedValue([
      secretarySubscription,
      registeredOfficeSubscription,
    ]);
    let resolveRenew: (() => void) | undefined;
    serverFns.renewServiceSubscription.mockReturnValue(
      new Promise((resolve) => {
        resolveRenew = () => resolve({ ...secretarySubscription, renewalDate: "2028-01-01" });
      }),
    );

    renderSection();
    await screen.findByText("公司秘書");

    fireEvent.click(screen.getAllByRole("button", { name: "標記已續期" })[0]);
    fireEvent.click(await screen.findByRole("button", { name: "確認已續期" }));

    await waitFor(() =>
      expect(serverFns.renewServiceSubscription).toHaveBeenCalledWith({
        data: {
          subscriptionId: secretarySubscription.id,
          companyId,
          expectedRenewalDate: secretarySubscription.renewalDate,
        },
      }),
    );
    await waitFor(() => {
      const [first, second] = screen.getAllByRole("button", {
        name: "標記已續期",
      }) as HTMLButtonElement[];
      expect(first.disabled).toBe(true);
      expect(second.disabled).toBe(false);
    });

    resolveRenew?.();
  });
});
