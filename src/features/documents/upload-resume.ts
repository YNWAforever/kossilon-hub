import { z } from "zod";
import { DOCUMENT_CATEGORIES } from "./types";

const attemptSchema = z
  .object({
    uploadRequestId: z.string().guid(),
    fileName: z.string().min(1).max(255),
    contentType: z.enum(["application/pdf", "image/png", "image/jpeg"]),
    sizeBytes: z
      .number()
      .int()
      .positive()
      .max(10 * 1024 * 1024),
    checksum: z.string().regex(/^[a-f0-9]{64}$/),
    category: z.enum(DOCUMENT_CATEGORIES),
    checklistItemId: z.string().guid().optional(),
    phase: z.enum([
      "prepared",
      "confirming",
      "sending",
      "uncertain",
      "received",
      "expired",
      "rejected",
    ]),
  })
  .strict();
export type UploadAttempt = z.infer<typeof attemptSchema>;

/**
 * Received, expired and rejected attempts have a settled outcome: nothing is
 * left to resume, so they are not kept (M10). Keeping them is what used to fill
 * the 64-row journal and then refuse every new upload.
 */
const SETTLED_PHASES: ReadonlySet<UploadAttempt["phase"]> = new Set([
  "received",
  "expired",
  "rejected",
]);
export function isUnresolvedUploadAttempt(attempt: UploadAttempt) {
  return !SETTLED_PHASES.has(attempt.phase);
}

/** Metadata only: never persist file bytes, credentials or a client-supplied actor. */
export function createUploadJournal(
  scope: { actorScope: string; companyId: string; caseId: string },
  storage: () => Pick<Storage, "getItem" | "setItem"> = () => sessionStorage,
) {
  const key = `kossilon:upload-resume:v1:${JSON.stringify(scope)}`;
  const read = (): UploadAttempt[] => {
    try {
      const value = storage().getItem(key);
      return value === null ? [] : z.array(attemptSchema).max(64).parse(JSON.parse(value));
    } catch {
      throw new Error("無法讀取上載恢復紀錄；請保留畫面並聯絡負責同事，避免重複上載。");
    }
  };
  const write = (rows: UploadAttempt[]) => {
    try {
      storage().setItem(key, JSON.stringify(rows));
    } catch {
      throw new Error("無法保存上載恢復紀錄；尚未確認的上載請保留原檔後再試。");
    }
  };
  return {
    read,
    save(attempt: UploadAttempt) {
      const parsed = attemptSchema.parse(attempt);
      // Settled rows (including any an older build left behind) are pruned on
      // every write; a settled attempt replaces and removes its own row.
      const rows = read().filter(
        (row) => row.uploadRequestId !== parsed.uploadRequestId && isUnresolvedUploadAttempt(row),
      );
      if (isUnresolvedUploadAttempt(parsed)) rows.push(parsed);
      if (rows.length > 64) throw new Error("上載恢復紀錄已滿，請聯絡負責同事核對未完成的上載。");
      write(rows);
    },
    /** The client's explicit choice to stop tracking an attempt. */
    discard(uploadRequestId: string) {
      write(read().filter((row) => row.uploadRequestId !== uploadRequestId));
    },
  };
}

/**
 * A server error that names a definite refusal of this request. Repeating the
 * same request with the same file cannot succeed, and the server committed
 * nothing for it (it threw inside the request), so the attempt is settled.
 *
 * "Unauthorized:" is deliberately absent: it means the session ended, not that
 * the file was refused. An earlier try may have committed, and the same request
 * can still be resumed after signing in again.
 */
const PERMANENT_REJECTIONS = [
  /^Forbidden:/,
  /^Unsupported extension\b/,
  /^Content type does not match\b/,
  /^Document size must be\b/,
  /^Invalid SHA-256 checksum\b/,
  /^Uploaded (size|checksum) does not match intent\b/,
  /\bdoes not belong to the (case|company)\b/,
  /^Operating profile does not allow document uploads\b/,
];

function isValidationFailure(error: Error) {
  if (error.name === "ZodError") return true;
  try {
    const issues: unknown = JSON.parse(error.message);
    return (
      Array.isArray(issues) &&
      issues.length > 0 &&
      issues.every(
        (issue) =>
          typeof issue === "object" && issue !== null && "code" in issue && "path" in issue,
      )
    );
  } catch {
    return false;
  }
}

/**
 * M10: only a lost or unexplained outcome is "uncertain" (the server may have
 * committed, so the same request identity must be resumed). A definite
 * rejection is "rejected" and a server-reported expiry is "expired"; neither
 * can be resumed, so neither may trap the file.
 */
export function classifyUploadFailure(error: unknown): "rejected" | "expired" | "uncertain" {
  if (!(error instanceof Error) || error instanceof TypeError) return "uncertain";
  if (/^Upload intent expired\b/.test(error.message)) return "expired";
  if (isValidationFailure(error)) return "rejected";
  return PERMANENT_REJECTIONS.some((pattern) => pattern.test(error.message))
    ? "rejected"
    : "uncertain";
}

export function matchesUploadFile(
  attempt: UploadAttempt,
  file: {
    fileName: string;
    contentType: string;
    sizeBytes: number;
    checksum: string;
  },
) {
  return (
    attempt.fileName === file.fileName &&
    attempt.contentType === file.contentType &&
    attempt.sizeBytes === file.sizeBytes &&
    attempt.checksum === file.checksum
  );
}
