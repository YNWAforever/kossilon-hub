import { z } from "zod";

export const backupIntervals = { dueAfterHours: 24, staleAfterHours: 48 } as const;
export const backupStatuses = ["pending", "unverified", "verified", "failed"] as const;
export const backupActions = ["backup", "verifyBackup"] as const;
export type BackupAction = (typeof backupActions)[number];
const uuid = z.uuid();
const timestamp = z.iso.datetime();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
export const backupDatabaseSchema = z.strictObject({
  tables: z.number().int().nonnegative(),
  migrations: z.number().int().positive(),
  ledgerSha256: sha256,
  companies: z.number().int().nonnegative(),
  annualReturns: z.number().int().nonnegative(),
  contacts: z.literal(0),
  activeReminders: z.literal(0),
  outbox: z.literal(0),
});
export const backupStorageSchema = z.strictObject({
  objects: z.number().int().nonnegative(),
  sha256,
});
export type BackupDatabase = z.infer<typeof backupDatabaseSchema>;
export type BackupStorage = z.infer<typeof backupStorageSchema>;
const archive = z.strictObject({ sha256, bytes: z.number().int().positive() });
const job = z.strictObject({ action: z.enum(["backup", "verify"]), startedAt: timestamp });
export const backupSnapshotSchema = z.strictObject({
  id: uuid,
  createdAt: timestamp,
  status: z.enum(backupStatuses),
  job: job.nullable(),
  archive: archive.nullable(),
  database: backupDatabaseSchema.nullable(),
  storage: backupStorageSchema.nullable(),
  verifiedAt: timestamp.nullable(),
  lastAttemptAt: timestamp.nullable(),
  verificationAttempts: z.number().int().nonnegative(),
});
export type BackupSnapshot = z.infer<typeof backupSnapshotSchema>;
export const backupStateSchema = z.strictObject({
  firmId: uuid,
  revision: z.number().int().positive(),
  snapshots: z.array(backupSnapshotSchema),
});
export type BackupState = z.infer<typeof backupStateSchema>;
export const backupCommand = z.union([
  z.strictObject({
    action: z.literal("backup"),
    firmId: uuid,
    revision: z.number().int().positive(),
  }),
  z.strictObject({
    action: z.literal("verifyBackup"),
    firmId: uuid,
    revision: z.number().int().positive(),
    backupId: uuid,
  }),
]);
export type BackupCommand = z.infer<typeof backupCommand>;
export function isBackupCommand(value: unknown): value is BackupCommand {
  return backupCommand.safeParse(value).success;
}
export type BackupHealthState =
  | "never"
  | "backing_up"
  | "verifying"
  | "unverified"
  | "failed"
  | "current"
  | "due"
  | "stale";
export type BackupHealth = {
  state: BackupHealthState;
  lastVerifiedAt: string | null;
  dueAt: string | null;
  staleAt: string | null;
};
const hour = 3_600_000;
export function emptyBackupState(firmId: string): BackupState {
  return { firmId: uuid.parse(firmId), revision: 1, snapshots: [] };
}
export function backupHealth(state: BackupState, now: Date): BackupHealth {
  const checked = backupStateSchema.parse(state);
  const lastSuccess = [...checked.snapshots].reverse().find((item) => item.verifiedAt !== null);
  const lastVerifiedAt = lastSuccess?.verifiedAt ?? null;
  const successTime = lastVerifiedAt === null ? null : Date.parse(lastVerifiedAt);
  const dueAt =
    successTime === null
      ? null
      : new Date(successTime + backupIntervals.dueAfterHours * hour).toISOString();
  const staleAt =
    successTime === null
      ? null
      : new Date(successTime + backupIntervals.staleAfterHours * hour).toISOString();
  const latest = checked.snapshots.at(-1);
  let status: BackupHealthState;
  if (!latest) status = "never";
  else if (latest.job) status = latest.job.action === "backup" ? "backing_up" : "verifying";
  else if (latest.status === "pending") status = "unverified";
  else if (latest.status === "unverified" || latest.status === "failed") status = latest.status;
  else if (successTime === null) status = "failed";
  else if (now.getTime() < Date.parse(dueAt!)) status = "current";
  else if (now.getTime() < Date.parse(staleAt!)) status = "due";
  else status = "stale";
  return { state: status, lastVerifiedAt, dueAt, staleAt };
}
