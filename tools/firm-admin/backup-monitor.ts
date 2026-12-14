import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  backupCommand,
  backupDatabaseSchema,
  backupStateSchema,
  emptyBackupState,
  type BackupCommand,
  type BackupDatabase,
  type BackupSnapshot,
  type BackupState,
} from "./backups.ts";
import type { Firm } from "./model.ts";

export type BackupCapture = { archive: Uint8Array; storage: Uint8Array; database: BackupDatabase };
export type BackupVerificationReceipt = {
  archiveSha256: string;
  storageSha256: string;
  database: BackupDatabase;
  recoveryWorkspace: string;
};
export type BackupProvider = {
  createBackup(firm: Firm, backupId: string): Promise<BackupCapture>;
  verifyBackup(
    firm: Firm,
    snapshot: BackupSnapshot,
    archive: Uint8Array,
    storage: Uint8Array,
  ): Promise<BackupVerificationReceipt>;
};
export class BackupConflict extends Error {}
export class BackupArtifactMissing extends Error {}
const uuid = z.uuid();
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const verificationSchema = z.strictObject({
  archiveSha256: sha256,
  storageSha256: sha256,
  database: backupDatabaseSchema,
  recoveryWorkspace: z.string(),
});
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
export function recoveryWorkspaceFor(backupId: string) {
  return "comsec-e5-recovery-" + uuid.parse(backupId).replaceAll("-", "");
}
function storageCount(bytes: Uint8Array) {
  const parsed = z
    .object({ objects: z.array(z.strictObject({ path: z.string(), content: z.string(), sha256 })) })
    .strict()
    .parse(JSON.parse(new TextDecoder().decode(bytes)));
  return parsed.objects.length;
}

// Durable job metadata lives in the local registry directory. Archives contain
// fictional local fixtures only. They are never sent to a provider or the app.
export class BackupMonitor {
  private lock: DatabaseSync;
  private db: DatabaseSync;
  private closed = false;
  private pending?: Promise<void>;
  private now: () => Date;
  private dir: string;
  constructor(root: string, options: { now?: () => Date } = {}) {
    this.now = options.now ?? (() => new Date());
    this.dir = join(root, "backups");
    this.lock = new DatabaseSync(join(root, "backup-worker.sqlite"));
    try {
      this.lock.exec("begin exclusive");
      this.db = new DatabaseSync(join(root, "backups.sqlite"));
      this.db.exec(
        "create table if not exists backup_states (firm_id text primary key, state text not null)",
      );
    } catch {
      this.lock.close();
      throw Error("Cannot open backup monitor. Check the directory and other running consoles.");
    }
  }
  close() {
    if (!this.closed) {
      this.db.close();
      this.lock.close();
      this.closed = true;
    }
  }
  get(firmId: string): BackupState {
    const id = uuid.parse(firmId);
    const row = this.db
      .prepare("select firm_id,state from backup_states where firm_id=?")
      .get(id) as { firm_id: string; state: string } | undefined;
    if (!row) return emptyBackupState(id);
    if (row.firm_id !== id) throw Error("Backup identity mismatch");
    const state = backupStateSchema.parse(JSON.parse(row.state));
    if (state.firmId !== id) throw Error("Backup identity mismatch");
    return state;
  }
  private save(state: BackupState) {
    const checked = backupStateSchema.parse(state);
    this.db
      .prepare(
        "insert into backup_states(firm_id,state) values(?,?) on conflict(firm_id) do update set state=excluded.state",
      )
      .run(checked.firmId, JSON.stringify(checked));
    return checked;
  }
  submit(firm: Firm, raw: unknown): BackupState {
    const input: BackupCommand = backupCommand.parse(raw);
    if (firm.id !== input.firmId) throw new BackupConflict("Wrong firm");
    const state = this.get(input.firmId);
    if (state.revision !== input.revision || state.snapshots.some((item) => item.job !== null))
      throw new BackupConflict("Backup monitor changed or is busy");
    if (input.action === "backup" && (firm.status !== "ready" || !firm.receipt))
      throw new BackupConflict("Workspace is not ready");
    const at = this.now().toISOString();
    if (input.action === "backup") {
      state.snapshots.push({
        id: randomUUID(),
        createdAt: at,
        status: "pending",
        job: { action: "backup", startedAt: at },
        archive: null,
        database: null,
        storage: null,
        verifiedAt: null,
        lastAttemptAt: null,
        verificationAttempts: 0,
      });
    } else {
      const target = state.snapshots.find((item) => item.id === input.backupId);
      if (!target?.archive || !target.database || !target.storage)
        throw new BackupConflict("No restorable snapshot");
      target.status = "pending";
      target.job = { action: "verify", startedAt: at };
    }
    state.revision++;
    return this.save(state);
  }
  private file(backupId: string, extension: "dump" | "storage") {
    return join(this.dir, uuid.parse(backupId) + "." + extension);
  }
  private checkFile(path: string) {
    if (!existsSync(path)) throw new BackupArtifactMissing();
    const info = lstatSync(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new BackupArtifactMissing();
  }
  private write(backupId: string, extension: "dump" | "storage", bytes: Uint8Array) {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const path = this.file(backupId, extension);
    if (existsSync(path)) this.checkFile(path);
    writeFileSync(path, bytes, { mode: 0o600 });
    this.checkFile(path);
  }
  private read(backupId: string, extension: "dump" | "storage") {
    const path = this.file(backupId, extension);
    this.checkFile(path);
    return new Uint8Array(readFileSync(path));
  }
  drain(provider: BackupProvider, firms: () => Firm[]) {
    if (!this.pending)
      this.pending = this.work(provider, firms).finally(() => {
        this.pending = undefined;
      });
    return this.pending;
  }
  private async work(provider: BackupProvider, firms: () => Firm[]) {
    for (;;) {
      let state: BackupState | undefined;
      for (const candidate of this.list()) {
        if (candidate.snapshots.some((item) => item.job !== null)) {
          state = candidate;
          break;
        }
      }
      if (!state) return;
      const snapshot = state.snapshots.find((item) => item.job !== null) as BackupSnapshot;
      const action = snapshot.job!.action;
      const attemptedAt = this.now().toISOString();
      try {
        const firm = firms().find((item) => item.id === state.firmId);
        if (!firm) throw Error("Unknown firm");
        if (action === "backup") {
          if (firm.status !== "ready" || !firm.receipt) throw Error("Not ready");
          if (snapshot.archive) throw Error("Already archived");
          const captured = await provider.createBackup(structuredClone(firm), snapshot.id);
          if (
            !(captured.archive instanceof Uint8Array) ||
            !captured.archive.byteLength ||
            !(captured.storage instanceof Uint8Array)
          )
            throw Error("Incomplete capture");
          const database = backupDatabaseSchema.parse(captured.database);
          const objects = storageCount(captured.storage);
          const archiveSha256 = digest(captured.archive);
          const storageSha256 = digest(captured.storage);
          this.write(snapshot.id, "dump", captured.archive);
          this.write(snapshot.id, "storage", captured.storage);
          const readback = this.read(snapshot.id, "dump");
          if (
            digest(readback) !== archiveSha256 ||
            readback.byteLength !== captured.archive.byteLength
          )
            throw Error("Archive readback mismatch");
          snapshot.archive = { sha256: archiveSha256, bytes: captured.archive.byteLength };
          snapshot.database = database;
          snapshot.storage = { objects, sha256: storageSha256 };
          snapshot.status = "unverified";
          snapshot.verifiedAt = null;
          snapshot.verificationAttempts = 0;
        } else {
          if (!snapshot.archive || !snapshot.database || !snapshot.storage)
            throw Error("No restorable snapshot");
          const bytes = this.read(snapshot.id, "dump");
          const inventory = this.read(snapshot.id, "storage");
          snapshot.verificationAttempts++;
          if (
            bytes.byteLength !== snapshot.archive.bytes ||
            digest(bytes) !== snapshot.archive.sha256 ||
            digest(inventory) !== snapshot.storage.sha256
          )
            throw Error("Artifact integrity check failed");
          const result = verificationSchema.parse(
            await provider.verifyBackup(
              structuredClone(firm),
              structuredClone(snapshot),
              bytes,
              inventory,
            ),
          );
          if (
            result.archiveSha256 !== snapshot.archive.sha256 ||
            result.storageSha256 !== snapshot.storage.sha256 ||
            result.recoveryWorkspace !== recoveryWorkspaceFor(snapshot.id) ||
            !isDeepStrictEqual(result.database, snapshot.database)
          )
            throw Error("Restored receipt mismatch");
          snapshot.verifiedAt = attemptedAt;
          snapshot.status = "verified";
        }
      } catch (error) {
        // Never retain provider diagnostics or filesystem paths in operator state.
        if (action === "backup") {
          for (const extension of ["dump", "storage"] as const) {
            try {
              const path = this.file(snapshot.id, extension);
              if (existsSync(path) && lstatSync(path).isFile() && !lstatSync(path).isSymbolicLink())
                rmSync(path);
            } catch {
              /* Retain no incomplete artifact. */
            }
          }
          snapshot.archive = null;
          snapshot.database = null;
          snapshot.storage = null;
          snapshot.verifiedAt = null;
          snapshot.verificationAttempts = 0;
        } else {
          snapshot.verifiedAt = null;
          if (error instanceof Error && error.message === "No restorable snapshot")
            snapshot.verificationAttempts++;
        }
        snapshot.status = "failed";
      }
      snapshot.lastAttemptAt = attemptedAt;
      snapshot.job = null;
      state.revision++;
      this.save(state);
    }
  }
  list() {
    return this.db
      .prepare("select firm_id from backup_states order by rowid")
      .all()
      .map((row) => this.get(String((row as { firm_id: string }).firm_id)));
  }
}
