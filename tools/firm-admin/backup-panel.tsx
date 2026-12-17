import {
  ArchiveRestore,
  CheckCircle2,
  Clock3,
  DatabaseBackup,
  FileCheck2,
  HardDrive,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import type { Firm } from "./model";
import {
  backupHealth,
  backupIntervals,
  type BackupCommand,
  type BackupHealthState,
  type BackupSnapshot,
  type BackupState,
} from "./backups";

const statusLabels: Record<BackupHealthState, string> = {
  never: "尚未備份",
  backing_up: "備份中",
  verifying: "復原驗證中",
  unverified: "待驗證",
  failed: "需處理",
  current: "驗證最新",
  due: "需重新驗證",
  stale: "驗證已過期",
};
const messages: Record<BackupHealthState, string> = {
  never: "尚未建立可還原的備份。",
  backing_up: "正在擷取資料庫及私人文件目錄。",
  verifying: "正在獨立環境還原並核對資料。",
  unverified: "備份已建立，尚待獨立還原驗證。",
  failed: "最近一次備份或還原驗證未完成。",
  current: "最近一次獨立還原驗證成功。",
  due: "距離上次成功驗證已超過 24 小時。建議重新核實。",
  stale: "距離上次成功驗證已超過 48 小時。請立即重新核實。",
};
const stamp = new Intl.DateTimeFormat("zh-HK", {
  timeZone: "Asia/Hong_Kong",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
function snapshotLabel(item: BackupSnapshot) {
  if (item.job) return item.job.action === "backup" ? "正在備份" : "正在驗證";
  return { pending: "等候中", unverified: "待驗證", verified: "還原驗證通過", failed: "需處理" }[
    item.status
  ];
}
function bytes(size: number) {
  return size >= 1048576
    ? (size / 1048576).toFixed(1) + " MB"
    : size >= 1024
      ? (size / 1024).toFixed(1) + " KB"
      : size + " B";
}
export function BackupPanel({
  firm,
  state,
  now,
  busy,
  onChange,
}: {
  firm: Firm;
  state: BackupState;
  now: number;
  busy: boolean;
  onChange: (command: BackupCommand) => void;
}) {
  const health = backupHealth(state, new Date(now));
  const latest = state.snapshots.at(-1);
  const running = health.state === "backing_up" || health.state === "verifying";
  const canBackup = firm.status === "ready" && !!firm.receipt;
  return (
    <section aria-label="備份與復原監控" className="backup-panel">
      <div className="row">
        <h3>
          <DatabaseBackup />
          備份與復原監控
        </h3>
        <span className={"backup-state " + health.state}>{statusLabels[health.state]}</span>
      </div>
      <p className={"backup-message " + health.state}>
        <strong>
          <ShieldAlert size={16} />
          {messages[health.state]}
        </strong>
      </p>
      <div className="backup-stamp">
        <Clock3 />
        <span>
          {health.lastVerifiedAt
            ? `上次成功還原驗證：${stamp.format(new Date(health.lastVerifiedAt))}`
            : "尚未完成獨立的還原驗證"}
        </span>
      </div>
      <p className="backup-policy">
        監控政策：<strong>{backupIntervals.dueAfterHours} 小時</strong>後提示重新驗證，
        <strong>{backupIntervals.staleAfterHours} 小時</strong>後列為已過期。時間以成功還原為準。
      </p>
      {latest?.archive && latest.database && latest.storage && (
        <div className="backup-evidence">
          <div>
            <DatabaseBackup />
            <span>資料庫</span>
            <strong>{latest.database.tables} 張表</strong>
          </div>
          <div>
            <ArchiveRestore />
            <span>遷移紀錄</span>
            <strong>{latest.database.migrations} 項</strong>
          </div>
          <div>
            <HardDrive />
            <span>私人目錄</span>
            <strong>{latest.storage.objects} 個哨兵</strong>
          </div>
          <div>
            <FileCheck2 />
            <span>封存大小</span>
            <strong>{bytes(latest.archive.bytes)}</strong>
          </div>
          <p>
            <code title={latest.archive.sha256}>SHA-256 {latest.archive.sha256.slice(0, 16)}…</code>
            <span>
              公司 {latest.database.companies} · 周年申報 {latest.database.annualReturns}
            </span>
          </p>
        </div>
      )}
      {!running && (
        <div className="backup-actions">
          <button
            className="primary"
            disabled={busy || !canBackup}
            onClick={() =>
              onChange({ action: "backup", firmId: firm.id, revision: state.revision })
            }
          >
            <DatabaseBackup />
            建立備份
          </button>
          {latest?.archive && (
            <button
              disabled={busy}
              onClick={() =>
                onChange({
                  action: "verifyBackup",
                  firmId: firm.id,
                  revision: state.revision,
                  backupId: latest.id,
                })
              }
            >
              <RefreshCw />
              {latest.status === "unverified"
                ? "驗證復原"
                : latest.status === "failed"
                  ? "重試驗證"
                  : "重新驗證"}
            </button>
          )}
        </div>
      )}
      {running && (
        <p role="status" className="backup-busy">
          {latest?.job?.action === "verify" ? "正在新的隔離容器還原及核對…" : "正在建立可還原封存…"}
        </p>
      )}
      {latest?.status === "verified" && !running && (
        <p className="backup-success">
          <CheckCircle2 />
          獨立還原、校驗碼、遷移紀錄及文件清單相符。
        </p>
      )}
      {!canBackup && (
        <p className="backup-warning">
          工作空間目前未就緒，不能建立新備份；已封存副本仍可供復原驗證。
        </p>
      )}
      <details className="backup-history">
        <summary>備份紀錄 · {state.snapshots.length}</summary>
        {state.snapshots.length ? (
          <ul>
            {[...state.snapshots].reverse().map((item) => (
              <li key={item.id}>
                <time dateTime={item.createdAt}>{stamp.format(new Date(item.createdAt))}</time>
                <span className={"history-state " + (item.job ? "running" : item.status)}>
                  {snapshotLabel(item)}
                </span>
                {item.verifiedAt ? (
                  <small>成功於 {stamp.format(new Date(item.verifiedAt))}</small>
                ) : null}
              </li>
            ))}
          </ul>
        ) : (
          <p>尚未建立備份。</p>
        )}
      </details>
      <p className="fineprint">
        僅本機示例備份，不是異地或正式災難復原保證。封存不含任何供應商憑證。
      </p>
    </section>
  );
}
