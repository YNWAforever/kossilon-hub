import type { TransactionSql } from "postgres";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { RecoveryEvidence } from "./controls";
import { validReceipt, type RecoveryReceipt } from "./recovery-http";
import { boundWorkspace, type Binding, type Workspace } from "./workspace";

// All writers acquire the workspace row before reading the latest timestamp.
// Receipt ids and archive digests are also unique across concurrent submissions.
export async function storeRecovery(
  tx: TransactionSql,
  workspace: Workspace,
  input: RecoveryReceipt,
) {
  if (!workspace.recoveryConfigured) return false;
  const binding = await boundWorkspace(tx, workspace, true);
  const r = validReceipt(input, Date.now());
  if (!binding || !r || binding.scope !== r.scope) return false;
  await assertApplicationWriteSchema(tx);
  const restore = r.kind === "restore";
  const [latest] =
    await tx`select exists(select from trust_recovery_receipts where scope_sha256=${binding.scope}
    and (kind='restore')=${restore} and observed_at>=${r.observedAt}) as replay`;
  if (latest.replay) return false;
  if (r.kind === "restore") {
    const [source] = await tx`select id from trust_recovery_receipts where id=${r.captureId}
      and scope_sha256=${binding.scope} and kind='capture' and observed_at<=${r.observedAt}`;
    if (!source) return false;
  }
  const facts = r.kind === "capture-failed" ? null : r;
  const inserted = await tx`insert into trust_recovery_receipts
    (id,scope_sha256,kind,observed_at,capture_id,archive_sha256,archive_bytes,database_sha256,storage_sha256,object_count)
    values (${r.id},${binding.scope},${r.kind},${r.observedAt},${r.kind === "restore" ? r.captureId : null},
      ${facts?.archiveSha256 ?? null},${r.kind === "capture" ? r.archiveBytes : null},
      ${facts?.databaseSha256 ?? null},${facts?.storageSha256 ?? null},${facts?.objects ?? null})
    on conflict do nothing returning id`;
  return inserted.length === 1;
}

export async function recoveryForBinding(
  tx: TransactionSql,
  binding: Binding,
): Promise<RecoveryEvidence> {
  // The newest capture and the last drill need not be the same snapshot.
  // Never pair a drill's database result with a different drill's objects.
  const rows = await tx<{ kind: string; observed_at: Date; db_ok: boolean; storage_ok: boolean }[]>`
    with latest as (
      (select * from trust_recovery_receipts where scope_sha256=${binding.scope}
        and kind<>'restore' order by observed_at desc limit 1)
      union all
      (select * from trust_recovery_receipts where scope_sha256=${binding.scope}
        and kind='restore' order by observed_at desc limit 1)
    )
    select r.kind,r.observed_at,
      r.archive_sha256=c.archive_sha256 and r.database_sha256=c.database_sha256 as db_ok,
      r.archive_sha256=c.archive_sha256 and r.storage_sha256=c.storage_sha256 and r.object_count=c.object_count as storage_ok
    from latest r left join trust_recovery_receipts c
      on c.id=r.capture_id and c.kind='capture' and c.scope_sha256=r.scope_sha256`;
  const capture = rows.find((item) => item.kind !== "restore");
  const drill = rows.find((item) => item.kind === "restore");
  const verification = drill
    ? { at: drill.observed_at.toISOString(), maxAgeHours: binding.restore_hours }
    : null;
  return {
    capture: capture
      ? {
          at: capture.observed_at.toISOString(),
          passed: capture.kind === "capture",
          maxAgeHours: binding.capture_hours,
        }
      : null,
    restore: verification ? { ...verification, passed: drill?.db_ok === true } : null,
    storage: verification ? { ...verification, passed: drill?.storage_ok === true } : null,
  };
}

export async function readRecovery(tx: TransactionSql, workspace: Workspace) {
  if (!workspace.recoveryConfigured) return null;
  const binding = await boundWorkspace(tx, workspace, false);
  return binding ? recoveryForBinding(tx, binding) : null;
}
