import { sniffContentType } from "./analysis-checks";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStaffAccess } from "@/features/auth/authorization";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { ProviderMode } from "@/server/provider-mode";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import type { DocumentScannerConfig, R2BucketLike } from "@/server/runtime-env";
import {
  assertStaffDocumentAccess,
  documentScopeForStaffActor,
  type StaffDocumentScope,
  type DocumentAccessSubject,
} from "./authorization";
import { createLiveDocumentScanner } from "./live-scanner";
import { getLocalMemoryR2Bucket } from "./local-r2";
import type {
  DocumentRepository,
  DocumentRecoveryRequest,
  DocumentListFilters,
  DocumentUploadIntent,
  PrivateDocument,
} from "./repository";
import {
  assertDocumentServable,
  canApproveDocument,
  canReturnDocument,
  documentSafetyOf,
} from "./safety";
import { createDeterministicDocumentScanner } from "./scanner";
import { cleanupExpiredUploadObjects } from "./expiry-cleanup";
import { DOCUMENT_CATEGORIES, type DocumentStorage, type IdentifiedDocumentScanner } from "./types";
import {
  createDocumentStorage,
  createLazyDocumentStorage,
  createOpaqueDocumentKey,
} from "./storage";
import { DocumentVersionConflictError, withDocumentVersionConflict } from "./version-conflict";
import { documentSearchFields } from "./list-filters";
import {
  UPLOAD_CHUNK_BASE64_LENGTH,
  assembleUploadChunks,
  assertUploadChunkPlacement,
  base64ToBytes,
  bytesToBase64,
  uploadChunkCount,
} from "@/lib/chunked-upload";
import { DOWNLOAD_SLICE_BYTES, documentSliceCount } from "@/lib/chunked-download";

export function createDocumentStorageForProviderMode(
  providerMode: ProviderMode,
  liveBucket?: R2BucketLike,
): DocumentStorage {
  if (providerMode === "local") {
    return createDocumentStorage(getLocalMemoryR2Bucket());
  }
  if (!liveBucket) throw new Error("Live document storage requires an R2 bucket.");
  return createDocumentStorage(liveBucket);
}

/**
 * The one place a scanner is chosen.
 *
 * `loadDefaultDocumentContext` used to call `createDeterministicDocumentScanner()`
 * unconditionally, including in live mode, so real malware was marked available.
 * Mirrors createDocumentStorageForProviderMode's shape above so the two cannot
 * drift apart.
 *
 * Live throws rather than falling back. A missing scanner has to block release,
 * never grant it, and a silent downgrade to a fixed-response scanner is exactly
 * the failure this function exists to make impossible.
 */
export function createDocumentScannerForProviderMode(
  providerMode: ProviderMode,
  options: { config?: DocumentScannerConfig | null; storage?: DocumentStorage } = {},
): IdentifiedDocumentScanner {
  if (providerMode === "live") {
    if (!options.config) {
      throw new Error(
        "Live document scanning requires DOCUMENT_SCANNER_URL and DOCUMENT_SCANNER_API_KEY.",
      );
    }
    if (!options.storage) throw new Error("Live document scanning requires document storage.");
    return createLiveDocumentScanner({ config: options.config, storage: options.storage });
  }
  // local and simulated both get the fixed-response scanner, and both record
  // 'deterministic' on every verdict, so a row written in either mode is
  // self-describing rather than something an auditor has to infer later.
  return createDeterministicDocumentScanner();
}

export type DocumentOperationDependencies = {
  repository: DocumentRepository;
  storage: DocumentStorage;
  /**
   * A factory, not an instance, and that is the whole point.
   *
   * This used to be built eagerly for every request. In live mode
   * createDocumentScannerForProviderMode throws with no config -- correctly, so
   * a missing scanner can never silently downgrade to the fixed-response one --
   * and DOCUMENT_SCANNER_* is unset under BLOCKED_INTEGRATION:
   * malware-scanner-provider. The throw happened before any handler body, so
   * createDocumentUploadIntent, finalizeDocumentUpload, listDocuments,
   * downloadDocument and reviewDocument all returned 500 in a live deployment.
   *
   * A blocked scanner must disable scanning, not the entire documents feature.
   * The identical mistake was already found and fixed on the cron path; see the
   * comment on createScanWorker in src/server/maintenance.ts. Deferring
   * construction means only the operation that genuinely needs a verdict is
   * refused.
   */
  createScanner(): IdentifiedDocumentScanner;
  /**
   * Replaces the old `authorizeCompany(actor, companyId)`, which for any
   * non-Client actor was exactly `assertStaffAccess` -- "is this an active staff
   * account", with no notion of which company. The subject carries the
   * authoritative team and case assignment, loaded server-side, so a by-ID
   * operation can no longer reach what the list would have hidden.
   */
  authorizeDocument(actor: AuthenticatedActor, subject: DocumentAccessSubject): Promise<void>;
  /** The signed-in client's own active companies, resolved from the request. */
  listClientCompanyIds?(): Promise<string[]>;
};

export const createDocumentContextForRequest = createServerOnlyFn(async (request: Request) => {
  const [
    { requireActor, requireClientCompanyAccess, listActiveClientCompanyIds },
    { createDocumentRepository },
    { getDocumentsBucketBinding, getDocumentScannerConfig },
    { currentProviderMode },
  ] = await Promise.all([
    import("@/features/auth/neon-auth-server"),
    import("./repository"),
    import("@/server/runtime-env"),
    import("@/server/provider-mode"),
  ]);
  const actor = await requireActor(request);
  const repository = createDocumentRepository();
  const providerMode = currentProviderMode();
  // Resolved on first use, so metadata-only reads still work without a bucket.
  const storage = createLazyDocumentStorage(() =>
    createDocumentStorageForProviderMode(
      providerMode,
      providerMode === "live" ? getDocumentsBucketBinding() : undefined,
    ),
  );
  return {
    actor,
    dependencies: {
      repository,
      storage,
      createScanner: () =>
        createDocumentScannerForProviderMode(providerMode, {
          config: providerMode === "live" ? getDocumentScannerConfig() : null,
          storage,
        }),
      authorizeDocument: async (candidate: AuthenticatedActor, subject: DocumentAccessSubject) => {
        // Re-read database authority even during a long storage/scan request.
        const current = await requireActor(request);
        if (
          !current.active ||
          current.authUserId !== candidate.authUserId ||
          current.userId !== candidate.userId ||
          current.role !== candidate.role ||
          current.teamId !== candidate.teamId
        )
          throw new Error("Forbidden: document actor authority changed; reload your session.");
        if (candidate.role === "Client") {
          // Membership is a database fact, so it stays with the request-scoped
          // resolver. A client's reach is their company list and nothing else --
          // team and case assignment are staff concepts.
          await requireClientCompanyAccess(request, subject.companyId);
          return;
        }
        assertStaffDocumentAccess(current, subject);
      },
      listClientCompanyIds: () => listActiveClientCompanyIds(request),
    } satisfies DocumentOperationDependencies,
  };
});

export const loadDefaultDocumentContext = createServerOnlyFn(async () => {
  const { getRequest } = await import("@tanstack/react-start/server");
  return createDocumentContextForRequest(getRequest());
});

/**
 * Resolve the authoritative scope of a document and authorize against it.
 *
 * The subject is always loaded here, never accepted from the caller: an
 * authorization check that trusts a client-supplied company or case id is not a
 * check. "Not found" is used for a missing row so a probe cannot distinguish an
 * id that does not exist from one the actor may not see.
 */
async function authorizeDocumentById(
  actor: AuthenticatedActor,
  documentId: string,
  dependencies: Pick<DocumentOperationDependencies, "repository" | "authorizeDocument">,
): Promise<void> {
  if (!actor.active) throw new Error("Forbidden: inactive users cannot access documents.");
  const subject = await dependencies.repository.getDocumentAccessSubject(documentId);
  if (!subject) throw new Error("Document not found.");
  await dependencies.authorizeDocument(actor, subject);
}

async function authorizeIntentById(
  actor: AuthenticatedActor,
  intentId: string,
  dependencies: Pick<DocumentOperationDependencies, "repository" | "authorizeDocument">,
): Promise<void> {
  if (!actor.active) throw new Error("Forbidden: inactive users cannot access documents.");
  const subject = await dependencies.repository.getIntentAccessSubject(intentId);
  if (!subject) throw new Error("Upload intent not found.");
  await dependencies.authorizeDocument(actor, subject);
}

async function authorizeCompanyScope(
  actor: AuthenticatedActor,
  input: { companyId: string; caseId?: string | null },
  dependencies: Pick<DocumentOperationDependencies, "repository" | "authorizeDocument">,
): Promise<void> {
  if (!actor.active) throw new Error("Forbidden: inactive users cannot access documents.");
  const subject = await dependencies.repository.getCompanyAccessSubject(
    input.companyId,
    input.caseId ?? null,
  );
  if (!subject) throw new Error("Company not found.");
  await dependencies.authorizeDocument(actor, subject);
}

async function withDefaultDocumentContext<T>(
  handler: (actor: AuthenticatedActor, dependencies: DocumentOperationDependencies) => Promise<T>,
): Promise<T> {
  const { actor, dependencies } = await loadDefaultDocumentContext();
  try {
    return await withDocumentVersionConflict(() => handler(actor, dependencies));
  } finally {
    await dependencies.repository.close();
  }
}

async function sha256Hex(body: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", Uint8Array.from(body).buffer);
  return Array.from(new Uint8Array(digest), (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

// Keep the repository (and SQL client module) behind the server-only boundary,
// just like createDocumentContextForRequest's lazy repository import.
const committedUploadDocument = createServerOnlyFn(
  async (intent: DocumentUploadIntent, document: PrivateDocument | null) => {
    const assertCommittedUploadMatchesDocument: typeof import("./repository").assertCommittedUploadMatchesDocument =
      (await import("./repository")).assertCommittedUploadMatchesDocument;
    assertCommittedUploadMatchesDocument(intent, document);
    return document;
  },
);

export async function createDocumentUploadIntentForActor(
  actor: AuthenticatedActor,
  input: {
    companyId: string;
    caseId?: string;
    checklistItemId?: string;
    replacementDocumentId?: string;
    uploadRequestId?: string;
    recovery?: DocumentRecoveryRequest;
    category: (typeof DOCUMENT_CATEGORIES)[number];
    fileName: string;
    contentType: string;
    sizeBytes: number;
    checksum: string;
  },
  dependencies: DocumentOperationDependencies,
) {
  if (currentOperatingProfile().allows.documentUploadIntake === "disabled") {
    throw new Error("Operating profile does not allow document uploads.");
  }
  if (input.uploadRequestId !== undefined) {
    z.string().guid().parse(input.uploadRequestId);
    if (input.recovery) throw new Error("Recovery cannot include an upload request ID.");
  }
  if (input.recovery) assertStaffAccess(actor);
  await authorizeCompanyScope(actor, input, dependencies);
  let recoveryObjectState: "missing" | undefined;
  let recoveryObjectObservedAt: string | undefined;
  if (input.recovery) {
    await authorizeDocumentById(actor, input.recovery.documentId, dependencies);
    const source = await dependencies.repository.getDocumentRecoveryPreview(
      input.recovery.documentId,
    );
    if (!source) throw new Error("Document not found.");
    if (source.availability === "available") {
      const observation = await inspectRecoveryObject(source.objectKey, dependencies.storage);
      if (observation.state === "unknown" || observation.state === "not_checked")
        throw new Error(
          "Object availability is unknown; obtain storage owner evidence before recovery.",
        );
      if (observation.state !== "missing")
        throw new Error("Object is present; review its evidence before recovery.");
      recoveryObjectState = "missing";
      recoveryObjectObservedAt = new Date().toISOString();
    }
  }
  return dependencies.repository.createUploadIntent({
    companyId: input.companyId,
    caseId: input.caseId,
    // Scoped against the case inside createUploadIntent's own transaction, so a
    // client-supplied item id from another company's case cannot satisfy this
    // one's requirement.
    checklistItemId: input.checklistItemId,
    replacementDocumentId: input.replacementDocumentId,
    recovery: input.recovery,
    recoveryApprovedBy: input.recovery ? actor.userId! : undefined,
    recoveryObjectState,
    recoveryObjectObservedAt,
    requestedByAuthUserId: actor.authUserId,
    category: input.category,
    fileName: input.fileName,
    contentType: input.contentType,
    expectedSizeBytes: input.sizeBytes,
    checksum: input.checksum,
    // The authenticated actor comes only from the request resolver. Hash both
    // values so storage paths disclose neither actor nor client request IDs.
    objectKey: input.uploadRequestId
      ? `documents/request-${await sha256Hex(new TextEncoder().encode(JSON.stringify([actor.authUserId, input.uploadRequestId.toLowerCase()])))}`
      : createOpaqueDocumentKey(input),
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
}

async function inspectRecoveryObject(objectKey: string, storage: DocumentStorage) {
  if (!storage.inspect) return { state: "not_checked" as const };
  try {
    return await storage.inspect(objectKey);
  } catch {
    return { state: "unknown" as const };
  }
}

export async function previewDocumentRecoveryForActor(
  actor: AuthenticatedActor,
  documentId: string,
  dependencies: DocumentOperationDependencies,
) {
  assertStaffAccess(actor);
  await authorizeDocumentById(actor, documentId, dependencies);
  const preview = await dependencies.repository.getDocumentRecoveryPreview(documentId);
  if (!preview) throw new Error("Document not found.");
  const { objectKey, ...publicPreview } = preview;
  const observation = await inspectRecoveryObject(objectKey, dependencies.storage);
  return {
    ...publicPreview,
    availability:
      observation.state === "missing" ? ("missing_object" as const) : publicPreview.availability,
    objectAvailability: observation.state,
  };
}

/** A read-only persisted receipt; never transmits bytes or resumes a write. */
export async function readDocumentUploadReceiptForActor(
  actor: AuthenticatedActor,
  intentId: string,
  dependencies: DocumentOperationDependencies,
) {
  assertStaffAccess(actor);
  await authorizeIntentById(actor, intentId, dependencies);
  const intent = await dependencies.repository.getUploadIntent(intentId);
  if (!intent || intent.id !== intentId) throw new Error("Upload intent not found.");
  if (intent.requestedByAuthUserId !== actor.authUserId)
    throw new Error("Forbidden: upload intent belongs to another user.");
  if (!intent.documentId) return { intentId, state: "unconfirmed" as const };
  await committedUploadDocument(
    intent,
    await dependencies.repository.getDocument(intent.documentId),
  );
  await authorizeIntentById(actor, intentId, dependencies);
  // Do not expose storage keys, bytes, checksums or scanner/provider internals.
  return { intentId, state: "received" as const, documentId: intent.documentId };
}

export type OpenDocumentRecoveryLookup =
  | { state: "absent" }
  | { state: "blocked" }
  | { state: "open"; intentId: string; receiptState: "unconfirmed" }
  | {
      state: "open";
      intentId: string;
      receiptState: "received";
      documentId: string;
    };

/**
 * Read-only lookup of the one open recovery for a source document.
 * It does not create or finalise an intent, and it does not accept uploadRequestId.
 */
export async function readOpenDocumentRecoveryForActor(
  actor: AuthenticatedActor,
  input: {
    documentId: string;
    fileName?: string;
    contentType?: string;
    sizeBytes?: number;
    checksum?: string;
  },
  dependencies: DocumentOperationDependencies,
): Promise<OpenDocumentRecoveryLookup> {
  const data = readOpenDocumentRecoverySchema.parse(input);
  assertStaffAccess(actor);
  await authorizeDocumentById(actor, data.documentId, dependencies);
  const prior = await dependencies.repository.findOpenDocumentRecoveryIntent(data.documentId);
  if (!prior) return { state: "absent" };
  if (prior.requestedByAuthUserId !== actor.authUserId) return { state: "blocked" };
  if (
    data.checksum !== undefined &&
    (prior.checksum !== data.checksum ||
      prior.expectedSizeBytes !== data.sizeBytes ||
      prior.fileName !== data.fileName ||
      prior.contentType !== data.contentType)
  ) {
    return { state: "blocked" };
  }
  const intent = await dependencies.repository.getUploadIntent(prior.id);
  if (!intent || intent.id !== prior.id) throw new Error("Upload intent not found.");
  if (intent.requestedByAuthUserId !== actor.authUserId) return { state: "blocked" };
  if (!intent.documentId) {
    return { state: "open", intentId: intent.id, receiptState: "unconfirmed" };
  }
  await committedUploadDocument(
    intent,
    await dependencies.repository.getDocument(intent.documentId),
  );
  await authorizeIntentById(actor, intent.id, dependencies);
  return {
    state: "open",
    intentId: intent.id,
    receiptState: "received",
    documentId: intent.documentId,
  };
}

export async function finalizeDocumentUploadForActor(
  actor: AuthenticatedActor,
  intentId: string,
  body: Uint8Array,
  dependencies: DocumentOperationDependencies,
) {
  if (currentOperatingProfile().allows.documentUploadIntake === "disabled") {
    throw new Error("Operating profile does not allow document uploads.");
  }
  const intent = await dependencies.repository.getUploadIntent(intentId);
  if (!intent) throw new Error("Upload intent not found.");
  await authorizeIntentById(actor, intentId, dependencies);
  if (intent.requestedByAuthUserId !== actor.authUserId) {
    throw new Error("Forbidden: upload intent belongs to another user.");
  }
  if (body.byteLength !== intent.expectedSizeBytes)
    throw new Error("Uploaded size does not match intent.");
  if ((await sha256Hex(body)) !== intent.checksum)
    throw new Error("Uploaded checksum does not match intent.");
  if (intent.documentId) {
    const document = await committedUploadDocument(
      intent,
      await dependencies.repository.getDocument(intent.documentId),
    );
    // Recheck authority after asynchronous readback; a replay never bypasses
    // a membership revocation or actor change while the operation was pending.
    await authorizeIntentById(actor, intentId, dependencies);
    return document;
  }
  if (intent.status !== "created") throw new Error("Upload intent cannot be finalized.");
  if (Date.parse(intent.expiresAt) <= Date.now()) throw new Error("Upload intent expired.");
  // The scanner refuses these bytes for good, long after the sender has left and
  // with nobody told. Say so now, while they can still choose the right file.
  if (sniffContentType(new Uint8Array(body).subarray(0, 16)) !== intent.contentType)
    throw new Error("Content type does not match the file contents.");
  await dependencies.storage.put({
    objectKey: intent.objectKey,
    body,
    checksum: intent.checksum,
    contentType: intent.contentType,
    sizeBytes: intent.expectedSizeBytes,
  });
  await authorizeIntentById(actor, intentId, dependencies);
  return dependencies.repository.finalizeUploadIntent({
    intentId,
    uploadedBy: actor.userId,
    source: actor.role === "Client" ? "client" : "staff",
  });
}

/**
 * One chunk of a chunked upload (H5). Vercel Functions refuse request bodies
 * over 4.5 MB, so the browser sends the file in 2 MiB chunks that are staged in
 * Postgres until finalize assembles them.
 *
 * Authorizes exactly as finalize does -- operating profile, intent access
 * subject, intent ownership -- and only while the intent is still open. The
 * chunk's placement is validated before anything is stored, which keeps the
 * staged total within the declared size; a re-sent index overwrites its slot.
 */
export async function stageDocumentUploadChunkForActor(
  actor: AuthenticatedActor,
  input: { intentId: string; chunkIndex: number; bytes: Uint8Array },
  dependencies: DocumentOperationDependencies,
) {
  if (currentOperatingProfile().allows.documentUploadIntake === "disabled") {
    throw new Error("Operating profile does not allow document uploads.");
  }
  const intent = await dependencies.repository.getUploadIntent(input.intentId);
  if (!intent) throw new Error("Upload intent not found.");
  await authorizeIntentById(actor, input.intentId, dependencies);
  if (intent.requestedByAuthUserId !== actor.authUserId) {
    throw new Error("Forbidden: upload intent belongs to another user.");
  }
  if (intent.documentId || intent.status !== "created")
    throw new Error("Upload intent cannot accept more data.");
  if (Date.parse(intent.expiresAt) <= Date.now()) throw new Error("Upload intent expired.");
  assertUploadChunkPlacement({
    totalBytes: intent.expectedSizeBytes,
    chunkIndex: input.chunkIndex,
    byteLength: input.bytes.byteLength,
  });
  // The insert re-checks that the intent is open in SQL, so a chunk racing a
  // finalize or the expiry sweep is refused rather than orphaned.
  await dependencies.repository.stageUploadChunk({
    intentId: input.intentId,
    chunkIndex: input.chunkIndex,
    bytes: input.bytes,
  });
  return {
    intentId: input.intentId,
    chunkIndex: input.chunkIndex,
    chunkCount: uploadChunkCount(intent.expectedSizeBytes),
  };
}

/**
 * Finalize a chunked upload: assemble the staged chunks in order (refusing a
 * gap, an extra chunk or a size mismatch), then run finalizeDocumentUploadForActor
 * unchanged -- the same size and SHA-256 checks, authorization and storage PUT.
 * Staged rows are dropped only after a successful finalize; on failure they stay
 * so the client can resend just what is needed, and the expiry sweep removes
 * them if it never does.
 */
export async function finalizeStagedDocumentUploadForActor(
  actor: AuthenticatedActor,
  intentId: string,
  dependencies: DocumentOperationDependencies,
) {
  if (currentOperatingProfile().allows.documentUploadIntake === "disabled") {
    throw new Error("Operating profile does not allow document uploads.");
  }
  const intent = await dependencies.repository.getUploadIntent(intentId);
  if (!intent) throw new Error("Upload intent not found.");
  await authorizeIntentById(actor, intentId, dependencies);
  if (intent.requestedByAuthUserId !== actor.authUserId) {
    throw new Error("Forbidden: upload intent belongs to another user.");
  }
  if (intent.documentId) {
    // Replay after a receipt the client never saw. Same readback and re-check
    // as finalizeDocumentUploadForActor's replay branch; the bytes were already
    // verified and stored when the document was committed.
    const document = await committedUploadDocument(
      intent,
      await dependencies.repository.getDocument(intent.documentId),
    );
    await authorizeIntentById(actor, intentId, dependencies);
    await dependencies.repository.deleteUploadChunks(intentId);
    return document;
  }
  if (intent.status !== "created") throw new Error("Upload intent cannot be finalized.");
  if (Date.parse(intent.expiresAt) <= Date.now()) throw new Error("Upload intent expired.");
  const body = assembleUploadChunks(
    await dependencies.repository.listUploadChunks(intentId),
    intent.expectedSizeBytes,
  );
  const document = await finalizeDocumentUploadForActor(actor, intentId, body, dependencies);
  await dependencies.repository.deleteUploadChunks(intentId);
  return document;
}

export async function scanQuarantinedDocumentForActor(
  actor: AuthenticatedActor,
  intentId: string,
  dependencies: DocumentOperationDependencies,
) {
  if (!currentOperatingProfile().allows.documentScanRelease) {
    throw new Error("Operating profile does not allow document scan release.");
  }
  // Was `assertStaffAccess(actor)` and nothing else: any active staff account
  // could drive any company's scan lifecycle by passing an intent id.
  await authorizeIntentById(actor, intentId, dependencies);
  const intent = await dependencies.repository.getUploadIntent(intentId);
  if (!intent) throw new Error("Upload intent not found.");
  if (intent.status !== "quarantined") throw new Error("Document is not quarantined.");
  if (!intent.currentVersionId) throw new Error("Document version is missing; review its lineage.");
  const stored = await dependencies.storage.head(intent.objectKey);
  if (
    !stored ||
    stored.checksum !== intent.checksum ||
    stored.sizeBytes !== intent.expectedSizeBytes ||
    stored.contentType !== intent.contentType
  ) {
    throw new Error("Stored object metadata does not match the upload intent.");
  }
  // Built here, so a deployment with no scanner refuses this operation and only
  // this one.
  const scanner = dependencies.createScanner();
  const result = await scanner.scan({
    documentVersionId: intent.currentVersionId,
    objectKey: intent.objectKey,
    checksum: intent.checksum,
    contentType: intent.contentType,
    fileName: intent.fileName,
  });
  // The verdict records which scanner produced it, and is applied only while the
  // intent still carries the checksum that was scanned -- a late answer about
  // superseded bytes is history, never a current status.
  return dependencies.repository.recordScanResult(intent.id, result, {
    verdictSource: scanner.verdictSource,
    expectedChecksum: intent.checksum,
    expectedVersionId: intent.currentVersionId,
  });
}

export async function downloadDocumentForActor(
  actor: AuthenticatedActor,
  documentId: string,
  dependencies: DocumentOperationDependencies,
  expectedVersionId?: string,
) {
  const document = await dependencies.repository.getDocument(documentId);
  if (!document) throw new Error("Document not found.");
  await authorizeDocumentById(actor, documentId, dependencies);
  if (expectedVersionId && document.currentVersionId !== expectedVersionId)
    throw new DocumentVersionConflictError("Document version changed; reload the current proof.");
  // Scan safety, not business review status. A pending-review document that a
  // real scanner passed is exactly what a reviewer must be able to open; a
  // document whose only "clean" came from the deterministic test scanner is not
  // safe to serve however long ago it was approved.
  assertDocumentServable(actor, documentSafetyOf(document));
  if (
    !document.currentVersionId ||
    document.scannedVersionId !== document.currentVersionId ||
    document.verifiedChecksum !== document.checksum
  )
    throw new Error("Document scan is not bound to the current version checksum.");
  const stored = await dependencies.storage.get(document.objectKey);
  if (!stored) throw new Error("Authorized document object was not found.");
  if (
    stored.checksum !== document.checksum ||
    stored.sizeBytes !== document.sizeBytes ||
    stored.body.byteLength !== document.sizeBytes ||
    stored.contentType !== document.contentType
  ) {
    throw new Error("Stored object metadata does not match document metadata.");
  }
  const hash = await crypto.subtle.digest("SHA-256", stored.body);
  const checksum = Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (checksum !== document.verifiedChecksum) throw new Error("Stored document checksum changed.");
  // Re-authorize and re-read after asynchronous storage work. A replaced version
  // or revoked membership never returns the old content to the caller.
  await authorizeDocumentById(actor, documentId, dependencies);
  const current = await dependencies.repository.getDocument(documentId);
  if (
    !current ||
    current.currentVersionId !== document.currentVersionId ||
    current.scannedVersionId !== document.currentVersionId ||
    current.checksum !== checksum ||
    current.verifiedChecksum !== checksum ||
    current.objectKey !== document.objectKey
  )
    throw new DocumentVersionConflictError("Document version changed; reload the current proof.");
  assertDocumentServable(actor, documentSafetyOf(current));
  return { document, body: stored.body };
}

/**
 * One ~2 MiB slice of a document (large downloads). Vercel Functions also cap a
 * response at 4.5 MB, so a 10 MB upload could be stored but never downloaded in
 * one response. Each slice request runs the whole of downloadDocumentForActor:
 * authorization, scan/version binding, a full SHA-256 of the stored object
 * against the verified checksum, and the post-read re-authorization. Reading the
 * whole object server-side per slice costs a few extra R2 reads (outbound size
 * is not limited) but means a slice is never served from bytes that were not
 * verified on that same request. Slices after the first must name the version
 * the first slice returned, so a replacement mid-download is a version conflict
 * rather than a file stitched from two versions.
 */
export async function downloadDocumentSliceForActor(
  actor: AuthenticatedActor,
  input: { documentId: string; sliceIndex: number; expectedVersionId?: string },
  dependencies: DocumentOperationDependencies,
) {
  if (input.sliceIndex > 0 && !input.expectedVersionId)
    throw new Error("A later download slice must name the version of the first slice.");
  const { document, body } = await downloadDocumentForActor(
    actor,
    input.documentId,
    dependencies,
    input.expectedVersionId,
  );
  const bytes = new Uint8Array(body);
  const sliceCount = documentSliceCount(bytes.byteLength);
  if (input.sliceIndex >= sliceCount)
    throw new Error("Download slice index is outside the document.");
  const start = input.sliceIndex * DOWNLOAD_SLICE_BYTES;
  return {
    documentId: document.id,
    versionId: document.currentVersionId!,
    fileName: document.fileName,
    contentType: document.contentType,
    sizeBytes: bytes.byteLength,
    checksum: document.verifiedChecksum!,
    sliceIndex: input.sliceIndex,
    sliceCount,
    bodyBase64: bytesToBase64(bytes.subarray(start, start + DOWNLOAD_SLICE_BYTES)),
  };
}

export type DocumentScope = StaffDocumentScope;

export function documentFiltersForActor(actor: AuthenticatedActor): DocumentScope {
  return documentScopeForStaffActor(actor);
}

export async function listDocumentsForActor(
  actor: AuthenticatedActor,
  filters: { companyId?: string; caseId?: string },
  dependencies: Pick<DocumentOperationDependencies, "repository" | "authorizeDocument">,
) {
  if (!actor.active) throw new Error("Forbidden: inactive users cannot list documents.");
  if (actor.role === "Client") {
    if (!filters.companyId) throw new Error("Client document lists require a company ID.");
    await authorizeCompanyScope(actor, { companyId: filters.companyId }, dependencies);
    return dependencies.repository.listDocuments({ ...filters, includeFixtures: false });
  }

  const scope = documentFiltersForActor(actor);
  return dependencies.repository.listDocuments({ ...filters, ...scope, includeFixtures: false });
}
export async function listDocumentPageForActor(
  actor: AuthenticatedActor,
  filters: Omit<DocumentListFilters, "id" | "teamId" | "assignedUserId" | "companyIds">,
  dependencies: Pick<
    DocumentOperationDependencies,
    "repository" | "authorizeDocument" | "listClientCompanyIds"
  >,
) {
  if (!actor.active) throw new Error("Forbidden: inactive users cannot list documents.");
  if (actor.role === "Client") {
    if (!filters.companyId) {
      // No company named means "all of mine". The list comes from the request's
      // memberships, so there is no company ID for a client to tamper with.
      const companyIds = (await dependencies.listClientCompanyIds?.()) ?? [];
      if (companyIds.length === 0) return { documents: [], nextCursor: null };
      return dependencies.repository.listDocumentPage({
        ...filters,
        companyIds,
        includeFixtures: false,
      });
    }
    await authorizeCompanyScope(actor, { companyId: filters.companyId }, dependencies);
    return dependencies.repository.listDocumentPage({ ...filters, includeFixtures: false });
  }
  return dependencies.repository.listDocumentPage({
    ...filters,
    ...documentFiltersForActor(actor),
    includeFixtures: false,
  });
}

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Upload bodies arrive as chunks (H5): Vercel Functions refuse request bodies
 * over 4.5 MB, so the old single-request finalize failed above ~3.3 MB. Each
 * chunk's encoded length is bounded at the validator, ahead of any decode, so a
 * caller cannot hand the server an oversized string to allocate either.
 */
const uploadChunkSchema = z
  .object({
    intentId: z.string().guid(),
    chunkIndex: z.number().int().min(0).max(63),
    bodyBase64: z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH),
  })
  .strict();

const createIntentSchema = z
  .object({
    companyId: z.string().guid(),
    caseId: z.string().guid().optional(),
    checklistItemId: z.string().guid().optional(),
    replacementDocumentId: z.string().guid().optional(),
    uploadRequestId: z.string().guid().optional(),
    recovery: z
      .object({
        documentId: z.string().guid(),
        expectedToken: z.string().regex(/^[0-9a-f]{32}$/),
        reason: z.string().trim().min(1).max(500),
      })
      .strict()
      .optional(),
    category: z.enum(DOCUMENT_CATEGORIES),
    fileName: z.string().trim().min(1).max(255),
    contentType: z.string().trim().min(1).max(120),
    sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES),
    checksum: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict()
  .refine((input) => !input.recovery || !input.uploadRequestId, {
    message: "Recovery cannot include an upload request ID.",
  });
const intentIdSchema = z.object({ intentId: z.string().guid() }).strict();
const documentIdSchema = z.object({ documentId: z.string().guid() }).strict();
export const readOpenDocumentRecoverySchema = z
  .object({
    documentId: z.string().guid(),
    fileName: z.string().trim().min(1).max(255).optional(),
    contentType: z.string().trim().min(1).max(120).optional(),
    sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES).optional(),
    checksum: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .optional(),
  })
  .strict()
  .superRefine((input, ctx) => {
    const present = [input.fileName, input.contentType, input.sizeBytes, input.checksum].filter(
      (value) => value !== undefined,
    ).length;
    if (present !== 0 && present !== 4) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "File comparison requires name, content type, size, and checksum together.",
      });
    }
  });

export const previewDocumentRecovery = createServerFn({ method: "GET" })
  .validator(documentIdSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      previewDocumentRecoveryForActor(actor, data.documentId, dependencies),
    ),
  );

export const createDocumentUploadIntent = createServerFn({ method: "POST" })
  .validator(createIntentSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      createDocumentUploadIntentForActor(actor, data, dependencies),
    ),
  );

export const readOpenDocumentRecovery = createServerFn({ method: "GET" })
  .validator(readOpenDocumentRecoverySchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      readOpenDocumentRecoveryForActor(actor, data, dependencies),
    ),
  );

export const readDocumentUploadReceipt = createServerFn({ method: "GET" })
  .validator(intentIdSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      readDocumentUploadReceiptForActor(actor, data.intentId, dependencies),
    ),
  );

export const uploadDocumentChunk = createServerFn({ method: "POST" })
  .validator(uploadChunkSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      stageDocumentUploadChunkForActor(
        actor,
        {
          intentId: data.intentId,
          chunkIndex: data.chunkIndex,
          bytes: base64ToBytes(data.bodyBase64),
        },
        dependencies,
      ),
    ),
  );

/** Assembles the chunks staged by uploadDocumentChunk; accepts no body itself. */
export const finalizeDocumentUpload = createServerFn({ method: "POST" })
  .validator(intentIdSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      finalizeStagedDocumentUploadForActor(actor, data.intentId, dependencies),
    ),
  );

export const scanQuarantinedDocument = createServerFn({ method: "POST" })
  .validator(intentIdSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      scanQuarantinedDocumentForActor(actor, data.intentId, dependencies),
    ),
  );

/**
 * Serves a document as base64 slices (see downloadDocumentSliceForActor). The
 * old single-response download failed on Vercel for anything over 4.5 MB.
 * Browser callers use fetchDocumentFile in ./download-client.
 */
export const downloadDocumentSliceSchema = z
  .object({
    documentId: z.string().guid(),
    expectedVersionId: z.string().guid().optional(),
    sliceIndex: z.number().int().min(0).max(63),
  })
  .strict()
  .refine((input) => input.sliceIndex === 0 || input.expectedVersionId, {
    message: "A later download slice must name the version of the first slice.",
  });
export const downloadDocumentSlice = createServerFn({ method: "GET" })
  .validator(downloadDocumentSliceSchema)
  .handler(async ({ data }) => {
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "private, no-store");
    return withDefaultDocumentContext((actor, dependencies) =>
      downloadDocumentSliceForActor(actor, data, dependencies),
    );
  });

export const listDocuments = createServerFn({ method: "GET" })
  .validator(
    z
      .object({ companyId: z.string().guid().optional(), caseId: z.string().guid().optional() })
      .strict(),
  )
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      listDocumentsForActor(actor, data, dependencies),
    ),
  );
export const documentListPageSchema = z
  .object({
    companyId: z.string().guid().optional(),
    caseId: z.string().guid().optional(),
    ...documentSearchFields,
    cursor: z.string().max(2048).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  })
  .strict();
export const listDocumentPage = createServerFn({ method: "GET" })
  .validator(documentListPageSchema)
  .handler(({ data }) =>
    withDefaultDocumentContext((actor, dependencies) =>
      listDocumentPageForActor(actor, data, dependencies),
    ),
  );

export const reviewDocument = createServerFn({ method: "POST" })
  .validator(
    documentIdSchema
      .extend({
        expectedVersionId: z.string().guid(),
        decision: z.enum(["verified", "rejected"]),
        reason: z.string().trim().max(500).optional(),
      })
      .strict(),
  )
  .handler(({ data }) =>
    withDefaultDocumentContext(async (actor, dependencies) => {
      const staff = assertStaffAccess(actor);
      const document = await dependencies.repository.getDocument(data.documentId);
      if (!document) throw new Error("Document not found.");
      // Was `assertStaffAccess` plus a company check that, for staff, was the
      // same assertStaffAccess again: any active staff account could approve or
      // reject another team's evidence and be recorded as its reviewer.
      await authorizeDocumentById(actor, data.documentId, dependencies);
      // An approval is what later releases a file to a client and into a filing
      // package, so it requires genuine scan evidence. A verdict from the
      // deterministic test scanner is not evidence, however long ago it landed.
      if (
        !canApproveDocument(documentSafetyOf(document)) &&
        !(data.decision === "rejected" && canReturnDocument(document))
      ) {
        throw new Error(
          "Document safety is unverified, so it cannot be approved or rejected until a genuine scan completes.",
        );
      }
      return dependencies.repository.reviewDocument({
        documentId: data.documentId,
        expectedVersionId: data.expectedVersionId,
        reviewerId: staff.userId!,
        reviewerAuthUserId: staff.authUserId,
        decision: data.decision,
        reason: data.reason,
      });
    }),
  );

/**
 * Expiry is judged by server time only. This used to take `now` from the
 * caller, so an Admin request carrying a far-future date expired every
 * in-flight upload and deleted its stored bytes.
 */
export async function cleanupExpiredUploadsForActor(
  actor: AuthenticatedActor,
  dependencies: Pick<DocumentOperationDependencies, "repository" | "storage">,
) {
  const staff = assertStaffAccess(actor);
  if (staff.role !== "Admin") throw new Error("Forbidden: Admin access is required.");
  const result = await cleanupExpiredUploadObjects(
    dependencies.repository,
    () => dependencies.storage,
    new Date().toISOString(),
  );
  return { expired: result.expired };
}
export const cleanupExpiredUploadsSchema = z.object({}).strict().optional();
export const cleanupExpiredUploads = createServerFn({ method: "POST" })
  .validator(cleanupExpiredUploadsSchema)
  .handler(() =>
    withDefaultDocumentContext((actor, dependencies) =>
      cleanupExpiredUploadsForActor(actor, dependencies),
    ),
  );
