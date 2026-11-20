// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { listRequestAccessQueue, decideRequestAccess, completeRequestAccessOnboarding } = vi.hoisted(
  () => ({
    listRequestAccessQueue: vi.fn(),
    decideRequestAccess: vi.fn(),
    completeRequestAccessOnboarding: vi.fn(),
  }),
);

vi.mock("@/features/onboarding/server-fns", () => ({
  listRequestAccessQueue,
  decideRequestAccess,
  completeRequestAccessOnboarding,
}));

import { RequestAccessQueue } from "./request-access-queue";
import { formatDateTime } from "@/lib/format-date";
import type { RequestAccessQueuePage, RequestAccessQueueRow } from "@/features/onboarding/types";

const row: RequestAccessQueueRow = {
  id: "11111111-1111-4111-8111-111111111111",
  createdAt: "2026-11-09T01:00:00.000Z",
  name: "Amy Chan",
  email: "amy@example.test",
  firm: "Example Secretarial Ltd",
  team: "Team A",
  message: "Please invite me.",
  status: "pending",
};
const empty: RequestAccessQueuePage = {
  available: true,
  completionAvailable: true,
  rows: [],
  nextCursor: null,
};

function renderQueue(actorScope = "admin-a") {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <RequestAccessQueue actorScope={actorScope} />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("RequestAccessQueue", () => {
  it("explains when intake is not available", async () => {
    listRequestAccessQueue.mockResolvedValue({
      ...empty,
      available: false,
      completionAvailable: false,
    });
    renderQueue();
    expect(await screen.findByText(/待資料庫遷移 0083/)).toBeTruthy();
  });

  it("keeps pending review available before the completion migration", async () => {
    listRequestAccessQueue.mockResolvedValue({ ...empty, completionAvailable: false });
    renderQueue();
    expect(await screen.findByText("暫無待處理申請。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "已批准 · 待開通" }));
    expect(await screen.findByText(/開通確認尚未啟用/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "標記開通完成" })).toBeNull();
  });

  it("shows an approval after reload for a second admin who records the handoff", async () => {
    let approved = false;
    let complete = false;
    listRequestAccessQueue.mockImplementation(async ({ data }) => ({
      ...empty,
      rows:
        data.queue === "pending"
          ? approved
            ? []
            : [row]
          : approved && !complete
            ? [{ ...row, status: "approved" }]
            : [],
    }));
    decideRequestAccess.mockImplementation(async () => {
      approved = true;
      return { ok: true };
    });
    completeRequestAccessOnboarding.mockImplementation(async () => {
      complete = true;
      return { ok: true };
    });

    const first = renderQueue();
    expect(await screen.findByText("Amy Chan")).toBeTruthy();
    expect(screen.getByText(/提交於/).textContent).toContain(formatDateTime(row.createdAt));
    fireEvent.click(screen.getByRole("button", { name: "批准" }));
    expect(await screen.findByText(/已批准。請在 Neon Auth 發出邀請/)).toBeTruthy();
    expect(decideRequestAccess).toHaveBeenCalledWith({ data: { id: row.id, status: "approved" } });
    first.unmount();

    renderQueue("admin-b");
    await screen.findByText("暫無待處理申請。");
    fireEvent.click(screen.getByRole("button", { name: "已批准 · 待開通" }));
    await screen.findByText(row.email);
    fireEvent.click(screen.getByRole("button", { name: "標記開通完成" }));
    expect(await screen.findByText(/已記錄開通完成/)).toBeTruthy();
    expect(completeRequestAccessOnboarding).toHaveBeenCalledWith({ data: { id: row.id } });
    expect(screen.getByText("暫無待開通申請。")).toBeTruthy();
  });

  it("reports a conflict and refreshes when another admin decided first", async () => {
    listRequestAccessQueue
      .mockResolvedValueOnce({ ...empty, rows: [row] })
      .mockResolvedValue(empty);
    decideRequestAccess.mockResolvedValue({ ok: false, code: "not-found" });

    renderQueue();
    fireEvent.click(await screen.findByRole("button", { name: "拒絕" }));

    expect((await screen.findByRole("alert")).textContent).toContain("已由其他管理員處理");
    await waitFor(() => expect(screen.getByText("暫無待處理申請。")).toBeTruthy());
  });
});
