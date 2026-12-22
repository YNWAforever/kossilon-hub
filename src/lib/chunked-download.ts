/**
 * Chunked downloads, the mirror of chunked-upload.ts. Pure: no I/O, no
 * server-only imports.
 *
 * Vercel Functions cap a response at 4.5 MB while uploads allow 10 MB, so a
 * document is served as ~2 MiB base64 slices (~2.8 MB encoded, under the cap
 * with the JSON envelope). Integrity: the server re-verifies the stored object's
 * SHA-256 on every slice request, and the browser additionally checks the size
 * and SHA-256 of the reassembled file against the checksum the server returned,
 * so a dropped, duplicated or mis-ordered slice cannot become a "valid" file.
 */
import { UPLOAD_CHUNK_BYTES, base64ToBytes } from "./chunked-upload";

export const DOWNLOAD_SLICE_BYTES = UPLOAD_CHUNK_BYTES;

export function documentSliceCount(totalBytes: number, sliceBytes = DOWNLOAD_SLICE_BYTES): number {
  if (!Number.isInteger(totalBytes) || totalBytes < 0)
    throw new Error("Download size must be a whole number of bytes.");
  return Math.max(1, Math.ceil(totalBytes / sliceBytes));
}

export type DocumentDownloadSlice = {
  documentId: string;
  versionId: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  checksum: string;
  sliceIndex: number;
  sliceCount: number;
  bodyBase64: string;
};

export type FetchDocumentSlice = (input: {
  documentId: string;
  sliceIndex: number;
  expectedVersionId?: string;
}) => Promise<DocumentDownloadSlice>;

export type DownloadedDocument = {
  blob: Blob;
  fileName: string;
  contentType: string;
  versionId: string;
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

/**
 * Fetches slice 0, pins every later slice to the version it returned, and
 * reassembles. Any disagreement between slices -- version, size, name, count --
 * or a reassembled body whose size or SHA-256 differs from the server's verified
 * checksum is refused rather than handed to the user.
 */
export async function fetchDocumentInSlices(
  fetchSlice: FetchDocumentSlice,
  input: { documentId: string; expectedVersionId?: string },
): Promise<DownloadedDocument> {
  const first = await fetchSlice({
    documentId: input.documentId,
    sliceIndex: 0,
    expectedVersionId: input.expectedVersionId,
  });
  const parts: Uint8Array[] = [base64ToBytes(first.bodyBase64)];
  for (let sliceIndex = 1; sliceIndex < first.sliceCount; sliceIndex += 1) {
    const slice = await fetchSlice({
      documentId: input.documentId,
      sliceIndex,
      expectedVersionId: first.versionId,
    });
    if (
      slice.sliceIndex !== sliceIndex ||
      slice.versionId !== first.versionId ||
      slice.sliceCount !== first.sliceCount ||
      slice.sizeBytes !== first.sizeBytes ||
      slice.checksum !== first.checksum
    )
      throw new Error("文件在下載期間已更新，請重新載入後再試。");
    parts.push(base64ToBytes(slice.bodyBase64));
  }
  const body = new Uint8Array(first.sizeBytes);
  let offset = 0;
  for (const part of parts) {
    if (offset + part.byteLength > body.byteLength)
      throw new Error("下載的文件不完整，請再試一次。");
    body.set(part, offset);
    offset += part.byteLength;
  }
  if (offset !== first.sizeBytes || (await sha256Hex(body)) !== first.checksum)
    throw new Error("下載的文件不完整，請再試一次。");
  return {
    blob: new Blob([body], { type: first.contentType }),
    fileName: first.fileName,
    contentType: first.contentType,
    versionId: first.versionId,
  };
}
