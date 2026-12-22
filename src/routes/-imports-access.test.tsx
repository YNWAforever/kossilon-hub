// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createHash } from "node:crypto";
import { UPLOAD_CHUNK_BASE64_LENGTH } from "@/lib/chunked-upload";
import { Suspense, type ComponentType, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
const mocks = vi.hoisted(() => ({
  role: "Manager",
  active: true,
  dataMode: "production" as "production" | "demo",
  list: vi.fn(),
  options: vi.fn(),
  review: vi.fn(),
  createUpload: vi.fn(),
  chunk: vi.fn(),
  stage: vi.fn(),
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (options: unknown) => ({
    options,
    useRouteContext: () => ({
      dataMode: mocks.dataMode,
      actor: {
        authUserId: "unit",
        userId: "unit",
        role: mocks.role,
        teamId: "team",
        active: mocks.active,
      },
    }),
  }),
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to: string;
    params?: Record<string, string>;
  }) => <a href={to.replace("$id", params?.id ?? "")}>{children}</a>,
}));
vi.mock("@/features/nar-import/server-fns", () => ({
  listNarImportBatches: mocks.list,
  getNarApplyOptions: mocks.options,
  getNarImportBatchReview: mocks.review,
  confirmNarBatchYear: vi.fn(),
  mapNarImportCompany: vi.fn(),
  stageNarImportBatch: mocks.stage,
  createNarImportUpload: mocks.createUpload,
  uploadNarImportChunk: mocks.chunk,
}));
vi.mock("@/features/nar-import/apply-panel", () => ({ NarApplyPanel: () => null }));
import { Route } from "./imports";
const Imports = Route.options.component as ComponentType;
function ImportEntry() {
  return (
    <Suspense fallback={<p>載入中</p>}>
      <Imports />
    </Suspense>
  );
}
async function mountImport() {
  await act(async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ImportEntry />
      </QueryClientProvider>,
    );
  });
}
beforeEach(() => {
  vi.clearAllMocks();
  mocks.active = true;
  mocks.dataMode = "production";
  mocks.list.mockResolvedValue([]);
  mocks.options.mockResolvedValue({ companies: [] });
});
afterEach(cleanup);
it.each(["Manager", "Staff", "Client"])(
  "blocks %s import deep links without any read",
  async (role) => {
    mocks.role = role;
    await mountImport();
    expect(
      await screen.findByText("只有已核實的在職管理員可以覆核跨公司月表。", {}, { timeout: 5000 }),
    ).toBeTruthy();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.options).not.toHaveBeenCalled();
  },
);
it("retains the active Admin read-only import entry", async () => {
  mocks.role = "Admin";
  await mountImport();
  await waitFor(() => expect(mocks.list).toHaveBeenCalledOnce());
  expect(await screen.findByText("之前的匯入")).toBeTruthy();
});
it("blocks an inactive Admin before import reads", async () => {
  mocks.role = "Admin";
  mocks.active = false;
  await mountImport();
  expect(await screen.findByText("只有已核實的在職管理員可以覆核跨公司月表。")).toBeTruthy();
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.options).not.toHaveBeenCalled();
});

it("shows the read-only demonstration preview in demo mode without calling import reads", async () => {
  mocks.dataMode = "demo";
  await mountImport();
  expect(await screen.findByText(/以下是示範月表預覽/)).toBeTruthy();
  expect(screen.getByText("Crestview Logistics Limited")).toBeTruthy();
  expect(mocks.list).not.toHaveBeenCalled();
  expect(mocks.options).not.toHaveBeenCalled();
});

// Test the existing server read authority separately from the rendered guard.
it("keeps the backend batch-review policy Admin-only", async () => {
  const actual = await vi.importActual<typeof import("@/features/nar-import/server-fns")>(
    "@/features/nar-import/server-fns",
  );
  const actor: AuthenticatedActor = {
    authUserId: "unit",
    userId: "unit",
    role: "Manager",
    teamId: "team",
    active: true,
  };
  const repository = { getBatch: vi.fn(), listRows: vi.fn(), countByDisposition: vi.fn() };
  await expect(
    actual.getNarImportBatchReviewForActor(
      actor,
      { batchId: "unit" },
      { repository: repository as never },
    ),
  ).rejects.toThrow(/Admin/);
  expect(repository.getBatch).not.toHaveBeenCalled();
});

/**
 * H5: Vercel refuses request bodies over 4.5 MB. A 5 MB workbook used to be
 * sent whole as base64 in one request and failed with a platform 413; it now
 * goes as staged 2 MiB chunks, and staging names only the upload session.
 */
it("sends a workbook over 4.5 MB as chunks bound to an upload session", async () => {
  mocks.role = "Admin";
  const sessionId = "44444444-4444-4444-8444-444444444444";
  const bytes = new Uint8Array(5 * 1024 * 1024).map((_, index) => index % 251);
  mocks.createUpload.mockResolvedValue({ sessionId, chunkBytes: 2 * 1024 * 1024, chunkCount: 3 });
  mocks.chunk.mockResolvedValue({});
  mocks.stage.mockResolvedValue({
    batch: { id: "55555555-5555-4555-8555-555555555555" },
    reused: false,
    skippedRowNumbers: [],
    sheetIssues: [],
  });
  await mountImport();
  const file = new File([bytes], "nar.xlsx", {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer });
  fireEvent.change(await screen.findByLabelText("月表檔案"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "讀取並預覽" }));
  await waitFor(() => expect(mocks.stage).toHaveBeenCalledOnce());

  expect(mocks.createUpload).toHaveBeenCalledWith({
    data: {
      fileName: "nar.xlsx",
      sizeBytes: bytes.byteLength,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    },
  });
  const chunkCalls = mocks.chunk.mock.calls.map((call) => call[0].data);
  expect(chunkCalls.map((data) => data.chunkIndex)).toEqual([0, 1, 2]);
  expect(chunkCalls.every((data) => data.sessionId === sessionId)).toBe(true);
  expect(chunkCalls.every((data) => data.bodyBase64.length <= UPLOAD_CHUNK_BASE64_LENGTH)).toBe(
    true,
  );
  const staged = mocks.stage.mock.calls[0][0].data;
  expect(staged).toMatchObject({ sessionId });
  expect(staged).not.toHaveProperty("bodyBase64");
});

it("stops calling a row unmapped once its company is confirmed", async () => {
  mocks.role = "Admin";
  const row = {
    id: "r1",
    rowNumber: 3,
    externalClientId: "X1",
    companyName: "Mapped Ltd",
    disposition: "needsCompanyMapping",
    issues: [],
    appliedAt: null,
    matchedCompanyId: null,
    currentMappingCompanyId: "c1",
  };
  mocks.list.mockResolvedValue([
    {
      id: "b1",
      sourceFileName: "m.xlsx",
      sheetName: "4.2026",
      rowCount: 3,
      createdAt: "2026-12-22T00:00:00Z",
    },
  ]);
  mocks.options.mockResolvedValue({
    companies: [{ id: "c1", companyName: "Mapped Ltd", crNumber: "3199001" }],
  });
  mocks.review.mockResolvedValue({
    batch: {
      id: "b1",
      sourceFileName: "m.xlsx",
      sheetName: "4.2026",
      rowCount: 3,
      returnYear: 2026,
      parserVersion: "p",
    },
    counts: { new: 0, updated: 0, unchanged: 0, conflict: 0, invalid: 0, needsCompanyMapping: 3 },
    rows: [
      row,
      { ...row, id: "r2", rowNumber: 4, externalClientId: "X2", currentMappingCompanyId: null },
      { ...row, id: "r3", rowNumber: 5, externalClientId: "X3", appliedAt: "2026-12-22T00:00:00Z" },
    ],
  });
  await mountImport();
  fireEvent.click(await screen.findByRole("button", { name: /m\.xlsx/ }));
  expect(await screen.findByText("已對應公司")).toBeTruthy();
  expect(screen.getByText("已套用")).toBeTruthy();
  expect(screen.getByText("未對應公司")).toBeTruthy();
  expect(screen.getByText("未對應公司 1")).toBeTruthy();
  expect((screen.getByLabelText("將客戶編號 X1 對應公司") as HTMLSelectElement).value).toBe("c1");
});
