import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { bytesToBase64 } from "./chunked-upload";
import {
  DOWNLOAD_SLICE_BYTES,
  documentSliceCount,
  fetchDocumentInSlices,
  type DocumentDownloadSlice,
  type FetchDocumentSlice,
} from "./chunked-download";

const documentId = "50000000-0000-4000-8000-000000000001";
const versionId = "71000000-0000-4000-8000-000000000001";

function sliceServer(
  body: Uint8Array,
  sliceBytes: number,
  overrides: Partial<DocumentDownloadSlice>[] = [],
) {
  const checksum = createHash("sha256").update(body).digest("hex");
  const sliceCount = Math.max(1, Math.ceil(body.byteLength / sliceBytes));
  const fetchSlice = vi.fn<FetchDocumentSlice>(async ({ sliceIndex }) => ({
    documentId,
    versionId,
    fileName: "收據 2026.pdf",
    contentType: "application/pdf",
    sizeBytes: body.byteLength,
    checksum,
    sliceIndex,
    sliceCount,
    bodyBase64: bytesToBase64(
      body.subarray(sliceIndex * sliceBytes, (sliceIndex + 1) * sliceBytes),
    ),
    ...overrides[sliceIndex],
  }));
  return { fetchSlice, checksum };
}

describe("documentSliceCount", () => {
  it("serves anything up to the slice size in one request and 10 MB in five", () => {
    expect(documentSliceCount(1)).toBe(1);
    expect(documentSliceCount(DOWNLOAD_SLICE_BYTES)).toBe(1);
    expect(documentSliceCount(DOWNLOAD_SLICE_BYTES + 1)).toBe(2);
    expect(documentSliceCount(10 * 1024 * 1024)).toBe(5);
  });

  it("keeps an encoded slice under Vercel's 4.5 MB response cap", () => {
    expect(Math.ceil(DOWNLOAD_SLICE_BYTES / 3) * 4).toBeLessThan(4.5 * 1000 * 1000 - 64 * 1024);
  });
});

describe("fetchDocumentInSlices", () => {
  const body = Uint8Array.from({ length: 10 }, (_, index) => index + 1);

  it("reassembles every slice in order with the real file name and type", async () => {
    const { fetchSlice } = sliceServer(body, 4);
    const file = await fetchDocumentInSlices(fetchSlice, { documentId });
    expect(fetchSlice).toHaveBeenCalledTimes(3);
    expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(body);
    expect(file.fileName).toBe("收據 2026.pdf");
    expect(file.blob.type).toBe("application/pdf");
  });

  it("pins every later slice to the version the first slice returned", async () => {
    const { fetchSlice } = sliceServer(body, 4);
    await fetchDocumentInSlices(fetchSlice, { documentId });
    expect(fetchSlice.mock.calls.map(([call]) => call)).toEqual([
      { documentId, sliceIndex: 0, expectedVersionId: undefined },
      { documentId, sliceIndex: 1, expectedVersionId: versionId },
      { documentId, sliceIndex: 2, expectedVersionId: versionId },
    ]);
  });

  it("refuses a file stitched from two versions", async () => {
    const { fetchSlice } = sliceServer(body, 4, [{}, { versionId: "other" }]);
    await expect(fetchDocumentInSlices(fetchSlice, { documentId })).rejects.toThrow(/已更新/);
  });

  it("refuses a reassembled body whose SHA-256 is not the verified checksum", async () => {
    const { fetchSlice } = sliceServer(body, 4, [
      {},
      { bodyBase64: bytesToBase64(new Uint8Array([9, 9, 9, 9])) },
    ]);
    await expect(fetchDocumentInSlices(fetchSlice, { documentId })).rejects.toThrow(/不完整/);
  });

  it("refuses a short body", async () => {
    const { fetchSlice } = sliceServer(body, 4, [
      {},
      {},
      { bodyBase64: bytesToBase64(new Uint8Array([9])) },
    ]);
    await expect(fetchDocumentInSlices(fetchSlice, { documentId })).rejects.toThrow(/不完整/);
  });
});
