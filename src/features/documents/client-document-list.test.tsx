// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const listDocumentPage = vi.hoisted(() => vi.fn());
const downloadDocumentFile = vi.hoisted(() => vi.fn());

vi.mock("./server-fns", () => ({ listDocumentPage }));
vi.mock("./download-client", () => ({
  fetchDocumentFile: downloadDocumentFile,
  saveDocumentFile: vi.fn(),
}));
vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, search }: { children: ReactNode; search?: { caseId?: string } }) => (
    <a href={`/portal?caseId=${search?.caseId}`}>{children}</a>
  ),
}));

import { ClientDocumentList } from "./client-document-list";

const base = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "22222222-2222-4222-8222-222222222222",
  companyName: "Harbour Trading Ltd",
  caseId: "33333333-3333-4333-8333-333333333333",
  category: "identity",
  fileName: "director-passport.pdf",
  uploadStatus: "available",
  reviewStatus: "verified",
  rejectionReason: null,
  currentVersionId: "44444444-4444-4444-8444-444444444444",
  uploadedAt: "2026-07-30T02:00:00.000Z",
};

function show(documents: unknown[], nextCursor: string | null = null) {
  listDocumentPage.mockResolvedValue({ documents, nextCursor });
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ClientDocumentList actorScope="client-1" />
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ClientDocumentList", () => {
  it("shows the client their own files in their own words, with no staff controls", async () => {
    show([
      base,
      {
        ...base,
        id: "55555555-5555-4555-8555-555555555555",
        fileName: "old-address.pdf",
        reviewStatus: "rejected",
        rejectionReason: "圖片模糊",
      },
    ]);

    expect(await screen.findByText("director-passport.pdf")).toBeTruthy();
    expect(screen.getAllByText(/Harbour Trading Ltd/)).toHaveLength(2);
    expect(screen.getByText("退回原因：圖片模糊")).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Neon|R2|當前版本|授權範圍|44444444/);
    expect(screen.queryByRole("button", { name: /核實|退回$/ })).toBeNull();
    expect(listDocumentPage).toHaveBeenCalledWith({ data: { limit: 50, cursor: undefined } });
  });

  it("offers a download only for a file staff have verified", async () => {
    show([base, { ...base, id: "p", fileName: "pending.pdf", reviewStatus: "pending" }]);

    const buttons = await screen.findAllByRole("button", { name: /下載/ });
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]);
    await waitFor(() =>
      expect(downloadDocumentFile).toHaveBeenCalledWith({
        documentId: base.id,
        expectedVersionId: base.currentVersionId,
      }),
    );
  });

  it("says plainly when there is nothing yet, and offers a retry when reading fails", async () => {
    const { unmount } = show([]);
    expect(await screen.findByText(/暫未有文件/)).toBeTruthy();
    unmount();

    listDocumentPage.mockRejectedValue(new Error("down"));
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ClientDocumentList actorScope="client-1" />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重試" })).toBeTruthy();
  });
});
