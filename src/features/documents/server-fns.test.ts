import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { R2BucketLike } from "@/server/runtime-env";
import type { DocumentRepository, DocumentUploadIntent, PrivateDocument } from "./repository";
import type { DocumentAccessSubject } from "./authorization";
import type { DocumentStorage, IdentifiedDocumentScanner } from "./types";
import {
  createDocumentStorageForProviderMode,
  createDocumentUploadIntentForActor,
  documentFiltersForActor,
  cleanupExpiredUploadsForActor,
  cleanupExpiredUploadsSchema,
  downloadDocumentForActor,
  downloadDocumentSliceForActor,
  downloadDocumentSliceSchema,
  finalizeDocumentUploadForActor,
  listDocumentsForActor,
  previewDocumentRecoveryForActor,
  readDocumentUploadReceiptForActor,
  readOpenDocumentRecoveryForActor,
  readOpenDocumentRecoverySchema,
  scanQuarantinedDocumentForActor,
} from "./server-fns";

const actor: AuthenticatedActor = {
  authUserId: "client-auth",
  userId: null,
  role: "Client",
  teamId: null,
  active: true,
};
const companyId = "10000000-0000-0000-0000-000000000001";
const staffActor: AuthenticatedActor = {
  authUserId: "staff-auth",
  userId: "20000000-0000-0000-0000-000000000002",
  role: "Staff",
  teamId: "10000000-0000-0000-0000-000000000001",
  active: true,
};
const managerActor: AuthenticatedActor = {
  ...staffActor,
  authUserId: "manager-auth",
  userId: "20000000-0000-0000-0000-000000000003",
  role: "Manager",
};
const adminActor: AuthenticatedActor = {
  authUserId: "admin-auth",
  userId: "20000000-0000-0000-0000-000000000004",
  role: "Admin",
  teamId: null,
  active: true,
};
// "%PDF-": the shortest body that really is what these uploads declare.
const pdfHead = () => new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const intent: DocumentUploadIntent = {
  currentVersionId: "71000000-0000-4000-8000-000000000001",
  id: "30000000-0000-0000-0000-000000000001",
  companyId,
  caseId: "40000000-0000-0000-0000-000000000001",
  documentId: null,
  checklistItemId: null,
  requestedByAuthUserId: actor.authUserId,
  category: "identity",
  fileName: "passport.pdf",
  contentType: "application/pdf",
  expectedSizeBytes: 5,
  checksum: "38523c087796e5d5dd1cf9bad1fb026781a838dd9dd2cf8af58b9f6502a46778",
  objectKey: "documents/opaque",
  status: "created",
  scanProviderReference: null,
  scanErrorCode: null,
  scanVerdictSource: null,
  expiresAt: "2099-01-01T00:00:00.000Z",
  quarantineRetentionUntil: null,
};
const document: PrivateDocument = {
  id: "50000000-0000-0000-0000-000000000001",
  companyId,
  caseId: intent.caseId,
  category: intent.category,
  fileName: intent.fileName,
  objectKey: intent.objectKey,
  contentType: intent.contentType,
  sizeBytes: intent.expectedSizeBytes,
  checksum: intent.checksum,
  uploadStatus: "quarantined",
  scanVerdictSource: null,
  reviewStatus: "pending",
  uploadedBy: null,
  uploadedAt: "2026-07-12T00:00:00.000Z",
};

// The authoritative scope the repository resolves for this company/case. Staff
// scoping is asserted directly in authorization.test.ts; here the stub simply
// has to supply a well-formed subject so the wiring is exercised.
const subject: DocumentAccessSubject = {
  companyId,
  companyTeamId: staffActor.teamId,
  caseId: intent.caseId,
  caseOwnerId: staffActor.userId,
  caseReviewerId: null,
};

function dependencies(
  overrides: Partial<{
    repository: DocumentRepository;
    storage: DocumentStorage;
    scanner: IdentifiedDocumentScanner;
    authorizeDocument: (actor: AuthenticatedActor, subject: DocumentAccessSubject) => Promise<void>;
  }> = {},
) {
  return {
    repository: {
      createUploadIntent: vi.fn(async () => intent),
      getUploadIntent: vi.fn(async () => intent),
      finalizeUploadIntent: vi.fn(async () => document),
      getDocument: vi.fn(async () => document),
      findOpenDocumentRecoveryIntent: vi.fn(async () => null),
      getDocumentRecoveryPreview: vi.fn(async () => ({
        documentId: document.id,
        companyId,
        caseId: intent.caseId,
        category: "identity",
        fileName: document.fileName,
        currentVersionId: "version",
        versionToken: "a".repeat(32),
        availability: "metadata_only",
        action: "additive_reupload",
        objectKey: document.objectKey,
      })),
      listDocuments: vi.fn(async () => [document]),
      recordScanResult: vi.fn(async (_id, result) => ({
        ...intent,
        status:
          result.status === "clean"
            ? "available"
            : result.status === "rejected"
              ? "rejected"
              : "quarantined",
      })),
      reviewDocument: vi.fn(async () => document),
      expireUploads: vi.fn(async () => []),
      listStalledQuarantine: vi.fn(async () => []),
      getDocumentAccessSubject: vi.fn(async () => subject),
      getIntentAccessSubject: vi.fn(async () => subject),
      getCompanyAccessSubject: vi.fn(async () => subject),
      close: vi.fn(async () => undefined),
    } as unknown as DocumentRepository,
    storage: {
      put: vi.fn(async () => ({
        objectKey: intent.objectKey,
        checksum: intent.checksum,
        contentType: intent.contentType,
        sizeBytes: 5,
      })),
      get: vi.fn(async () => ({ ...document, body: pdfHead().buffer })),
      head: vi.fn(async () => ({
        objectKey: intent.objectKey,
        checksum: intent.checksum,
        contentType: intent.contentType,
        sizeBytes: 5,
      })),
      delete: vi.fn(async () => undefined),
    } as DocumentStorage,
    createScanner: vi.fn(
      () =>
        (overrides.scanner ??
          ({
            verdictSource: "provider",
            scan: vi.fn(async () => ({ status: "clean", providerReference: "clean-1" })),
          } as unknown as IdentifiedDocumentScanner)) as IdentifiedDocumentScanner,
    ),
    authorizeDocument: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("document server orchestration", () => {
  it("allows a verified-chain recovery only after server-side missing-object inspection and keeps unknown closed", async () => {
    const d = dependencies();
    vi.mocked(d.repository.getDocumentRecoveryPreview).mockResolvedValue({
      ...(await d.repository.getDocumentRecoveryPreview(document.id)),
      availability: "available",
    } as NonNullable<Awaited<ReturnType<DocumentRepository["getDocumentRecoveryPreview"]>>>);
    d.storage.inspect = vi.fn(async () => ({ state: "missing" as const }));
    const preview = await previewDocumentRecoveryForActor(staffActor, document.id, d);
    expect(preview).toMatchObject({
      availability: "missing_object",
      objectAvailability: "missing",
    });
    expect(preview).not.toHaveProperty("objectKey");
    const input = {
      companyId,
      caseId: intent.caseId!,
      category: "identity" as const,
      fileName: "replacement.pdf",
      contentType: "application/pdf",
      sizeBytes: 5,
      checksum: intent.checksum,
      recovery: {
        documentId: document.id,
        expectedToken: "a".repeat(32),
        reason: "Confirmed missing object",
      },
    };
    await createDocumentUploadIntentForActor(staffActor, input, d);
    expect(d.repository.createUploadIntent).toHaveBeenCalledWith(
      expect.objectContaining({ recoveryObjectState: "missing" }),
    );
    vi.mocked(d.repository.createUploadIntent).mockClear();
    d.storage.inspect = vi.fn(async () => ({ state: "unknown" as const }));
    expect(await previewDocumentRecoveryForActor(staffActor, document.id, d)).toMatchObject({
      availability: "available",
      objectAvailability: "unknown",
    });
    await expect(createDocumentUploadIntentForActor(staffActor, input, d)).rejects.toThrow(
      /availability.*unknown/i,
    );
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.storage.put).not.toHaveBeenCalled();
    expect(d.storage.get).not.toHaveBeenCalled();
  });
  it("authorizes recovery preview and creation as active staff, refusing Client before any write", async () => {
    const d = dependencies();
    const recovery = {
      documentId: document.id,
      expectedToken: "a".repeat(32),
      reason: "Confirmed metadata gap",
    };
    await expect(previewDocumentRecoveryForActor(actor, document.id, d)).rejects.toThrow(/staff/i);
    await expect(
      createDocumentUploadIntentForActor(
        actor,
        {
          companyId,
          category: "identity",
          fileName: "passport.pdf",
          contentType: "application/pdf",
          sizeBytes: 5,
          checksum: intent.checksum,
          recovery,
        },
        d,
      ),
    ).rejects.toThrow(/staff/i);
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.storage.put).not.toHaveBeenCalled();
    await createDocumentUploadIntentForActor(
      staffActor,
      {
        companyId,
        caseId: intent.caseId!,
        category: "identity",
        fileName: "passport.pdf",
        contentType: "application/pdf",
        sizeBytes: 5,
        checksum: intent.checksum,
        recovery,
      },
      d,
    );
    expect(d.repository.createUploadIntent).toHaveBeenCalledWith(
      expect.objectContaining({ recovery, recoveryApprovedBy: staffActor.userId }),
    );
  });
  it("uses the singleton local bucket without touching live bindings in local mode", async () => {
    const liveBucket = {
      put: vi.fn(),
      get: vi.fn(),
      head: vi.fn(),
      delete: vi.fn(),
    } as unknown as R2BucketLike;
    const storage = createDocumentStorageForProviderMode("local", liveBucket);

    await storage.put({
      objectKey: "documents/local-provider-selection",
      body: new Uint8Array([1, 2, 3]),
      checksum: "c".repeat(64),
      contentType: "application/pdf",
      sizeBytes: 3,
    });

    expect(await storage.head("documents/local-provider-selection")).toEqual(
      expect.objectContaining({ checksum: "c".repeat(64) }),
    );
    expect(liveBucket.put).not.toHaveBeenCalled();
  });

  it("authorizes the target company before creating an opaque upload intent", async () => {
    const deps = dependencies();
    await createDocumentUploadIntentForActor(
      actor,
      {
        companyId,
        caseId: intent.caseId!,
        category: "identity",
        fileName: "passport.pdf",
        contentType: "application/pdf",
        sizeBytes: 5,
        checksum: intent.checksum,
      },
      deps,
    );

    expect(deps.authorizeDocument).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ companyId }),
    );
    expect(deps.repository.createUploadIntent).toHaveBeenCalledWith(
      expect.objectContaining({ objectKey: expect.stringMatching(/^documents\/[0-9a-f-]{36}$/) }),
    );
  });

  it("does not advance metadata when R2 upload fails", async () => {
    const deps = dependencies({
      storage: {
        ...dependencies().storage,
        put: vi.fn(async () => {
          throw new Error("R2 unavailable");
        }),
      },
    });

    await expect(finalizeDocumentUploadForActor(actor, intent.id, pdfHead(), deps)).rejects.toThrow(
      "R2 unavailable",
    );
    expect(deps.repository.finalizeUploadIntent).not.toHaveBeenCalled();
  });

  it("keeps quarantined documents unreadable", async () => {
    const deps = dependencies();
    await expect(downloadDocumentForActor(actor, document.id, deps)).rejects.toThrow(
      /quarantined|available/i,
    );
    expect(deps.storage.get).not.toHaveBeenCalled();
  });
  it("does not read storage when a preview requested V1 and V2 is current", async () => {
    const deps = dependencies();
    vi.mocked(deps.repository.getDocument).mockResolvedValue({
      ...document,
      currentVersionId: "v2",
      uploadStatus: "available",
      scanVerdictSource: "provider",
    });
    await expect(downloadDocumentForActor(staffActor, document.id, deps, "v1")).rejects.toThrow(
      /version changed/i,
    );
    expect(deps.storage.get).not.toHaveBeenCalled();
  });

  it("does not return V1 bytes if V2 replaced it during storage read", async () => {
    const d = dependencies();
    const clean = {
      ...document,
      currentVersionId: "v1",
      scannedVersionId: "v1",
      verifiedChecksum: document.checksum,
      availability: "available" as const,
      uploadStatus: "available" as const,
      scanVerdictSource: "provider" as const,
    };
    vi.mocked(d.repository.getDocument)
      .mockResolvedValueOnce(clean)
      .mockResolvedValue({ ...clean, currentVersionId: "v2" });
    await expect(downloadDocumentForActor(staffActor, document.id, d, "v1")).rejects.toThrow(
      /version changed/i,
    );
    expect(d.storage.get).toHaveBeenCalledTimes(1);
  });

  it("hashes actual download bytes instead of accepting forged storage metadata", async () => {
    const d = dependencies();
    const clean = {
      ...document,
      currentVersionId: "v1",
      scannedVersionId: "v1",
      verifiedChecksum: document.checksum,
      availability: "available" as const,
      uploadStatus: "available" as const,
      scanVerdictSource: "provider" as const,
    };
    vi.mocked(d.repository.getDocument).mockResolvedValue(clean);
    vi.mocked(d.storage.get).mockResolvedValue({
      ...clean,
      body: new Uint8Array([9, 9, 9, 9, 9]).buffer,
    });
    await expect(downloadDocumentForActor(staffActor, document.id, d, "v1")).rejects.toThrow(
      /checksum/i,
    );
  });

  it("records exact-version scan results and retains rejected evidence", async () => {
    const cleanDeps = dependencies();
    vi.mocked(cleanDeps.repository.getUploadIntent).mockResolvedValue({
      ...intent,
      status: "quarantined",
    });
    await scanQuarantinedDocumentForActor(
      { ...actor, role: "Staff", userId: "20000000-0000-0000-0000-000000000001" },
      intent.id,
      cleanDeps,
    );
    // The verdict carries which scanner produced it and which content version it
    // is about. Without the first, a fixed-response scanner's "clean" is
    // indistinguishable from a real provider's; without the second, a late result
    // could be applied to bytes it never saw.
    expect(cleanDeps.repository.recordScanResult).toHaveBeenCalledWith(
      intent.id,
      expect.objectContaining({ status: "clean" }),
      {
        verdictSource: "provider",
        expectedChecksum: intent.checksum,
        expectedVersionId: intent.currentVersionId,
      },
    );

    const rejectedDeps = dependencies({
      scanner: {
        verdictSource: "provider" as const,
        scan: vi.fn(async () => ({
          status: "rejected" as const,
          reason: "infected",
          providerReference: "reject-1",
        })),
      },
    });
    vi.mocked(rejectedDeps.repository.getUploadIntent).mockResolvedValue({
      ...intent,
      status: "quarantined",
    });
    await scanQuarantinedDocumentForActor(
      { ...actor, role: "Staff", userId: "20000000-0000-0000-0000-000000000001" },
      intent.id,
      rejectedDeps,
    );
    expect(rejectedDeps.storage.delete).not.toHaveBeenCalled();
    expect(rejectedDeps.repository.recordScanResult).toHaveBeenCalledWith(
      intent.id,
      expect.objectContaining({ status: "rejected" }),
      {
        verdictSource: "provider",
        expectedChecksum: intent.checksum,
        expectedVersionId: intent.currentVersionId,
      },
    );
  });
});

describe("pilot operating profile for documents", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("allows pilot intake only into quarantine and refuses scanner release", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
    const d = dependencies();
    await createDocumentUploadIntentForActor(
      actor,
      {
        companyId,
        caseId: intent.caseId!,
        category: "identity",
        fileName: "pilot.pdf",
        contentType: "application/pdf",
        sizeBytes: 5,
        checksum: intent.checksum,
      },
      d,
    );
    expect(d.repository.createUploadIntent).toHaveBeenCalledTimes(1);
    const stored = await finalizeDocumentUploadForActor(actor, intent.id, pdfHead(), d);
    expect(stored.uploadStatus).toBe("quarantined");
    expect(d.storage.put).toHaveBeenCalledTimes(1);

    await expect(scanQuarantinedDocumentForActor(actor, intent.id, d)).rejects.toThrow(
      /operating profile.*scan.*release/i,
    );
    expect(d.createScanner).not.toHaveBeenCalled();
    expect(d.repository.recordScanResult).not.toHaveBeenCalled();
  });

  it("locks upload intake and finalisation when the profile value is invalid", async () => {
    vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot;unrecognised");
    const d = dependencies();
    await expect(
      createDocumentUploadIntentForActor(
        actor,
        {
          companyId,
          category: "identity",
          fileName: "blocked.pdf",
          contentType: "application/pdf",
          sizeBytes: 5,
          checksum: intent.checksum,
        },
        d,
      ),
    ).rejects.toThrow(/operating profile.*upload/i);
    await expect(finalizeDocumentUploadForActor(actor, intent.id, pdfHead(), d)).rejects.toThrow(
      /operating profile.*upload/i,
    );
    expect(d.authorizeDocument).not.toHaveBeenCalled();
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
    expect(d.storage.put).not.toHaveBeenCalled();
  });
});

describe("documentFiltersForActor", () => {
  it("does not restrict an admin", () => {
    expect(documentFiltersForActor(adminActor)).toEqual({});
  });

  it("scopes a manager to their team", () => {
    expect(documentFiltersForActor(managerActor)).toEqual({
      teamId: managerActor.teamId,
      assignedUserId: managerActor.userId,
    });
  });

  it("scopes staff to their team", () => {
    expect(documentFiltersForActor(staffActor)).toEqual({
      teamId: staffActor.teamId,
      assignedUserId: staffActor.userId,
    });
  });

  it("refuses an inactive actor", () => {
    expect(() => documentFiltersForActor({ ...staffActor, active: false })).toThrow(
      "Forbidden: inactive users cannot list documents.",
    );
  });

  it("refuses a client", () => {
    expect(() => documentFiltersForActor(actor)).toThrow("Forbidden: staff access is required.");
  });

  it("refuses a staff actor with no assigned team", () => {
    expect(() => documentFiltersForActor({ ...staffActor, teamId: null })).toThrow(
      "Forbidden: staff actor has no assigned team.",
    );
  });
});

describe("listDocumentsForActor", () => {
  it("narrows a staff actor's list to their own team", async () => {
    const deps = dependencies();

    await listDocumentsForActor(staffActor, {}, deps);

    expect(deps.repository.listDocuments).toHaveBeenCalledWith({
      teamId: staffActor.teamId,
      assignedUserId: staffActor.userId,
      includeFixtures: false,
    });
  });

  it("does not let a client-supplied filter widen a staff actor's scope", async () => {
    const deps = dependencies();

    await listDocumentsForActor(
      staffActor,
      { companyId: "10000000-0000-0000-0000-000000000099" },
      deps,
    );

    expect(deps.repository.listDocuments).toHaveBeenCalledWith({
      companyId: "10000000-0000-0000-0000-000000000099",
      teamId: staffActor.teamId,
      assignedUserId: staffActor.userId,
      includeFixtures: false,
    });
  });

  it("does not narrow an admin", async () => {
    const deps = dependencies();

    await listDocumentsForActor(adminActor, {}, deps);

    expect(deps.repository.listDocuments).toHaveBeenCalledWith({ includeFixtures: false });
  });

  it("still requires a company ID and authorization for a client", async () => {
    const deps = dependencies();

    await expect(listDocumentsForActor(actor, {}, deps)).rejects.toThrow(
      "Client document lists require a company ID.",
    );

    await listDocumentsForActor(actor, { companyId }, deps);
    expect(deps.authorizeDocument).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({ companyId }),
    );
    expect(deps.repository.listDocuments).toHaveBeenCalledWith({
      companyId,
      includeFixtures: false,
    });
  });
  it("rejects an inactive Client before any list/authorization side effects", async () => {
    const deps = dependencies();
    await expect(
      listDocumentsForActor({ ...actor, active: false }, { companyId }, deps),
    ).rejects.toThrow(/inactive/);
    expect(deps.repository.listDocuments).not.toHaveBeenCalled();
    expect(deps.authorizeDocument).not.toHaveBeenCalled();
  });
});

/**
 * The intent caps the declared size at 10MB. Upload bodies now arrive as 2 MiB
 * chunks (H5: Vercel refuses request bodies over 4.5 MB), and each chunk's
 * encoded length is bounded at the validator before anything is decoded.
 */
describe("upload body size is bounded at the validator", () => {
  const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");

  it("caps the encoded chunk length", () => {
    expect(source).toContain("bodyBase64: z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH)");
  });

  it("keeps the declared size capped by the same limit the intent enforces", () => {
    expect(source).toContain("const MAX_UPLOAD_BYTES = 10 * 1024 * 1024");
    expect(source).toContain("sizeBytes: z.number().int().positive().max(MAX_UPLOAD_BYTES)");
  });

  it("rejects before decoding rather than after", () => {
    const validatorAt = source.indexOf("z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH)");
    const decodeAt = source.indexOf("base64ToBytes(data.bodyBase64)");

    expect(validatorAt).toBeGreaterThan(-1);
    expect(decodeAt).toBeGreaterThan(validatorAt);
  });
});

/**
 * The live-mode regression this laziness exists for.
 *
 * The scanner used to be constructed for every request. In live mode
 * createDocumentScannerForProviderMode throws with no config -- correctly, so a
 * missing scanner can never silently downgrade to the fixed-response one -- and
 * DOCUMENT_SCANNER_* is unset under BLOCKED_INTEGRATION:
 * malware-scanner-provider. The throw landed before any handler body, so every
 * documents server function returned 500 in a live deployment: upload, finalize,
 * list, download and review, none of which needs a scanner.
 *
 * A blocked scanner must disable scanning, not the documents feature.
 */
describe("a deployment with no scanner configured", () => {
  function withThrowingScanner() {
    return {
      ...dependencies(),
      createScanner: () => {
        throw new Error(
          "Live document scanning requires DOCUMENT_SCANNER_URL and DOCUMENT_SCANNER_API_KEY.",
        );
      },
    };
  }

  it("still lists documents", async () => {
    await expect(
      listDocumentsForActor(staffActor, {}, withThrowingScanner()),
    ).resolves.toBeDefined();
  });

  // And the one operation that genuinely needs a verdict still refuses, loudly.
  it("refuses to scan, because that is the capability that is missing", async () => {
    const deps = withThrowingScanner();
    // The intent has to be reachable, or this would pass on "Document is not
    // quarantined." and prove nothing about the scanner.
    vi.mocked(deps.repository.getUploadIntent).mockResolvedValue({
      ...intent,
      status: "quarantined",
    });

    await expect(scanQuarantinedDocumentForActor(staffActor, intent.id, deps)).rejects.toThrow(
      /DOCUMENT_SCANNER_URL/,
    );
  });
});

describe("staff upload receipt readback", () => {
  function received() {
    const d = dependencies();
    vi.mocked(d.repository.getUploadIntent).mockResolvedValue({
      ...intent,
      requestedByAuthUserId: staffActor.authUserId,
      documentId: document.id,
      status: "quarantined",
    });
    vi.mocked(d.repository.getDocument).mockResolvedValue({
      ...document,
      currentVersionId: intent.currentVersionId,
    });
    return d;
  }
  it("returns only a receipt after matching committed lineage and rechecking access", async () => {
    const d = received();
    await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).resolves.toEqual({
      intentId: intent.id,
      state: "received",
      documentId: document.id,
    });
    expect(d.authorizeDocument).toHaveBeenCalledTimes(2);
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
    expect(d.storage.put).not.toHaveBeenCalled();
    expect(d.storage.head).not.toHaveBeenCalled();
  });
  it("does not infer receipt from an uncommitted intent", async () => {
    const d = received();
    vi.mocked(d.repository.getUploadIntent).mockResolvedValue({
      ...intent,
      requestedByAuthUserId: staffActor.authUserId,
    });
    await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).resolves.toEqual({
      intentId: intent.id,
      state: "unconfirmed",
    });
    expect(d.repository.getDocument).not.toHaveBeenCalled();
  });
  it.each(["missing", "wrong-version", "wrong-checksum"])(
    "rejects inconsistent committed lineage: %s",
    async (kind) => {
      const d = received();
      vi.mocked(d.repository.getDocument).mockResolvedValue(
        kind === "missing"
          ? null
          : {
              ...document,
              currentVersionId: kind === "wrong-version" ? "other" : intent.currentVersionId,
              checksum: kind === "wrong-checksum" ? "other" : document.checksum,
            },
      );
      await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).rejects.toThrow();
    },
  );
  it.each([actor, { ...staffActor, active: false }, { ...staffActor, authUserId: "other" }])(
    "refuses non-staff, inactive or non-owning actors: %j",
    async (candidate) => {
      const d = received();
      await expect(readDocumentUploadReceiptForActor(candidate, intent.id, d)).rejects.toThrow();
      expect(d.repository.getDocument).not.toHaveBeenCalled();
    },
  );
  it("refuses revoked access after the asynchronous document read", async () => {
    const d = received();
    vi.mocked(d.authorizeDocument)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("revoked"));
    await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).rejects.toThrow(
      "revoked",
    );
  });
  it("refuses a missing intent or denied scope before document readback", async () => {
    const d = received();
    vi.mocked(d.repository.getUploadIntent).mockResolvedValue(null);
    await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).rejects.toThrow(
      "not found",
    );
    expect(d.repository.getDocument).not.toHaveBeenCalled();
    vi.mocked(d.authorizeDocument).mockRejectedValue(new Error("denied"));
    await expect(readDocumentUploadReceiptForActor(staffActor, intent.id, d)).rejects.toThrow(
      "denied",
    );
    expect(d.repository.getDocument).not.toHaveBeenCalled();
  });
});

describe("open document recovery lookup", () => {
  const sourceId = document.id;
  function ownIntent(overrides: Partial<DocumentUploadIntent> = {}): DocumentUploadIntent {
    return {
      ...intent,
      requestedByAuthUserId: staffActor.authUserId,
      documentId: null,
      ...overrides,
    };
  }
  function lookupDeps(found: DocumentUploadIntent | null = null) {
    const d = dependencies();
    vi.mocked(d.repository.findOpenDocumentRecoveryIntent).mockResolvedValue(found);
    if (found) vi.mocked(d.repository.getUploadIntent).mockResolvedValue(found);
    return d;
  }
  it("rejects uploadRequestId and a partial file comparison before any read", () => {
    expect(
      readOpenDocumentRecoverySchema.safeParse({
        documentId: sourceId,
        uploadRequestId: "98d2f4c9-0150-4150-8150-000000000001",
      }).success,
    ).toBe(false);
    expect(
      readOpenDocumentRecoverySchema.safeParse({ documentId: sourceId, fileName: "a.pdf" }).success,
    ).toBe(false);
    const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");
    expect(source).toContain("Recovery cannot include an upload request ID.");
  });
  it("uses the create path's prior-intent query, including expiry", () => {
    const source = readFileSync(new URL("./repository.ts", import.meta.url), "utf8");
    expect(source.match(/await selectOpenRecoveryIntent\(/g)).toHaveLength(2);
    expect(source).toContain("e.event_type = 'document_recovery_requested'");
    expect(source).toContain("i.expires_at > now()");
  });
  it("returns absent when no open recovery exists and writes nothing", async () => {
    const d = lookupDeps(null);
    await expect(
      readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d),
    ).resolves.toEqual({ state: "absent" });
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
    expect(d.storage.put).not.toHaveBeenCalled();
  });
  it("returns the caller's unconfirmed intent without a receipt document", async () => {
    const found = ownIntent();
    const d = lookupDeps(found);
    await expect(
      readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d),
    ).resolves.toEqual({
      state: "open",
      intentId: found.id,
      receiptState: "unconfirmed",
    });
    expect(d.repository.getDocument).not.toHaveBeenCalled();
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
  });
  it("returns received only after the committed lineage matches", async () => {
    const found = ownIntent({ documentId: document.id, status: "quarantined" });
    const d = lookupDeps(found);
    vi.mocked(d.repository.getDocument).mockResolvedValue({
      ...document,
      currentVersionId: intent.currentVersionId,
    });
    await expect(
      readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d),
    ).resolves.toEqual({
      state: "open",
      intentId: found.id,
      receiptState: "received",
      documentId: document.id,
    });
    expect(
      JSON.stringify(
        await readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d),
      ),
    ).not.toContain(found.checksum);
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
  });
  it("blocks another actor without an intent id or checksum", async () => {
    const found = ownIntent({ requestedByAuthUserId: "other-staff" });
    const d = lookupDeps(found);
    const result = await readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d);
    expect(result).toEqual({ state: "blocked" });
    expect(JSON.stringify(result)).not.toContain(found.id);
    expect(JSON.stringify(result)).not.toContain(found.checksum);
    expect(d.repository.getUploadIntent).not.toHaveBeenCalled();
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
  });
  it("blocks a file mismatch without echoing the stored checksum", async () => {
    const found = ownIntent();
    const d = lookupDeps(found);
    const result = await readOpenDocumentRecoveryForActor(
      staffActor,
      {
        documentId: sourceId,
        fileName: "other.pdf",
        contentType: found.contentType,
        sizeBytes: found.expectedSizeBytes,
        checksum: "ab".repeat(32),
      },
      d,
    );
    expect(result).toEqual({ state: "blocked" });
    expect(JSON.stringify(result)).not.toContain(found.checksum);
    expect(JSON.stringify(result)).not.toContain(found.fileName);
    expect(d.repository.createUploadIntent).not.toHaveBeenCalled();
  });
  it("keeps an open intent when the selected file matches", async () => {
    const found = ownIntent();
    const d = lookupDeps(found);
    await expect(
      readOpenDocumentRecoveryForActor(
        staffActor,
        {
          documentId: sourceId,
          fileName: found.fileName,
          contentType: found.contentType,
          sizeBytes: found.expectedSizeBytes,
          checksum: found.checksum,
        },
        d,
      ),
    ).resolves.toEqual({
      state: "open",
      intentId: found.id,
      receiptState: "unconfirmed",
    });
    expect(d.repository.finalizeUploadIntent).not.toHaveBeenCalled();
  });
  it("refuses a client or a missing document before the prior-intent query", async () => {
    const d = lookupDeps(ownIntent());
    await expect(
      readOpenDocumentRecoveryForActor(actor, { documentId: sourceId }, d),
    ).rejects.toThrow(/staff/i);
    expect(d.repository.findOpenDocumentRecoveryIntent).not.toHaveBeenCalled();
    vi.mocked(d.authorizeDocument).mockRejectedValue(new Error("denied"));
    await expect(
      readOpenDocumentRecoveryForActor(staffActor, { documentId: sourceId }, d),
    ).rejects.toThrow("denied");
    expect(d.repository.findOpenDocumentRecoveryIntent).not.toHaveBeenCalled();
  });
});

describe("chunked document download (Vercel 4.5 MB response cap)", () => {
  const v1 = "71000000-0000-4000-8000-000000000001";
  const clean = {
    ...document,
    currentVersionId: v1,
    scannedVersionId: v1,
    verifiedChecksum: document.checksum,
    availability: "available" as const,
    uploadStatus: "available" as const,
    scanVerdictSource: "provider" as const,
  };

  it("returns one slice with the verified checksum, version, name and slice count", async () => {
    const d = dependencies();
    vi.mocked(d.repository.getDocument).mockResolvedValue(clean);
    const slice = await downloadDocumentSliceForActor(
      staffActor,
      { documentId: document.id, sliceIndex: 0 },
      d,
    );
    expect(slice).toMatchObject({
      versionId: v1,
      fileName: "passport.pdf",
      contentType: "application/pdf",
      sizeBytes: 5,
      checksum: document.checksum,
      sliceIndex: 0,
      sliceCount: 1,
      bodyBase64: "JVBERi0=",
    });
  });

  it("re-runs authorization and the full stored-object checksum on every slice", async () => {
    const d = dependencies();
    vi.mocked(d.repository.getDocument).mockResolvedValue(clean);
    vi.mocked(d.storage.get).mockResolvedValue({
      ...clean,
      body: new Uint8Array([9, 9, 9, 9, 9]).buffer,
    });
    await expect(
      downloadDocumentSliceForActor(staffActor, { documentId: document.id, sliceIndex: 0 }, d),
    ).rejects.toThrow(/checksum/i);
    const denied = dependencies({
      authorizeDocument: vi.fn(async () => {
        throw new Error("Forbidden: not your team.");
      }),
    });
    vi.mocked(denied.repository.getDocument).mockResolvedValue(clean);
    await expect(
      downloadDocumentSliceForActor(
        staffActor,
        { documentId: document.id, sliceIndex: 1, expectedVersionId: v1 },
        denied,
      ),
    ).rejects.toThrow(/Forbidden/);
    expect(denied.storage.get).not.toHaveBeenCalled();
  });

  it("refuses a later slice that does not pin the version, or one outside the file", async () => {
    const d = dependencies();
    vi.mocked(d.repository.getDocument).mockResolvedValue(clean);
    await expect(
      downloadDocumentSliceForActor(staffActor, { documentId: document.id, sliceIndex: 1 }, d),
    ).rejects.toThrow(/version/i);
    expect(d.storage.get).not.toHaveBeenCalled();
    await expect(
      downloadDocumentSliceForActor(
        staffActor,
        { documentId: document.id, sliceIndex: 1, expectedVersionId: v1 },
        d,
      ),
    ).rejects.toThrow(/outside/i);
    expect(
      downloadDocumentSliceSchema.safeParse({ documentId: document.id, sliceIndex: 2 }).success,
    ).toBe(false);
  });

  it("keeps quarantined documents unreadable slice by slice", async () => {
    const d = dependencies();
    await expect(
      downloadDocumentSliceForActor(actor, { documentId: document.id, sliceIndex: 0 }, d),
    ).rejects.toThrow(/quarantined|available/i);
    expect(d.storage.get).not.toHaveBeenCalled();
  });
});

describe("cleanupExpiredUploads uses server time only", () => {
  afterEach(() => vi.useRealTimers());

  it("refuses a caller-supplied clock", () => {
    expect(cleanupExpiredUploadsSchema.safeParse({ now: "2099-01-01T00:00:00.000Z" }).success).toBe(
      false,
    );
    expect(cleanupExpiredUploadsSchema.safeParse(undefined).success).toBe(true);
  });

  it("expires against the server clock and stays Admin-only", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T01:02:03.000Z"));
    const d = dependencies();
    await cleanupExpiredUploadsForActor(adminActor, d);
    expect(d.repository.expireUploads).toHaveBeenCalledWith("2026-12-22T01:02:03.000Z");
    await expect(cleanupExpiredUploadsForActor(staffActor, d)).rejects.toThrow(/Forbidden/);
  });
});

it("keeps document bytes out of browser and shared caches", async () => {
  // The slice endpoint is a GET returning file contents as JSON; nothing sets a
  // global cache policy for server functions, so the handler must.
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/features/documents/server-fns.ts", "utf8");
  const handler = source.slice(source.indexOf("export const downloadDocumentSlice = "));
  expect(handler.slice(0, handler.indexOf("export const listDocuments"))).toContain(
    'setResponseHeader("Cache-Control", "private, no-store")',
  );
});

it("refuses a file whose bytes are not the declared type before storing it", async () => {
  const body = new TextEncoder().encode("plain text");
  const mismatched = {
    ...intent,
    expectedSizeBytes: body.byteLength,
    checksum: createHash("sha256").update(body).digest("hex"),
  };
  const deps = dependencies();
  vi.mocked(deps.repository.getUploadIntent).mockResolvedValue(mismatched);
  await expect(finalizeDocumentUploadForActor(actor, intent.id, body, deps)).rejects.toThrow(
    "Content type does not match the file contents.",
  );
  expect(deps.storage.put).not.toHaveBeenCalled();
  expect(deps.repository.finalizeUploadIntent).not.toHaveBeenCalled();
});
