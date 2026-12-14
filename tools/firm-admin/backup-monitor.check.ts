import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Registry } from "./registry.ts";
import {
  BackupMonitor,
  BackupConflict,
  recoveryWorkspaceFor,
  type BackupProvider,
} from "./backup-monitor.ts";
import { backupHealth, backupStateSchema, type BackupDatabase } from "./backups.ts";
import { bindings, type Firm } from "./model.ts";
const digest = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const database: BackupDatabase = {
  tables: 71,
  migrations: 56,
  ledgerSha256: "b".repeat(64),
  companies: 1,
  annualReturns: 1,
  contacts: 0,
  activeReminders: 0,
  outbox: 0,
};
const archive = new Uint8Array([80, 71, 68, 77, 80, 1, 2, 3, 255]);
const storage = new TextEncoder().encode(
  JSON.stringify({
    objects: [{ path: "owner", content: "fictional", sha256: "c".repeat(64) }],
  }),
);
function fixture(t: import("node:test").TestContext) {
  const root = mkdtempSync(join(tmpdir(), "comsec-backups-"));
  const registry = new Registry(root);
  const monitor = new BackupMonitor(root);
  t.after(() => {
    monitor.close();
    registry.close();
    rmSync(root, { recursive: true, force: true });
  });
  return { root, registry, monitor };
}
async function ready(r: Registry, firm: "alpha" | "beta" = "alpha") {
  r.submit({ action: "create", firm, plan: "starter" });
  await r.drain(async (step, f) =>
    step === "verify"
      ? {
          ...bindings(f),
          activeReminders: 0,
          contacts: 0,
          outbox: 0,
          companies: 1,
          protected: true,
          dispatch: false,
          cron: false,
        }
      : undefined,
  );
  return r.list().find((f) => f.firm === firm)!;
}
function fake(overrides: Partial<BackupProvider> = {}): BackupProvider {
  return {
    createBackup: async () => ({ archive, storage, database }),
    verifyBackup: async (_firm, snapshot, bytes, inventory) => ({
      archiveSha256: digest(bytes),
      storageSha256: digest(inventory),
      database: snapshot.database!,
      recoveryWorkspace: recoveryWorkspaceFor(snapshot.id),
    }),
    ...overrides,
  };
}
const firms = (r: Registry) => () => r.list();
test("backup is durable with checksums, restoration is explicit and success is monitored", async (t) => {
  const { root, registry: r, monitor: m } = fixture(t);
  const firm = await ready(r);
  assert.equal(await m.drain(fake(), firms(r)), undefined);
  assert.equal(m.get(firm.id).snapshots.length, 0);
  const queued = m.submit(firm, { action: "backup", firmId: firm.id, revision: 1 });
  assert.equal(queued.snapshots[0].job?.action, "backup");
  assert.equal(backupHealth(m.get(firm.id), new Date()).state, "backing_up");
  let captured: Uint8Array | undefined;
  const provider = fake({
    createBackup: async (_f, id) => {
      assert.equal(id, queued.snapshots[0].id);
      return { archive, storage, database };
    },
  });
  await m.drain(provider, firms(r));
  let state = m.get(firm.id);
  const snapshot = state.snapshots[0];
  assert.equal(snapshot.status, "unverified");
  assert.equal(snapshot.job, null);
  assert.equal(snapshot.archive?.sha256, digest(archive));
  assert.equal(snapshot.archive?.bytes, archive.length);
  assert.equal(snapshot.storage?.sha256, digest(storage));
  assert.equal(snapshot.storage?.objects, 1);
  assert.deepEqual(snapshot.database, database);
  assert.equal(snapshot.verifiedAt, null);
  assert.deepEqual(
    new Uint8Array(readFileSync(join(root, "backups", snapshot.id + ".dump"))),
    archive,
  );
  assert.equal(backupHealth(state, new Date()).state, "unverified");
  const verify = m.submit(firm, {
    action: "verifyBackup",
    firmId: firm.id,
    revision: state.revision,
    backupId: snapshot.id,
  });
  assert.equal(backupHealth(verify, new Date()).state, "verifying");
  await m.drain(
    fake({
      verifyBackup: async (_f, snap, dump, inventory) => {
        captured = dump;
        assert.deepEqual(new Uint8Array(inventory), storage);
        assert.equal(snap.id, snapshot.id);
        return {
          archiveSha256: digest(dump),
          storageSha256: digest(inventory),
          database: snap.database!,
          recoveryWorkspace: recoveryWorkspaceFor(snap.id),
        };
      },
    }),
    firms(r),
  );
  state = m.get(firm.id);
  const verified = state.snapshots[0];
  assert.deepEqual(captured, archive);
  assert.equal(verified.status, "verified");
  assert.equal(verified.verificationAttempts, 1);
  assert.equal(
    verified.verifiedAt,
    new Date(Date.now() < 0 ? 0 : Date.parse(verified.lastAttemptAt!)).toISOString(),
  );
  assert.equal(backupHealth(state, new Date(verified.verifiedAt!)).state, "current");
  assert.deepEqual(backupStateSchema.parse(state), state);
});
test("failed capture and failed restoration are visible, retry keeps the archive and stale commands cannot act", async (t) => {
  const { root, registry: r, monitor: m } = fixture(t);
  const firm = await ready(r);
  m.submit(firm, { action: "backup", firmId: firm.id, revision: 1 });
  await m.drain(
    fake({
      createBackup: async () => {
        throw Error("secret host detail");
      },
    }),
    firms(r),
  );
  let state = m.get(firm.id);
  let failed = state.snapshots[0];
  assert.equal(failed.status, "failed");
  assert.equal(failed.archive, null);
  assert.equal(backupHealth(state, new Date()).state, "failed");
  assert(!JSON.stringify(state).includes("secret host detail"));
  assert(!existsSync(join(root, "backups", failed.id + ".dump")));
  assert.throws(
    () =>
      m.submit(firm, {
        action: "verifyBackup",
        firmId: firm.id,
        revision: state.revision,
        backupId: failed.id,
      }),
    BackupConflict,
  );
  m.submit(firm, { action: "backup", firmId: firm.id, revision: state.revision });
  await m.drain(fake(), firms(r));
  state = m.get(firm.id);
  const target = state.snapshots.at(-1)!;
  assert.equal(target.status, "unverified");
  const verify = {
    action: "verifyBackup" as const,
    firmId: firm.id,
    revision: state.revision,
    backupId: target.id,
  };
  m.submit(firm, verify);
  assert.throws(
    () => m.submit(firm, { action: "backup", firmId: firm.id, revision: state.revision }),
    BackupConflict,
  );
  await m.drain(
    fake({
      verifyBackup: async () => {
        throw Error("restore failed at internal host");
      },
    }),
    firms(r),
  );
  state = m.get(firm.id);
  failed = state.snapshots.at(-1)!;
  assert.equal(failed.status, "failed");
  assert.equal(failed.archive?.sha256, digest(archive));
  assert.equal(failed.verifiedAt, null);
  assert.equal(backupStateSchema.parse(state).snapshots.at(-1)?.verificationAttempts, 1);
  assert(
    !JSON.stringify(state).includes("internal host") &&
      !JSON.stringify(state).includes("secret host detail"),
  );
  assert.throws(() => m.submit(firm, verify), BackupConflict);
  assert.throws(() => m.submit(firm, { ...verify, revision: state.revision + 1 }), BackupConflict);
  m.submit(firm, { ...verify, revision: state.revision });
  await m.drain(fake(), firms(r));
  state = m.get(firm.id);
  const restored = state.snapshots.at(-1)!;
  assert.equal(restored.status, "verified");
  assert.equal(restored.verificationAttempts, 2);
  assert.deepEqual(
    new Uint8Array(readFileSync(join(root, "backups", restored.id + ".dump"))),
    archive,
  );
});
test("tampered files, swapped firm receipts and failed restores cannot be recorded as verified", async (t) => {
  const { root, registry: r, monitor: m } = fixture(t);
  const firm = await ready(r);
  const other = await ready(r, "beta");
  m.submit(firm, { action: "backup", firmId: firm.id, revision: 1 });
  await m.drain(fake(), firms(r));
  let state = m.get(firm.id);
  const target = state.snapshots[0];
  const path = join(root, "backups", target.id + ".dump");
  writeFileSync(path, Buffer.concat([Buffer.from(archive), Buffer.from([0])]));
  let providerCalled = false;
  m.submit(firm, {
    action: "verifyBackup",
    firmId: firm.id,
    revision: state.revision,
    backupId: target.id,
  });
  await m.drain(
    fake({
      verifyBackup: async () => {
        providerCalled = true;
        throw Error("should not run");
      },
    }),
    firms(r),
  );
  assert.equal(providerCalled, false);
  state = m.get(firm.id);
  assert.equal(state.snapshots[0].status, "failed");
  writeFileSync(path, archive);
  for (const mutation of [
    { archiveSha256: "d".repeat(64) },
    { storageSha256: "e".repeat(64) },
    { database: { ...database, tables: 70 } },
    { recoveryWorkspace: (boot: Firm) => bindings(boot).workspace },
  ]) {
    m.submit(firm, {
      action: "verifyBackup",
      firmId: firm.id,
      revision: m.get(firm.id).revision,
      backupId: target.id,
    });
    await m.drain(
      fake({
        verifyBackup: async (_f, snap, bytes, inventory) => {
          const receipt = {
            archiveSha256: digest(bytes),
            storageSha256: digest(inventory),
            database: snap.database!,
            recoveryWorkspace: recoveryWorkspaceFor(snap.id),
          };
          return {
            ...receipt,
            ...Object.fromEntries(
              Object.entries(mutation).map(([k, v]) => [k, typeof v === "function" ? v(snap) : v]),
            ),
          } as typeof receipt;
        },
      }),
      firms(r),
    );
    assert.equal(m.get(firm.id).snapshots[0].status, "failed");
  }
  assert.equal(m.get(other.id).snapshots.length, 0);
});
test("queued backup survives a clean process restart and refuses a second owner or non-ready firm", async (t) => {
  const { root, registry: r, monitor: m } = fixture(t);
  const firm = await ready(r);
  m.submit(firm, { action: "backup", firmId: firm.id, revision: 1 });
  assert.throws(() => new BackupMonitor(root));
  m.close();
  r.submit({ action: "verify", id: firm.id, attempt: firm.attempt });
  r.markDisposed(firm.id);
  const blocked = r.list()[0];
  const reopened = new BackupMonitor(root);
  try {
    assert.throws(
      () =>
        reopened.submit(blocked, {
          action: "backup",
          firmId: firm.id,
          revision: reopened.get(firm.id).revision,
        }),
      BackupConflict,
    );
    await reopened.drain(fake(), firms(r));
    assert.equal(reopened.get(firm.id).snapshots[0].status, "failed");
  } finally {
    reopened.close();
  }
});
