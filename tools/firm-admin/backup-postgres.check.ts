import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Registry } from "./registry.ts";
import { BackupMonitor } from "./backup-monitor.ts";
import { backupHealth } from "./backups.ts";
import { localProvider } from "./local-provider.ts";
import { EXPECTED_MIGRATIONS } from "../../src/features/operations/schema-health.ts";

test("an actual local Postgres backup restores after its source disappears and checksums and inventory match", async () => {
  const root = mkdtempSync(join(tmpdir(), "comsec-backup-pg-"));
  const registry = new Registry(root);
  const monitor = new BackupMonitor(root);
  const local = await localProvider();
  try {
    registry.submit({ action: "create", firm: "alpha", plan: "starter" });
    await registry.drain(local.run);
    const firm = registry.list()[0];
    assert.equal(firm.status, "ready");
    let state = monitor.submit(firm, { action: "backup", firmId: firm.id, revision: 1 });
    const backupId = state.snapshots[0].id;
    await monitor.drain(local.backups, () => registry.list());
    state = monitor.get(firm.id);
    let snapshot = state.snapshots[0];
    assert.equal(snapshot.status, "unverified", JSON.stringify(snapshot));
    assert.equal(snapshot.database?.migrations, EXPECTED_MIGRATIONS.length);
    assert(snapshot.database!.tables >= 71);
    assert.equal(snapshot.database?.companies, 1);
    assert.equal(snapshot.database?.annualReturns, 1);
    assert.equal(snapshot.storage?.objects, 1);
    assert.equal(
      readFileSync(join(root, "backups", backupId + ".dump"))
        .subarray(0, 5)
        .toString(),
      "PGDMP",
    );
    assert.equal(backupHealth(state, new Date()).state, "unverified");
    const archiveBefore = snapshot.archive;
    const storageBefore = snapshot.storage;

    monitor.submit(firm, {
      action: "verifyBackup",
      firmId: firm.id,
      revision: state.revision,
      backupId,
    });
    await monitor.drain(local.backups, () => registry.list());
    state = monitor.get(firm.id);
    snapshot = state.snapshots[0];
    assert.equal(snapshot.status, "verified", JSON.stringify(snapshot));
    assert.equal(snapshot.verificationAttempts, 1);
    assert.deepEqual(snapshot.archive, archiveBefore);
    assert.deepEqual(snapshot.storage, storageBefore);
    assert.equal(backupHealth(state, new Date()).state, "current");

    // Remove the live source and its temporary storage. The durable archive
    // must still restore into a brand-new, network-disabled recovery container.
    await local.dispose(firm);
    await assert.rejects(local.run("verify", firm));
    registry.submit({ action: "verify", id: firm.id, attempt: firm.attempt });
    await registry.drain(local.run);
    const blocked = registry.list()[0];
    assert.equal(blocked.receipt, null);
    monitor.submit(blocked, {
      action: "verifyBackup",
      firmId: firm.id,
      revision: state.revision,
      backupId,
    });
    await monitor.drain(local.backups, () => registry.list());
    const restored = monitor.get(firm.id);
    assert.equal(restored.snapshots[0].status, "verified", JSON.stringify(restored));
    assert.equal(restored.snapshots[0].verificationAttempts, 2);
    assert.deepEqual(restored.snapshots[0].archive, archiveBefore);
    assert.deepEqual(restored.snapshots[0].storage, storageBefore);
    assert.deepEqual(restored.snapshots[0].database, snapshot.database);
    assert.equal(backupHealth(restored, new Date()).state, "current");
    await local.dispose(blocked);
    console.log(
      JSON.stringify({
        backupId,
        tables: snapshot.database?.tables,
        migrations: snapshot.database?.migrations,
        restoredAfterSourceRemoval: true,
        archiveSha256: archiveBefore?.sha256,
        storageSha256: storageBefore?.sha256,
      }),
    );
  } finally {
    for (const f of registry.list()) await local.dispose(f).catch(() => undefined);
    monitor.close();
    registry.close();
    rmSync(root, { recursive: true, force: true });
  }
});
