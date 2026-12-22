/**
 * Chunked uploads, shared by the browser (splitting/sending) and the server
 * (placement validation/assembly). Pure: no I/O, no server-only imports.
 *
 * Production runs on Vercel Functions, which refuse a request body over 4.5 MB.
 * A file sent whole as base64 in one server-fn POST therefore failed with a
 * platform 413 above ~3.3 MB. The browser now sends fixed-size chunks that the
 * server stages in Postgres, and the finalize step assembles them before running
 * exactly the validation it always ran.
 */

/** 2 MiB raw is ~2.8 MB base64: well under 4.5 MB with the JSON envelope. */
export const UPLOAD_CHUNK_BYTES = 2 * 1024 * 1024;
/** Validator bound for one encoded chunk: 4 characters per 3 bytes, plus padding. */
export const UPLOAD_CHUNK_BASE64_LENGTH = Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4;

export type UploadChunk = { chunkIndex: number; bytes: Uint8Array };

export function uploadChunkCount(totalBytes: number, chunkBytes = UPLOAD_CHUNK_BYTES): number {
  if (!Number.isInteger(totalBytes) || totalBytes <= 0)
    throw new Error("Upload size must be a positive whole number of bytes.");
  if (!Number.isInteger(chunkBytes) || chunkBytes <= 0)
    throw new Error("Upload chunk size must be a positive whole number of bytes.");
  return Math.ceil(totalBytes / chunkBytes);
}

function expectedChunkLength(totalBytes: number, chunkIndex: number, chunkBytes: number) {
  const count = uploadChunkCount(totalBytes, chunkBytes);
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= count)
    throw new Error("Upload chunk index is outside the declared file.");
  return chunkIndex === count - 1 ? totalBytes - chunkBytes * (count - 1) : chunkBytes;
}

/**
 * Every chunk must be exactly the length of its slot: full-size except the
 * last, which is the exact remainder. That makes "staged bytes never exceed the
 * declared size" true by construction, before anything is stored, and makes a
 * retried chunk index an idempotent overwrite of the same slot.
 */
export function assertUploadChunkPlacement(input: {
  totalBytes: number;
  chunkIndex: number;
  byteLength: number;
  chunkBytes?: number;
}): void {
  const chunkBytes = input.chunkBytes ?? UPLOAD_CHUNK_BYTES;
  const expected = expectedChunkLength(input.totalBytes, input.chunkIndex, chunkBytes);
  if (input.byteLength !== expected)
    throw new Error("Upload chunk size does not match its position in the declared file.");
}

/** Contiguous, complete, exactly the declared size -- or a refusal. */
export function assembleUploadChunks(
  chunks: readonly UploadChunk[],
  totalBytes: number,
  chunkBytes = UPLOAD_CHUNK_BYTES,
): Uint8Array {
  const count = uploadChunkCount(totalBytes, chunkBytes);
  const ordered = [...chunks].sort((left, right) => left.chunkIndex - right.chunkIndex);
  if (ordered.length < count) throw new Error("Upload is missing chunks; resend the file.");
  if (ordered.length > count) throw new Error("Upload has more chunks than the declared file.");
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  ordered.forEach((chunk, position) => {
    if (chunk.chunkIndex !== position)
      throw new Error("Upload is missing chunks; resend the file.");
    assertUploadChunkPlacement({
      totalBytes,
      chunkIndex: chunk.chunkIndex,
      byteLength: chunk.bytes.byteLength,
      chunkBytes,
    });
    body.set(chunk.bytes, offset);
    offset += chunk.bytes.byteLength;
  });
  if (offset !== totalBytes) throw new Error("Uploaded size does not match intent.");
  return body;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  // Sliced: String.fromCharCode(...bytes) on megabytes exceeds the argument limit.
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

/**
 * Sends chunks one at a time, in order, and stops at the first failure. Chunks
 * are idempotent per index on the server, so a retry may simply call this again.
 */
export async function sendFileInChunks(
  bytes: Uint8Array,
  send: (chunk: { chunkIndex: number; bodyBase64: string }) => Promise<unknown>,
  options: {
    chunkBytes?: number;
    onProgress?: (sentBytes: number, totalBytes: number) => void;
  } = {},
): Promise<void> {
  const chunkBytes = options.chunkBytes ?? UPLOAD_CHUNK_BYTES;
  const count = uploadChunkCount(bytes.byteLength, chunkBytes);
  for (let chunkIndex = 0; chunkIndex < count; chunkIndex += 1) {
    const start = chunkIndex * chunkBytes;
    const end = Math.min(start + chunkBytes, bytes.byteLength);
    await send({ chunkIndex, bodyBase64: bytesToBase64(bytes.subarray(start, end)) });
    options.onProgress?.(end, bytes.byteLength);
  }
}

/** 繁體中文 progress label for a chunked upload. */
export function uploadProgressLabel(sentBytes: number, totalBytes: number): string {
  const percent = totalBytes > 0 ? Math.floor((sentBytes / totalBytes) * 100) : 0;
  return `正在傳送檔案…（${percent}%）`;
}
