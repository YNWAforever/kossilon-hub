import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import { UPLOAD_CHUNK_BYTES } from "@/lib/chunked-upload";
import type { DocumentAccessSubject } from "./authorization";
import type { DocumentRepository, DocumentUploadIntent, PrivateDocument } from "./repository";
import {
  finalizeStagedDocumentUploadForActor,
  stageDocumentUploadChunkForActor,
  type DocumentOperationDependencies,
} from "./server-fns";
import type { DocumentStorage } from "./types";

/**
 * H5: Vercel refuses request bodies over 4.5 MB, so uploads are sent in 2 MiB
 * chunks staged in Postgres and assembled by finalize. Every chunk call must
 * authorize exactly like finalize, and finalize must still run the original
 * size/checksum checks over the assembled bytes.
 */

const companyId = "10000000-0000-0000-0000-000000000001";
const actor: AuthenticatedActor = {
  authUserId: "client-auth",
  userId: null,
  role: "Client",
  teamId: null,
  active: true,
};

const fileBytes = new Uint8Array(UPLOAD_CHUNK_BYTES * 2 + 3).map((_, index) => index % 253);
fileBytes.set([0x25, 0x50, 0x44, 0x46, 0x2d]); // "%PDF-", as declared
const checksum = createHash("sha256").update(fileBytes).digest("hex");
const chunkAt = (index: number) =>
  fileBytes.slice(index * UPLOAD_CHUNK_BYTES, (index + 1) * UPLOAD_CHUNK_BYTES);

const intent: DocumentUploadIntent = {
  currentVersionId: null,
  id: "30000000-0000-0000-0000-000000000001",
  companyId,
  caseId: "40000000-0000-0000-0000-000000000001",
  documentId: null,
  checklistItemId: null,
  requestedByAuthUserId: actor.authUserId,
  category: "identity",
  fileName: "passport.pdf",
  contentType: "application/pdf",
  expectedSizeBytes: fileBytes.byteLength,
  checksum,
  objectKey: "documents/opaque",
  status: "created",
  scanProviderReference: null,
  scanErrorCode: null,
  scanVerdictSource: null,
  expiresAt: "2099-01-01T00:00:00.000Z",
  quarantineRetentionUntil: null,
} as DocumentUploadIntent;

const document = {
  id: "50000000-0000-0000-0000-000000000001",
  companyId,
  caseId: intent.caseId,
  category: intent.category,
  fileName: intent.fileName,
  objectKey: intent.objectKey,
  contentType: intent.contentType,
  sizeBytes: intent.expectedSizeBytes,
  checksum,
  uploadStatus: "quarantined",
  scanVerdictSource: null,
  reviewStatus: "pending",
  uploadedBy: null,
  uploadedAt: "2026-07-12T00:00:00.000Z",
} as PrivateDocument;

const subject: DocumentAccessSubject = {
  companyId,
  companyTeamId: null,
  caseId: intent.caseId,
  caseOwnerId: null,
  caseReviewerId: null,
};

function dependencies(
  staged: { chunkIndex: number; bytes: Uint8Array }[] = [],
  intentOverrides: Partial<DocumentUploadIntent> = {},
) {
  const current = { ...intent, ...intentOverrides };
  return {
    repository: {
      getUploadIntent: vi.fn(async () => current),
      finalizeUploadIntent: vi.fn(async () => document),
      getDocument: vi.fn(async () => ({ ...document, currentVersionId: null })),
      getIntentAccessSubject: vi.fn(async () => subject),
      stageUploadChunk: vi.fn(async () => undefined),
      listUploadChunks: vi.fn(async () => staged),
      deleteUploadChunks: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
    } as unknown as DocumentRepository,
    storage: {
      put: vi.fn(async () => ({
        objectKey: intent.objectKey,
        checksum,
        contentType: intent.contentType,
        sizeBytes: intent.expectedSizeBytes,
      })),
      get: vi.fn(),
      head: vi.fn(),
      delete: vi.fn(),
    } as unknown as DocumentStorage,
    createScanner: vi.fn(),
    authorizeDocument: vi.fn(async () => undefined),
  } satisfies DocumentOperationDependencies;
}

describe("stageDocumentUploadChunkForActor", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("stores a correctly placed chunk after the same authorization finalize performs", async () => {
    const d = dependencies();
    const result = await stageDocumentUploadChunkForActor(
      actor,
      { intentId: intent.id, chunkIndex: 1, bytes: chunkAt(1) },
      d,
    );
    expect(result).toEqual({ intentId: intent.id, chunkIndex: 1, chunkCount: 3 });
    expect(d.authorizeDocument).toHaveBeenCalledWith(actor, subject);
    expect(d.repository.stageUploadChunk).toHaveBeenCalledWith({
      intentId: intent.id,
      chunkIndex: 1,
      bytes: chunkAt(1),
    });
  });

  it("refuses another user's intent before storing anything", async () => {
    const d = dependencies([], { requestedByAuthUserId: "someone-else" });
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 0, bytes: chunkAt(0) },
        d,
      ),
    ).rejects.toThrow(/Forbidden: upload intent belongs to another user/);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it("refuses when company access was revoked", async () => {
    const d = dependencies();
    vi.mocked(d.authorizeDocument).mockRejectedValue(new Error("Forbidden: no membership."));
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 0, bytes: chunkAt(0) },
        d,
      ),
    ).rejects.toThrow(/Forbidden/);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it("refuses an inactive actor", async () => {
    const d = dependencies();
    await expect(
      stageDocumentUploadChunkForActor(
        { ...actor, active: false },
        { intentId: intent.id, chunkIndex: 0, bytes: chunkAt(0) },
        d,
      ),
    ).rejects.toThrow(/Forbidden/);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it.each([
    ["a finalized intent", { documentId: document.id, status: "quarantined" as const }],
    ["an expired status", { status: "expired" as const }],
    ["a lapsed expiry", { expiresAt: "2000-01-01T00:00:00.000Z" }],
  ])("refuses %s", async (_label, overrides) => {
    const d = dependencies([], overrides);
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 0, bytes: chunkAt(0) },
        d,
      ),
    ).rejects.toThrow(/cannot accept|expired/i);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it("refuses an out-of-range index or a mis-sized chunk before storing it", async () => {
    const d = dependencies();
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 3, bytes: Uint8Array.from([1]) },
        d,
      ),
    ).rejects.toThrow(/chunk index/i);
    // Over-long final chunk: would push staged bytes past the declared size.
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 2, bytes: new Uint8Array(4) },
        d,
      ),
    ).rejects.toThrow(/chunk size/i);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });

  it("respects an operating profile that disables intake", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot;unrecognised");
    const d = dependencies();
    await expect(
      stageDocumentUploadChunkForActor(
        actor,
        { intentId: intent.id, chunkIndex: 0, bytes: chunkAt(0) },
        d,
      ),
    ).rejects.toThrow(/operating profile.*upload/i);
    expect(d.repository.stageUploadChunk).not.toHaveBeenCalled();
  });
});

describe("finalizeStagedDocumentUploadForActor", () => {
  const all = () => [0, 1, 2].map((chunkIndex) => ({ chunkIndex, bytes: chunkAt(chunkIndex) }));

  it("assembles the staged chunks, stores the exact bytes and then drops the staging rows", async () => {
    const d = dependencies([all()[2], all()[0], all()[1]]);
    expect(await finalizeStagedDocumentUploadForActor(actor, intent.id, d)).toEqual(document);
    expect(d.storage.put).toHaveBeenCalledTimes(1);
    const stored = vi.mocked(d.storage.put).mock.calls[0][0];
    expect(Array.from(new Uint8Array(stored.body))).toEqual(Array.from(fileBytes));
    expect(d.repository.finalizeUploadIntent).toHaveBeenCalledTimes(1);
    expect(d.repository.deleteUploadChunks).toHaveBeenCalledWith(intent.id);
  });

  it("refuses missing chunks without storing or deleting anything", async () => {
    const d = dependencies([all()[0], all()[2]]);
    await expect(finalizeStagedDocumentUploadForActor(actor, intent.id, d)).rejects.toThrow(
      /missing/i,
    );
    expect(d.storage.put).not.toHaveBeenCalled();
    expect(d.repository.deleteUploadChunks).not.toHaveBeenCalled();
  });

  it("still enforces the intent checksum over the assembled bytes", async () => {
    const tampered = all();
    tampered[1] = { chunkIndex: 1, bytes: new Uint8Array(UPLOAD_CHUNK_BYTES) };
    const d = dependencies(tampered);
    await expect(finalizeStagedDocumentUploadForActor(actor, intent.id, d)).rejects.toThrow(
      /checksum does not match/,
    );
    expect(d.storage.put).not.toHaveBeenCalled();
  });

  it("refuses another user's intent before reading staged bytes", async () => {
    const d = dependencies(all(), { requestedByAuthUserId: "someone-else" });
    await expect(finalizeStagedDocumentUploadForActor(actor, intent.id, d)).rejects.toThrow(
      /Forbidden/,
    );
    expect(d.repository.listUploadChunks).not.toHaveBeenCalled();
  });

  it("refuses an expired intent", async () => {
    const d = dependencies(all(), { expiresAt: "2000-01-01T00:00:00.000Z" });
    await expect(finalizeStagedDocumentUploadForActor(actor, intent.id, d)).rejects.toThrow(
      /expired/i,
    );
    expect(d.storage.put).not.toHaveBeenCalled();
  });

  it("returns the committed document on a replay after receipt, with no chunks needed", async () => {
    const versionId = "71000000-0000-4000-8000-000000000001";
    const d = dependencies([], {
      documentId: document.id,
      status: "quarantined",
      currentVersionId: versionId,
    });
    vi.mocked(d.repository.getDocument).mockResolvedValue({
      ...document,
      currentVersionId: versionId,
    });
    const result = await finalizeStagedDocumentUploadForActor(actor, intent.id, d);
    expect(result).toMatchObject({ id: document.id });
    expect(d.storage.put).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
    // Re-authorized after the readback, like the original replay branch.
    expect(vi.mocked(d.authorizeDocument).mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the request bodies stay under Vercel's 4.5 MB limit", () => {
  const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");

  it("bounds the chunk body at the validator and no longer accepts a whole-file body", () => {
    expect(source).toContain("z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH)");
    expect(source).not.toContain("bodyBase64: z.string().min(1).max(MAX_UPLOAD_BASE64_LENGTH)");
  });
});
