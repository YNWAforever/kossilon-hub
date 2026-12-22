import { createMemoryRateLimiter } from "@/features/auth/rate-limit";

import {
  normalizeRequestAccess,
  type NormalizedRequestAccess,
  type RequestAccessResult,
  type RequestAccessSubmission,
} from "./types";

// Per-instance speed bump keyed by the submitted address. Serverless instances
// do not share memory; the unique pending index and manual review are the real
// guards. Five submissions per address per hour is far above human use.
const submissionLimiter = createMemoryRateLimiter({ limit: 5, windowMs: 60 * 60_000 });

/** The slice of the repository a public submission may touch. */
export type RequestAccessSubmissionRepository = {
  tableExists(): Promise<boolean>;
  create(input: NormalizedRequestAccess): Promise<unknown>;
  close(): Promise<void>;
};

/**
 * Stores one public request and answers the same way whether or not the address
 * already has a pending one. The caller is anonymous, so a `duplicate` field told
 * anyone who asked which addresses had applied to this firm. The review queue is
 * where that fact belongs, and the unique pending index still keeps one row.
 */
export async function submitRequestAccess(
  data: RequestAccessSubmission,
  openRepository: () => Promise<RequestAccessSubmissionRepository>,
): Promise<RequestAccessResult> {
  const normalized = normalizeRequestAccess(data);
  // Silently accept honeypot hits: a bot learns nothing from a generic success.
  if (normalized.honeypot) return { ok: true };

  const decision = submissionLimiter.consume(normalized.email);
  if (!decision.allowed) return { ok: false, code: "rate-limited" };

  let instance: RequestAccessSubmissionRepository | null = null;
  try {
    instance = await openRepository();
    if (!(await instance.tableExists())) return { ok: false, code: "unavailable" };
    await instance.create(normalized);
    return { ok: true };
  } catch {
    return { ok: false, code: "error" };
  } finally {
    await instance?.close().catch(() => undefined);
  }
}
