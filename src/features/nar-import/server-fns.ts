import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { assertStaffAccess } from "@/features/auth/authorization";
import type { AuthenticatedActor } from "@/features/auth/types";
import { jobHistorySchema } from "@/features/bulk-operations/types";
import { narPreviewSchema, narExecuteSchema, narYearConfirmationSchema } from "./apply-contracts";
import type { NarApplyRepository } from "./apply";
import { readNarSheet, type NarSheetReadResult } from "./mapping";
import type { NarImportRepository } from "./repository";
import { readXlsxWorkbook, XlsxFormatError } from "./xlsx/workbook";
import {
  UPLOAD_CHUNK_BASE64_LENGTH,
  UPLOAD_CHUNK_BYTES,
  assembleUploadChunks,
  assertUploadChunkPlacement,
  base64ToBytes,
  uploadChunkCount,
} from "@/lib/chunked-upload";

/**
 * The import's request-facing edge.
 *
 * Two rules the rest of the feature depends on are enforced here. The workbook is
 * parsed on the server, never in the browser, because it is an untrusted file
 * from another firm's system and the parser's refusals (macros, external links,
 * encrypted workbooks, zip bombs) are only worth anything if they run somewhere a
 * caller cannot skip. And staging never touches `companies`, `annual_return_cases`
 * or `payments` -- an import that cannot create a company is an import that
 * cannot invent a CR number.
 */

/**
 * The workbook cap. Bytes arrive as 2 MiB chunks staged in Postgres (H5: Vercel
 * Functions refuse request bodies over 4.5 MB), each bounded at its validator.
 */
const MAX_WORKBOOK_BYTES = 25 * 1024 * 1024;
/** Long enough to send 25 MB over a slow office link; swept when a new session opens. */
const UPLOAD_SESSION_TTL_MS = 30 * 60 * 1000;

export type NarImportDependencies = {
  repository: NarImportRepository;
};

const loadDefaultContext = createServerOnlyFn(async () => {
  const [{ getRequest }, { requireActor }, { createNarImportRepository }] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("./repository"),
  ]);
  const { currentProviderMode } = await import("@/server/provider-mode");
  if (currentProviderMode() !== "live") throw new Error("Demo imports are read-only.");
  const actor = await requireActor(getRequest());
  return { actor, dependencies: { repository: createNarImportRepository() } };
});

async function withContext<T>(
  handler: (actor: AuthenticatedActor, dependencies: NarImportDependencies) => Promise<T>,
): Promise<T> {
  const { actor, dependencies } = await loadDefaultContext();
  try {
    return await handler(actor, dependencies);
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

/**
 * Importing rewrites how a whole month of cases is understood, so it is not an
 * ordinary staff action -- the same reasoning that makes `cleanupExpiredUploads`
 * Admin-only, being the other operation that reaches across every company at once.
 */
function assertImportAuthority(actor: AuthenticatedActor): AuthenticatedActor {
  const staff = assertStaffAccess(actor);
  // Admin only, which is what the reasoning above always argued for and what the
  // code did not do. A Manager passed this check and then read the whole batch:
  // getNarImportBatchReview applies no team scope, and every staged row carries
  // `raw` -- the spreadsheet cells verbatim -- for every company in the workbook,
  // including companies belonging to other teams. Scoping the read by team was
  // the alternative and it is incoherent here: a batch spans teams by nature, so
  // a team-filtered review would hide rows from the very person who has to
  // approve the import.
  if (staff.role !== "Admin") {
    throw new Error("Forbidden: Admin access is required to import a workbook.");
  }
  return staff;
}

export type StageNarImportInput = {
  fileName: string;
  bodyBase64: string;
  sheetName?: string;
  returnYear: number;
};

/** Whole-body entry point, kept for in-process callers and tests. */
export async function stageNarImportForActor(
  actor: AuthenticatedActor,
  input: StageNarImportInput,
  dependencies: NarImportDependencies,
) {
  assertImportAuthority(actor);
  return stageNarWorkbookForActor(
    actor,
    {
      fileName: input.fileName,
      bytes: base64ToBytes(input.bodyBase64),
      sheetName: input.sheetName,
      returnYear: input.returnYear,
    },
    dependencies,
  );
}

function assertSessionUsable(
  actor: AuthenticatedActor,
  session: Awaited<ReturnType<NarImportDependencies["repository"]["getUploadSession"]>>,
) {
  if (!session) throw new Error("Import upload session not found.");
  if (session.authUserId !== actor.authUserId)
    throw new Error("Forbidden: import upload session belongs to another user.");
  if (Date.parse(session.expiresAt) <= Date.now())
    throw new Error("Import upload session expired; choose the file again.");
  return session;
}

/** Opens a chunked upload for one workbook (H5). */
export async function createNarImportUploadForActor(
  actor: AuthenticatedActor,
  input: { fileName: string; sizeBytes: number; sha256: string },
  dependencies: NarImportDependencies,
) {
  const staff = assertImportAuthority(actor);
  if (!Number.isInteger(input.sizeBytes) || input.sizeBytes <= 0)
    throw new Error("The uploaded workbook is empty.");
  if (input.sizeBytes > MAX_WORKBOOK_BYTES)
    throw new Error("The workbook is too large; the limit is 25 MB.");
  const session = await dependencies.repository.createUploadSession({
    authUserId: staff.authUserId,
    createdBy: staff.userId!,
    fileName: input.fileName,
    sizeBytes: input.sizeBytes,
    sha256: input.sha256,
    expiresAt: new Date(Date.now() + UPLOAD_SESSION_TTL_MS).toISOString(),
  });
  return {
    sessionId: session.id,
    chunkBytes: UPLOAD_CHUNK_BYTES,
    chunkCount: uploadChunkCount(session.sizeBytes),
  };
}

/**
 * One chunk of a workbook. Same Admin authority as staging, plus session
 * ownership and expiry; placement is validated before anything is stored, so
 * the staged total can never exceed the declared size. Re-sending an index is
 * an idempotent overwrite.
 */
export async function stageNarImportChunkForActor(
  actor: AuthenticatedActor,
  input: { sessionId: string; chunkIndex: number; bytes: Uint8Array },
  dependencies: NarImportDependencies,
) {
  assertImportAuthority(actor);
  const session = assertSessionUsable(
    actor,
    await dependencies.repository.getUploadSession(input.sessionId),
  );
  assertUploadChunkPlacement({
    totalBytes: session.sizeBytes,
    chunkIndex: input.chunkIndex,
    byteLength: input.bytes.byteLength,
  });
  await dependencies.repository.stageUploadChunk(input);
  return { sessionId: session.id, chunkIndex: input.chunkIndex };
}

/**
 * Assembles a session's chunks (refusing a gap or size mismatch), verifies the
 * declared SHA-256, then stages exactly as the whole-body path always did --
 * same parser refusals, same advisory lock and SHA dedup in stageBatch. The
 * session is dropped only after success; one left behind by a failed parse is
 * swept once it expires (the next createUploadSession deletes expired ones).
 */
export async function stageNarImportUploadForActor(
  actor: AuthenticatedActor,
  input: { sessionId: string; sheetName?: string; returnYear: number },
  dependencies: NarImportDependencies,
) {
  assertImportAuthority(actor);
  const session = assertSessionUsable(
    actor,
    await dependencies.repository.getUploadSession(input.sessionId),
  );
  const bytes = assembleUploadChunks(
    await dependencies.repository.listUploadChunks(session.id),
    session.sizeBytes,
  );
  if ((await sha256Hex(bytes)) !== session.sha256)
    throw new Error("Uploaded checksum does not match the declared workbook.");
  const result = await stageNarWorkbookForActor(
    actor,
    {
      fileName: session.fileName,
      bytes,
      sheetName: input.sheetName,
      returnYear: input.returnYear,
    },
    dependencies,
  );
  await dependencies.repository.deleteUploadSession(session.id);
  return result;
}

async function stageNarWorkbookForActor(
  actor: AuthenticatedActor,
  input: { fileName: string; bytes: Uint8Array; sheetName?: string; returnYear: number },
  dependencies: NarImportDependencies,
) {
  const staff = assertImportAuthority(actor);
  const bytes = input.bytes;
  if (bytes.byteLength === 0) throw new Error("The uploaded workbook is empty.");

  let workbook;
  try {
    workbook = await readXlsxWorkbook(bytes);
  } catch (error) {
    // The parser's refusals are the useful part of its output -- "this workbook
    // contains macros" tells an operator what to do, where a generic failure
    // does not -- so they are surfaced rather than flattened.
    if (error instanceof XlsxFormatError) throw new Error(error.message);
    throw error;
  }

  const sheet = input.sheetName ? workbook.sheet(input.sheetName) : workbook.sheets[0];
  if (!sheet) {
    throw new Error(
      `Sheet ${input.sheetName} was not found. This workbook has: ${workbook.sheets
        .map((candidate) => candidate.name)
        .join(", ")}.`,
    );
  }

  const read: NarSheetReadResult = readNarSheet(sheet, workbook.date1904);
  if (read.headerRowNumber === -1) {
    throw new Error(read.issues[0]?.message ?? "The sheet has no recognisable header row.");
  }

  const result = await dependencies.repository.stageBatch({
    sourceFileName: input.fileName,
    sourceSha256: await sha256Hex(bytes),
    sourceSizeBytes: bytes.byteLength,
    parserVersion: workbook.parserVersion,
    returnYear: input.returnYear,
    createdBy: staff.userId!,
    authUserId: staff.authUserId,
    read,
  });

  return {
    batch: result.batch,
    reused: result.reused,
    // Reported so the preview can say what was left out rather than only what
    // was taken in: a row with content but no client id is skipped, and a staff
    // member should see that it was.
    skippedRowNumbers: read.skippedRowNumbers,
    sheetIssues: read.issues,
  };
}

export async function getNarImportBatchReviewForActor(
  actor: AuthenticatedActor,
  input: { batchId: string },
  dependencies: NarImportDependencies,
) {
  assertImportAuthority(actor);
  const batch = await dependencies.repository.getBatch(input.batchId);
  if (!batch) throw new Error("Import batch not found.");
  const [rows, counts] = await Promise.all([
    dependencies.repository.listRows(input.batchId),
    dependencies.repository.countByDisposition(input.batchId),
  ]);
  return { batch, rows, counts };
}

export async function mapNarImportCompanyForActor(
  actor: AuthenticatedActor,
  input: {
    externalClientId: string;
    companyId: string;
    expectedCompanyId?: string | null;
    confirmed?: true;
  },
  dependencies: NarImportDependencies,
) {
  const staff = assertImportAuthority(actor);
  if (input.confirmed !== true) throw new Error("Company mapping requires explicit confirmation.");
  await dependencies.repository.mapExternalReference({
    externalClientId: input.externalClientId,
    companyId: input.companyId,
    mappedBy: staff.userId!,
    authUserId: staff.authUserId,
    expectedCompanyId: input.expectedCompanyId ?? null,
  });
  return { mapped: true as const };
}

const createUploadSchema = z
  .object({
    fileName: z.string().trim().min(1).max(255),
    sizeBytes: z.number().int().positive().max(MAX_WORKBOOK_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

const uploadChunkSchema = z
  .object({
    sessionId: z.string().guid(),
    chunkIndex: z.number().int().min(0).max(63),
    bodyBase64: z.string().min(1).max(UPLOAD_CHUNK_BASE64_LENGTH),
  })
  .strict();

const stageSchema = z
  .object({
    sessionId: z.string().guid(),
    sheetName: z.string().trim().min(1).max(120).optional(),
    // Chosen by the staff member, never read out of the sheet name. The supplied
    // sheet is called "8.2025" and is historical; inferring a period from that
    // would silently activate the wrong year's cases.
    returnYear: z.number().int().min(1900).max(2100),
  })
  .strict();

export const createNarImportUpload = createServerFn({ method: "POST" })
  .validator(createUploadSchema)
  .handler(({ data }) =>
    withContext((actor, dependencies) => createNarImportUploadForActor(actor, data, dependencies)),
  );

export const uploadNarImportChunk = createServerFn({ method: "POST" })
  .validator(uploadChunkSchema)
  .handler(({ data }) =>
    withContext((actor, dependencies) =>
      stageNarImportChunkForActor(
        actor,
        {
          sessionId: data.sessionId,
          chunkIndex: data.chunkIndex,
          bytes: base64ToBytes(data.bodyBase64),
        },
        dependencies,
      ),
    ),
  );

/** Parses and stages the workbook assembled from an upload session's chunks. */
export const stageNarImportBatch = createServerFn({ method: "POST" })
  .validator(stageSchema)
  .handler(({ data }) =>
    withContext((actor, dependencies) => stageNarImportUploadForActor(actor, data, dependencies)),
  );

export const listNarImportBatches = createServerFn({ method: "GET" })
  .validator(z.object({}).strict())
  .handler(() =>
    withContext(async (actor, dependencies) => {
      assertImportAuthority(actor);
      return dependencies.repository.listBatches();
    }),
  );

export const getNarImportBatchReview = createServerFn({ method: "GET" })
  .validator(z.object({ batchId: z.string().guid() }).strict())
  .handler(({ data }) =>
    withContext((actor, dependencies) =>
      getNarImportBatchReviewForActor(actor, data, dependencies),
    ),
  );

export const mapNarImportCompany = createServerFn({ method: "POST" })
  .validator(
    z
      .object({
        externalClientId: z.string().trim().min(1).max(120),
        companyId: z.string().guid(),
        expectedCompanyId: z.string().guid().nullable().optional(),
        confirmed: z.literal(true),
      })
      .strict(),
  )
  .handler(({ data }) =>
    withContext((actor, dependencies) => mapNarImportCompanyForActor(actor, data, dependencies)),
  );

export async function previewNarApplyForActor(
  actor: AuthenticatedActor,
  input: unknown,
  repository: Pick<NarApplyRepository, "preview">,
) {
  assertImportAuthority(actor);
  return repository.preview(actor, narPreviewSchema.parse(input));
}
export async function executeNarApplyForActor(
  actor: AuthenticatedActor,
  input: unknown,
  repository: Pick<NarApplyRepository, "execute">,
) {
  assertImportAuthority(actor);
  return repository.execute(actor, narExecuteSchema.parse(input));
}
const applyContext = createServerOnlyFn(async () => {
  const [{ getRequest }, { requireActor }, { currentProviderMode }, { createNarApplyRepository }] =
    await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
      import("@/server/provider-mode"),
      import("./apply"),
    ]);
  if (currentProviderMode() !== "live") throw new Error("Demo imports are read-only.");
  const actor = assertImportAuthority(await requireActor(getRequest()));
  return { actor, repository: createNarApplyRepository() };
});
const jobSchema = z.object({ jobId: z.string().guid() }).strict();
export const previewNarApply = createServerFn({ method: "POST" })
  .validator(narPreviewSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return previewNarApplyForActor(c.actor, data, c.repository);
  });
export const executeNarApply = createServerFn({ method: "POST" })
  .validator(narExecuteSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return executeNarApplyForActor(c.actor, data, c.repository);
  });
export const getNarApplyJob = createServerFn({ method: "GET" })
  .validator(jobSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return c.repository.getJob(c.actor, data.jobId);
  });
export const listNarApplyJobs = createServerFn({ method: "GET" })
  .validator(jobHistorySchema.extend({ batchId: z.string().guid() }).strict())
  .handler(async ({ data }) => {
    const c = await applyContext();
    const { batchId, ...history } = data;
    return c.repository.listJobs(c.actor, batchId, history);
  });
export const getNarApplyOptions = createServerFn({ method: "GET" })
  .validator(z.object({}).strict())
  .handler(async () => {
    const c = await applyContext();
    return c.repository.listOptions(c.actor);
  });
export const resumeNarApplyJob = createServerFn({ method: "POST" })
  .validator(jobSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    const { runNarApplyChunk } = await import("./apply");
    return runNarApplyChunk({ repository: c.repository, actor: c.actor, jobId: data.jobId });
  });
export const cancelNarApplyJob = createServerFn({ method: "POST" })
  .validator(jobSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return c.repository.cancel(c.actor, data.jobId);
  });
export const previewNarCompensation = createServerFn({ method: "GET" })
  .validator(jobSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return c.repository.compensationPreview(c.actor, data.jobId);
  });

export const confirmNarBatchYear = createServerFn({ method: "POST" })
  .validator(narYearConfirmationSchema)
  .handler(async ({ data }) => {
    const c = await applyContext();
    return c.repository.confirmYear(c.actor, data);
  });
