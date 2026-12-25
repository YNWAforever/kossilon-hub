export type UploadCleanupRepository = {
  expireUploads(now: string): Promise<readonly { objectKey: string }[]>;
  listPendingUploadObjectDeletions?(
    limit: number,
  ): Promise<readonly { id: string; objectKey: string }[]>;
  markUploadObjectDeleted?(intentId: string, now: string): Promise<void>;
};

export type UploadCleanupSummary = {
  expired: number;
  deleted: number;
  failed: number;
};

export class UploadCleanupIncompleteError extends Error {
  constructor(readonly summary: UploadCleanupSummary) {
    super(
      `Stored object cleanup incomplete: ${summary.failed} deletion${summary.failed === 1 ? "" : "s"} failed and remain queued for retry.`,
    );
  }
}

export async function cleanupExpiredUploadObjects(
  repository: UploadCleanupRepository,
  storage: () => { delete(objectKey: string): Promise<void> },
  now: string,
): Promise<UploadCleanupSummary> {
  const expired = await repository.expireUploads(now);
  const listPending = repository.listPendingUploadObjectDeletions;
  const markDeleted = repository.markUploadObjectDeleted;
  if (!listPending || !markDeleted) {
    const target = storage();
    await Promise.all(expired.map((intent) => target.delete(intent.objectKey)));
    return { expired: expired.length, deleted: expired.length, failed: 0 };
  }

  const pending = await listPending.call(repository, 500);
  if (pending.length === 0) return { expired: expired.length, deleted: 0, failed: 0 };
  const target = storage();
  const outcomes = await Promise.allSettled(
    pending.map(async (intent) => {
      await target.delete(intent.objectKey);
      await markDeleted.call(repository, intent.id, now);
    }),
  );
  const deleted = outcomes.filter((outcome) => outcome.status === "fulfilled").length;
  const failed = outcomes.length - deleted;
  const summary = { expired: expired.length, deleted, failed };
  if (failed > 0) throw new UploadCleanupIncompleteError(summary);
  return summary;
}
