import assert from "node:assert/strict";
import { test } from "node:test";
import {
  emptyBackupState,
  backupHealth,
  backupIntervals,
  backupStateSchema,
  backupCommand,
} from "./backups.ts";

const id = "11111111-1111-4111-8111-111111111111";
const base = emptyBackupState(id);
const verifiedAt = new Date("2026-12-15T01:00:00Z");
function snapshot(
  status = "verified" as "pending" | "unverified" | "verified" | "failed",
  overrides = {},
) {
  return {
    id: "22222222-2222-4222-8222-222222222222",
    createdAt: "2026-12-15T00:55:00.000Z",
    status,
    job: null,
    archive: status === "pending" ? null : { sha256: "a".repeat(64), bytes: 700 },
    database:
      status === "pending"
        ? null
        : {
            tables: 71,
            migrations: 56,
            ledgerSha256: "b".repeat(64),
            companies: 1,
            annualReturns: 1,
            contacts: 0,
            activeReminders: 0,
            outbox: 0,
          },
    storage: status === "pending" ? null : { objects: 1, sha256: "c".repeat(64) },
    verifiedAt: status === "verified" ? verifiedAt.toISOString() : null,
    lastAttemptAt: status === "pending" ? null : verifiedAt.toISOString(),
    verificationAttempts: status === "verified" ? 1 : 0,
    ...overrides,
  };
}
test("new firms are monitored as not backed up and policy is explicit", () => {
  assert.equal(backupIntervals.dueAfterHours, 24);
  assert.equal(backupIntervals.staleAfterHours, 48);
  assert.equal(base.revision, 1);
  assert.deepEqual(base.snapshots, []);
  const h = backupHealth(base, verifiedAt);
  assert.equal(h.state, "never");
  assert.equal(h.lastVerifiedAt, null);
  assert.equal(h.dueAt, null);
  assert.equal(backupStateSchema.parse(base).firmId, id);
});
test("only a completed restore moves a firm to current, then due and stale at exact boundaries", () => {
  const unverified = backupStateSchema.parse({
    ...base,
    snapshots: [snapshot("unverified", { verifiedAt: null })],
  });
  assert.equal(backupHealth(unverified, verifiedAt).state, "unverified");
  const state = backupStateSchema.parse({ ...base, snapshots: [snapshot()] });
  assert.equal(backupHealth(state, new Date("2026-12-15T01:59:59.999Z")).state, "current");
  assert.equal(backupHealth(state, new Date("2026-12-16T01:00:00Z")).state, "due");
  assert.equal(backupHealth(state, new Date("2026-12-16T23:59:59.999Z")).state, "due");
  assert.equal(backupHealth(state, new Date("2026-12-17T01:00:00Z")).state, "stale");
  const h = backupHealth(state, verifiedAt);
  assert.equal(h.lastVerifiedAt, verifiedAt.toISOString());
  assert.equal(h.dueAt, "2026-12-16T01:00:00.000Z");
  assert.equal(h.staleAt, "2026-12-17T01:00:00.000Z");
});
test("failed attempts and running work cannot report healthy even with an older success", () => {
  const older = snapshot("verified", { id: "33333333-3333-4333-8333-333333333333" });
  for (const status of ["failed", "unverified"] as const) {
    const state = backupStateSchema.parse({
      ...base,
      snapshots: [
        older,
        snapshot(status, { archive: { sha256: "a".repeat(64), bytes: 700 }, verifiedAt: null }),
      ],
    });
    const health = backupHealth(state, verifiedAt);
    assert.equal(health.state, status);
    assert.equal(health.lastVerifiedAt, verifiedAt.toISOString());
  }
  for (const action of ["backup", "verify"] as const) {
    const pending = snapshot("pending", { job: { action, startedAt: verifiedAt.toISOString() } });
    const state = backupStateSchema.parse({ ...base, snapshots: [older, pending] });
    assert.equal(
      backupHealth(state, verifiedAt).state,
      action === "backup" ? "backing_up" : "verifying",
    );
  }
});
test("commands are strict and local; no path, command string, destination or provider option is accepted", () => {
  const backup = { action: "backup", firmId: id, revision: 1 };
  assert.equal(backupCommand.parse(backup).action, "backup");
  const verify = {
    action: "verifyBackup",
    firmId: id,
    revision: 1,
    backupId: "22222222-2222-4222-8222-222222222222",
  };
  assert.equal(backupCommand.parse(verify).action, "verifyBackup");
  for (const bad of [
    null,
    { ...backup, revision: 0 },
    { ...backup, firmId: "production" },
    { ...backup, command: "rm" },
    { ...backup, endpoint: "https://other.invalid" },
    { ...verify, backupId: "../other" },
  ])
    assert.throws(() => backupCommand.parse(bad));
});
