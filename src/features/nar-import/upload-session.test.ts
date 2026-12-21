import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import { UPLOAD_CHUNK_BYTES } from "@/lib/chunked-upload";
import type { NarImportRepository, NarImportUploadSession } from "./repository";
import {
  createNarImportUploadForActor,
  stageNarImportChunkForActor,
  stageNarImportUploadForActor,
} from "./server-fns";

/**
 * H5 for the NAR workbook import (25 MB cap). Vercel refuses request bodies over
 * 4.5 MB, so the workbook is staged in Postgres in 2 MiB chunks under a
 * short-lived session owned by the Admin who opened it, and the staging step
 * assembles, verifies the SHA-256 and then parses exactly as before.
 */

function actor(role: AuthenticatedActor["role"], authUserId = "admin-auth"): AuthenticatedActor {
  return {
    userId: "11111111-1111-4111-8111-111111111111",
    authUserId,
    role,
    teamId: null,
    active: true,
  } as AuthenticatedActor;
}
const admin = actor("Admin");

const workbook = new Uint8Array(UPLOAD_CHUNK_BYTES + 10).map((_, index) => index % 7);
const sha256 = createHash("sha256").update(workbook).digest("hex");
const sessionId = "44444444-4444-4444-8444-444444444444";
const session: NarImportUploadSession = {
  id: sessionId,
  authUserId: admin.authUserId,
  fileName: "nar.xlsx",
  sizeBytes: workbook.byteLength,
  sha256,
  expiresAt: "2099-01-01T00:00:00.000Z",
};
const chunks = () => [
  { chunkIndex: 0, bytes: workbook.slice(0, UPLOAD_CHUNK_BYTES) },
  { chunkIndex: 1, bytes: workbook.slice(UPLOAD_CHUNK_BYTES) },
];

function deps(current: NarImportUploadSession | null = session, staged = chunks()) {
  return {
    repository: {
      createUploadSession: vi.fn(async () => session),
      getUploadSession: vi.fn(async () => current),
      stageUploadChunk: vi.fn(async () => undefined),
      listUploadChunks: vi.fn(async () => staged),
      deleteUploadSession: vi.fn(async () => undefined),
      stageBatch: vi.fn(),
      close: vi.fn(async () => undefined),
    } as unknown as NarImportRepository,
  };
}

describe("createNarImportUploadForActor", () => {
  it("opens a session for an Admin and reports the chunk plan", async () => {
    const d = deps();
    const opened = await createNarImportUploadForActor(
      admin,
      { fileName: "nar.xlsx", sizeBytes: workbook.byteLength, sha256 },
      d,
    );
    expect(opened).toEqual({ sessionId, chunkBytes: UPLOAD_CHUNK_BYTES, chunkCount: 2 });
    expect(d.repository.createUploadSession).toHaveBeenCalledWith(
      expect.objectContaining({
        authUserId: admin.authUserId,
        createdBy: admin.userId,
        fileName: "nar.xlsx",
        sizeBytes: workbook.byteLength,
        sha256,
      }),
    );
  });

  it("refuses a Manager, and a workbook over 25 MB", async () => {
    const d = deps();
    await expect(
      createNarImportUploadForActor(
        actor("Manager"),
        { fileName: "nar.xlsx", sizeBytes: 10, sha256 },
        d,
      ),
    ).rejects.toThrow(/Forbidden: Admin access is required/);
    await expect(
      createNarImportUploadForActor(
        admin,
        { fileName: "nar.xlsx", sizeBytes: 25 * 1024 * 1024 + 1, sha256 },
        d,
      ),
    ).rejects.toThrow(/25 MB|too large/i);
    expect(d.repository.createUploadSession).not.toHaveBeenCalled();
  });
});

describe("stageNarImportChunkForActor", () => {
  it("stores a correctly placed chunk for the session owner", async () => {
    const d = deps();
    await stageNarImportChunkForActor(
      admin,
      { sessionId, chunkIndex: 1, bytes: chunks()[1].bytes },
      d,
    );
    expect(d.repository.stageUploadChunk).toHaveBeenCalledWith({
      sessionId,
      chunkIndex: 1,
      bytes: chunks()[1].bytes,
    });
  });

  it.each([
    ["a non-Admin", actor("Staff"), session, /Forbidden: Admin/],
    ["another Admin's session", actor("Admin", "other-admin"), session, /Forbidden/],
    ["a missing session", admin, null, /not found/i],
    [
      "an expired session",
      admin,
      { ...session, expiresAt: "2000-01-01T00:00:00.000Z" },
      /expired/i,
    ],
  ] as const)("refuses %s before storing", async (_label, who, current, message) => {
    const d = deps(current);
    await expect(
      stageNarImportChunkForActor(who, { sessionId, chunkIndex: 0, bytes: chunks()[0].bytes }, d),
    ).rejects.toThrow(message);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it("refuses an out-of-range index or a chunk that would overrun the declared size", async () => {
    const d = deps();
    await expect(
      stageNarImportChunkForActor(admin, { sessionId, chunkIndex: 2, bytes: new Uint8Array(1) }, d),
    ).rejects.toThrow(/chunk index/i);
    await expect(
      stageNarImportChunkForActor(
        admin,
        { sessionId, chunkIndex: 1, bytes: new Uint8Array(11) },
        d,
      ),
    ).rejects.toThrow(/chunk size/i);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });
});

describe("stageNarImportUploadForActor", () => {
  it("refuses missing chunks before parsing anything", async () => {
    const d = deps(session, [chunks()[0]]);
    await expect(
      stageNarImportUploadForActor(admin, { sessionId, returnYear: 2026 }, d),
    ).rejects.toThrow(/missing/i);
    expect(d.repository.stageBatch).not.toHaveBeenCalled();
    expect(d.repository.deleteUploadSession).not.toHaveBeenCalled();
  });

  it("refuses assembled bytes whose SHA-256 differs from the declared one", async () => {
    const tampered = chunks();
    tampered[1] = { chunkIndex: 1, bytes: new Uint8Array(10) };
    const d = deps(session, tampered);
    await expect(
      stageNarImportUploadForActor(admin, { sessionId, returnYear: 2026 }, d),
    ).rejects.toThrow(/checksum/i);
    expect(d.repository.stageBatch).not.toHaveBeenCalled();
  });

  it("refuses another Admin's session", async () => {
    const d = deps();
    await expect(
      stageNarImportUploadForActor(
        actor("Admin", "other-admin"),
        { sessionId, returnYear: 2026 },
        d,
      ),
    ).rejects.toThrow(/Forbidden/);
    expect(d.repository.listUploadChunks).not.toHaveBeenCalled();
  });

  it("hands the assembled workbook to the unchanged parser (which refuses non-xlsx bytes) and keeps the session for a retry", async () => {
    const d = deps();
    // The synthetic bytes are not a workbook: reaching the parser's refusal
    // proves assembly and checksum passed, and the session survives so a
    // corrected sheet name/year can be retried without resending.
    await expect(
      stageNarImportUploadForActor(admin, { sessionId, returnYear: 2026 }, d),
    ).rejects.toThrow();
    expect(d.repository.listUploadChunks).toHaveBeenCalledWith(sessionId);
    expect(d.repository.deleteUploadSession).not.toHaveBeenCalled();
  });
});

describe("the import request bodies stay under Vercel's 4.5 MB limit", () => {
  const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");
  it("bounds each chunk at the validator and accepts no whole-workbook body", () => {
    expect(source).toContain("bodyBase64: z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH)");
    expect(source).not.toContain("max(MAX_WORKBOOK_BASE64_LENGTH)");
  });
});
