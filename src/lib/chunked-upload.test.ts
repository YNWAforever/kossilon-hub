import { describe, expect, it, vi } from "vitest";
import {
  UPLOAD_CHUNK_BASE64_LENGTH,
  UPLOAD_CHUNK_BYTES,
  assembleUploadChunks,
  assertUploadChunkPlacement,
  base64ToBytes,
  bytesToBase64,
  sendFileInChunks,
  uploadChunkCount,
} from "./chunked-upload";

/**
 * Vercel Functions refuse request bodies over 4.5 MB. A 2 MiB raw chunk is
 * ~2.8 MB once base64-encoded, which leaves headroom for the JSON envelope and
 * the server-fn serialisation around it.
 */
describe("chunk size stays under the platform body limit", () => {
  it("keeps one encoded chunk well below 4.5 MB", () => {
    expect(UPLOAD_CHUNK_BYTES).toBe(2 * 1024 * 1024);
    expect(UPLOAD_CHUNK_BASE64_LENGTH).toBe(Math.ceil(UPLOAD_CHUNK_BYTES / 3) * 4);
    expect(UPLOAD_CHUNK_BASE64_LENGTH + 1024).toBeLessThan(4.5 * 1000 * 1000);
  });
});

describe("uploadChunkCount", () => {
  it("rounds up, and a file of exactly one chunk is one chunk", () => {
    expect(uploadChunkCount(1, 4)).toBe(1);
    expect(uploadChunkCount(4, 4)).toBe(1);
    expect(uploadChunkCount(5, 4)).toBe(2);
    expect(uploadChunkCount(10 * 1024 * 1024)).toBe(5);
    expect(uploadChunkCount(25 * 1024 * 1024)).toBe(13);
  });
  it("refuses an empty or non-integer total", () => {
    expect(() => uploadChunkCount(0, 4)).toThrow();
    expect(() => uploadChunkCount(1.5, 4)).toThrow();
  });
});

describe("assertUploadChunkPlacement", () => {
  it("accepts full chunks and an exact final remainder", () => {
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 0, byteLength: 4, chunkBytes: 4 }),
    ).not.toThrow();
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 2, byteLength: 2, chunkBytes: 4 }),
    ).not.toThrow();
  });
  it("refuses an index outside the declared file", () => {
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 3, byteLength: 1, chunkBytes: 4 }),
    ).toThrow(/chunk index/i);
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: -1, byteLength: 4, chunkBytes: 4 }),
    ).toThrow(/chunk index/i);
  });
  it("refuses a chunk whose length is not exactly its slot, so staged bytes never exceed the declared size", () => {
    // Over-long middle chunk.
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 0, byteLength: 5, chunkBytes: 4 }),
    ).toThrow(/chunk size/i);
    // Short middle chunk.
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 1, byteLength: 3, chunkBytes: 4 }),
    ).toThrow(/chunk size/i);
    // Final chunk longer than the remainder.
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 2, byteLength: 4, chunkBytes: 4 }),
    ).toThrow(/chunk size/i);
    expect(() =>
      assertUploadChunkPlacement({ totalBytes: 10, chunkIndex: 0, byteLength: 0, chunkBytes: 4 }),
    ).toThrow(/chunk size/i);
  });
});

describe("assembleUploadChunks", () => {
  const chunk = (chunkIndex: number, ...values: number[]) => ({
    chunkIndex,
    bytes: Uint8Array.from(values),
  });

  it("assembles in index order regardless of arrival order", () => {
    const assembled = assembleUploadChunks(
      [chunk(2, 9, 10), chunk(0, 1, 2, 3, 4), chunk(1, 5, 6, 7, 8)],
      10,
      4,
    );
    expect(Array.from(assembled)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });
  it("refuses a missing chunk", () => {
    expect(() => assembleUploadChunks([chunk(0, 1, 2, 3, 4), chunk(2, 9, 10)], 10, 4)).toThrow(
      /missing/i,
    );
  });
  it("refuses no chunks at all", () => {
    expect(() => assembleUploadChunks([], 10, 4)).toThrow(/missing/i);
  });
  it("refuses a duplicate or out-of-range index", () => {
    expect(() =>
      assembleUploadChunks([chunk(0, 1, 2, 3, 4), chunk(0, 1, 2, 3, 4), chunk(1, 1, 2)], 6, 4),
    ).toThrow();
    expect(() =>
      assembleUploadChunks([chunk(0, 1, 2, 3, 4), chunk(1, 5, 6), chunk(2, 7)], 6, 4),
    ).toThrow();
  });
  it("refuses a total that differs from the declared size", () => {
    expect(() => assembleUploadChunks([chunk(0, 1, 2, 3, 4), chunk(1, 5)], 6, 4)).toThrow(/size/i);
  });
});

describe("base64 helpers", () => {
  it("round-trips bytes larger than the String.fromCharCode argument limit", () => {
    const bytes = new Uint8Array(200_000).map((_, index) => index % 251);
    expect(Array.from(base64ToBytes(bytesToBase64(bytes)))).toEqual(Array.from(bytes));
  });
});

describe("sendFileInChunks", () => {
  it("sends every chunk in order, sequentially, with progress", async () => {
    const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    const sent: { chunkIndex: number; bytes: number[] }[] = [];
    let inFlight = 0;
    const progress = vi.fn();
    await sendFileInChunks(
      bytes,
      async ({ chunkIndex, bodyBase64 }) => {
        inFlight += 1;
        expect(inFlight).toBe(1);
        await Promise.resolve();
        sent.push({ chunkIndex, bytes: Array.from(base64ToBytes(bodyBase64)) });
        inFlight -= 1;
      },
      { chunkBytes: 4, onProgress: progress },
    );
    expect(sent).toEqual([
      { chunkIndex: 0, bytes: [1, 2, 3, 4] },
      { chunkIndex: 1, bytes: [5, 6, 7, 8] },
      { chunkIndex: 2, bytes: [9, 10] },
    ]);
    expect(progress).toHaveBeenLastCalledWith(10, 10);
    expect(progress).toHaveBeenCalledTimes(3);
  });

  it("stops at the first failed chunk rather than sending the rest", async () => {
    const send = vi.fn(async ({ chunkIndex }: { chunkIndex: number }) => {
      if (chunkIndex === 1) throw new Error("boom");
    });
    await expect(sendFileInChunks(new Uint8Array(10), send, { chunkBytes: 4 })).rejects.toThrow(
      "boom",
    );
    expect(send).toHaveBeenCalledTimes(2);
  });
});
