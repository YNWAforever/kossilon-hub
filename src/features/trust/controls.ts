import {
  scheduledMaintenanceIntervalSeconds,
  type MaintenanceHealth,
  type MaintenanceHealthState,
} from "@/features/operations/health";
import type { JobQueueDepth, QueueDepths } from "@/features/operations/repository";
import type { SchemaHealth } from "@/features/operations/schema-health";

/**
 * Operational trust is a reading of real application evidence, not a badge.
 * A missing read stays unknown. An alert always names the responsible role and
 * the next action so an operator can act without interpreting several panels.
 */

/**
 * How long due work may wait before it is an alert: one declared maintenance
 * interval (the most a healthy queue waits for the next tick) plus a margin.
 * Derived from the schedule, so changing the cron cannot turn this into an
 * alert that fires on every healthy tick.
 */
export const TRUST_DUE_AGE_MARGIN_SECONDS = 15 * 60;

export function trustDueAgeWarningSeconds(intervalSeconds: number): number {
  return intervalSeconds + TRUST_DUE_AGE_MARGIN_SECONDS;
}

export const TRUST_DUE_AGE_WARNING_SECONDS = trustDueAgeWarningSeconds(
  scheduledMaintenanceIntervalSeconds(),
);
export const TRUST_BACKLOG_AGE_WARNING_SECONDS = 2 * 60 * 60;

export type TrustLevel = "healthy" | "warning" | "critical" | "unknown";
export type TrustAlertSeverity = "warning" | "critical";
export type TrustControlId =
  | "schema"
  | "scheduler"
  | "maintenance-leases"
  | "backup"
  | "restore"
  | "storage"
  | "document-scans"
  | "document-analysis"
  | "notifications";

type RecoveryCheck = { at: string; passed: boolean; maxAgeHours: number };
export type RecoveryEvidence = Record<"capture" | "restore" | "storage", RecoveryCheck | null>;

export type TrustInput = {
  now: string;
  recovery?: RecoveryEvidence | null;
  schema: SchemaHealth | null;
  maintenance: MaintenanceHealth | null;
  queues: QueueDepths | null;
  schedulerLeases: {
    startedUnknown: number;
    claimedExpired: number;
    lastStartedAt: string | null;
  } | null;
  thresholds?: {
    dueAgeWarningSeconds?: number;
    backlogAgeWarningSeconds?: number;
  };
};

export type TrustControl = {
  id: TrustControlId;
  label: string;
  level: TrustLevel;
  summary: string;
  checkedAt: string;
  observedAt: string | null;
  owner: string;
  nextAction: string | null;
};

export type TrustAlert = {
  id: string;
  control: TrustControlId;
  severity: TrustAlertSeverity;
  title: string;
  summary: string;
  owner: string;
  nextAction: string;
};

export type TrustAssessment = {
  level: "healthy" | "warning" | "critical";
  summary: string;
  controls: TrustControl[];
  alerts: TrustAlert[];
  thresholds: {
    dueAgeWarningSeconds: number;
    backlogAgeWarningSeconds: number;
  };
};

type ControlOutcome = {
  control: TrustControl;
  alert?: TrustAlert;
};

function checkedSeconds(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0)
    throw new Error(`Trust threshold ${name} must be a non-negative finite number.`);
  return Math.floor(value);
}

function control(
  id: TrustControlId,
  label: string,
  owner: string,
  now: string,
  level: TrustLevel,
  summary: string,
  nextAction: string | null,
  observedAt: string | null,
): TrustControl {
  return { id, label, owner, checkedAt: now, level, summary, nextAction, observedAt };
}

function alert(
  controlId: TrustControlId,
  severity: TrustAlertSeverity,
  title: string,
  summary: string,
  owner: string,
  nextAction: string,
): TrustAlert {
  return {
    id: `${controlId}:${severity}:${title}`,
    control: controlId,
    severity,
    title,
    summary,
    owner,
    nextAction,
  };
}

function schemaOutcome(input: TrustInput): ControlOutcome {
  const owner = "資料庫／發佈負責人";
  const schema = input.schema;
  if (!schema || schema.state === "unavailable" || schema.state === "no-ledger") {
    return {
      control: control(
        "schema",
        "資料庫結構",
        owner,
        input.now,
        "unknown",
        schema?.summary ?? "尚未讀取資料庫結構證據。",
        "恢復結構讀取並核對遷移記錄；未知不代表結構正常。",
        null,
      ),
    };
  }
  if (schema.state === "current") {
    return {
      control: control(
        "schema",
        "資料庫結構",
        owner,
        input.now,
        "healthy",
        "已套用的遷移與本版本一致。",
        null,
        input.now,
      ),
    };
  }
  const summary = `資料庫結構狀態為「${schema.state}」，不能把可讀取當成可安全寫入。`;
  const nextAction =
    schema.state === "ahead"
      ? "停止提升舊版本寫入，核對實際部署版本及已批准的回退方案。"
      : "停止正式寫入及一般遷移，按已批准的資料庫發布程序核對差異。";
  return {
    control: control(
      "schema",
      "資料庫結構",
      owner,
      input.now,
      "critical",
      schema.summary,
      nextAction,
      null,
    ),
    alert: alert("schema", "critical", "資料庫結構與本版本不一致", summary, owner, nextAction),
  };
}

function schedulerOutcome(input: TrustInput): ControlOutcome {
  const owner = "系統運作／發佈負責人";
  const maintenance = input.maintenance;
  if (!maintenance) {
    return {
      control: control(
        "scheduler",
        "維護排程",
        owner,
        input.now,
        "unknown",
        "未能讀取已記錄的維護排程狀態。",
        "恢復讀取並核對實際排程心跳；未知不代表排程在運行。",
        null,
      ),
    };
  }
  const level: Record<MaintenanceHealthState, TrustLevel> = {
    healthy: "healthy",
    degraded: "warning",
    failing: "critical",
    stale: "critical",
    "never-observed": "unknown",
  };
  const nextAction: Record<MaintenanceHealthState, string> = {
    healthy: "保持監察；手動執行不會代替真正排程證據。",
    degraded: "查看最近執行中失敗的環節及關聯編號，修正後確認下一次排程成功。",
    failing: "立即核對最近排程的失敗環節；在原因未明前把依賴自動化的工作當作未執行。",
    stale: "核對 Cron 設定、平台日誌及認證；真正排程停止時不要盲目重跑未知工作。",
    "never-observed": "確認單一排程負責人、平台觸發證據及第一次真正排程紀錄。",
  };
  const resultLevel = level[maintenance.state];
  const action = nextAction[maintenance.state];
  const base = control(
    "scheduler",
    "維護排程",
    owner,
    input.now,
    resultLevel,
    maintenance.summary,
    action,
    maintenance.lastRunAt,
  );
  if (resultLevel !== "warning" && resultLevel !== "critical") return { control: base };
  const titles: Record<"warning" | "critical", string> = {
    warning: "維護排程有部分失敗",
    critical: maintenance.state === "stale" ? "平台核實的維護排程已過期" : "最近一次維護排程失敗",
  };
  return {
    control: base,
    alert: alert("scheduler", resultLevel, titles[resultLevel], maintenance.summary, owner, action),
  };
}

function leaseOutcome(input: TrustInput): ControlOutcome {
  const owner = "系統運作負責人";
  const leases = input.schedulerLeases;
  if (!leases) {
    return {
      control: control(
        "maintenance-leases",
        "維護工作完整性",
        owner,
        input.now,
        "unknown",
        "未能讀取維護工作的租約及結果狀態。",
        "核對 maintenance_job_runs；未知結果不可自動重跑。",
        null,
      ),
    };
  }
  if (leases.startedUnknown > 0) {
    const action = "逐項核對原執行紀錄；未知結果不可自動重跑。";
    const summary = `有 ${leases.startedUnknown} 項已開始但結果未知的維護工作；可能已完成部分或全部步驟。`;
    return {
      control: control(
        "maintenance-leases",
        "維護工作完整性",
        owner,
        input.now,
        "critical",
        summary,
        action,
        leases.lastStartedAt,
      ),
      alert: alert("maintenance-leases", "critical", "維護工作結果未知", summary, owner, action),
    };
  }
  if (leases.claimedExpired > 0) {
    const action = "核對已過期的排程鎖及原工作紀錄，不要假定工作已開始或已成功。";
    const summary = `有 ${leases.claimedExpired} 項已領取但過期的維護工作鎖。`;
    return {
      control: control(
        "maintenance-leases",
        "維護工作完整性",
        owner,
        input.now,
        "warning",
        summary,
        action,
        leases.lastStartedAt,
      ),
      alert: alert("maintenance-leases", "warning", "維護工作鎖已過期", summary, owner, action),
    };
  }
  return {
    control: control(
      "maintenance-leases",
      "維護工作完整性",
      owner,
      input.now,
      "healthy",
      "沒有結果未知或已過期的維護工作鎖。",
      null,
      leases.lastStartedAt,
    ),
  };
}

function queueAgeSeconds(depth: JobQueueDepth, now: string): number | null {
  if (!depth.oldestPendingAt) return null;
  const oldest = Date.parse(depth.oldestPendingAt);
  const current = Date.parse(now);
  if (!Number.isFinite(oldest) || !Number.isFinite(current)) return null;
  return Math.max(0, Math.round((current - oldest) / 1000));
}

function queueOutcome(input: {
  controlId: "document-scans" | "document-analysis" | "notifications";
  label: string;
  owner: string;
  depth: JobQueueDepth | null;
  now: string;
  dueAgeWarningSeconds: number;
  backlogAgeWarningSeconds: number;
}): ControlOutcome {
  const { controlId, label, owner, depth, now, dueAgeWarningSeconds, backlogAgeWarningSeconds } =
    input;
  if (!depth) {
    return {
      control: control(
        controlId,
        label,
        owner,
        now,
        "unknown",
        `${label}的隊列狀態未能讀取。`,
        "恢復讀取後重新檢查；未知不是零，也不能當作隊列已清空。",
        null,
      ),
    };
  }
  const observedAt = depth.oldestPendingAt;
  const counts = `待處理 ${depth.pending}、到期 ${depth.dueNow}、處理中 ${depth.processing}、重試 ${depth.retrying}、已放棄 ${depth.failed}。`;
  if (depth.failed > 0) {
    const title = `${label}有 ${depth.failed} 項已放棄工作`;
    const action = "查明終止失敗的原因並修正，再按工作需要重試；保留原失敗紀錄。";
    return {
      control: control(controlId, label, owner, now, "critical", counts, action, observedAt),
      alert: alert(controlId, "critical", title, counts, owner, action),
    };
  }
  const age = queueAgeSeconds(depth, now);
  if (depth.dueNow > 0) {
    if (age === null) {
      const summary = `${label}有 ${depth.dueNow} 項到期工作，但無法判斷最舊工作的等待時間；${counts}`;
      const action = "核對工作建立時間及隊列時鐘，不要把未知等待時間當作剛到期。";
      return {
        control: control(controlId, label, owner, now, "warning", summary, action, observedAt),
        alert: alert(
          controlId,
          "warning",
          `${label}有到期工作但等待時間未知`,
          summary,
          owner,
          action,
        ),
      };
    }
    if (age > dueAgeWarningSeconds) {
      const minutes = Math.round(age / 60);
      const summary = `${label}有 ${depth.dueNow} 項到期工作，最舊已等待約 ${minutes} 分鐘，超過 ${Math.round(dueAgeWarningSeconds / 60)} 分鐘容許時間。${counts}`;
      const action = "先核對排程是否運行及該隊列是否有阻塞；不要在不清楚失敗原因時盲目重試。";
      return {
        control: control(controlId, label, owner, now, "warning", summary, action, observedAt),
        alert: alert(controlId, "warning", `${label}有逾期未處理工作`, summary, owner, action),
      };
    }
  }
  if (depth.pending + depth.processing > 0 && age !== null && age > backlogAgeWarningSeconds) {
    const hours = Math.round(age / 360) / 10;
    const summary = `${label}的最舊未完成工作已等待約 ${hours} 小時，超過 ${Math.round(backlogAgeWarningSeconds / 3600)} 小時積壓警戒。${counts}`;
    const action = "檢查處理速度、批次上限及阻塞原因，確認積壓不是卡住的工作。";
    return {
      control: control(controlId, label, owner, now, "warning", summary, action, observedAt),
      alert: alert(controlId, "warning", `${label}積壓時間過長`, summary, owner, action),
    };
  }
  if (depth.retrying > 0) {
    const summary = `${label}有 ${depth.retrying} 項工作正在重試；仍未放棄，但需要查明重複失敗原因。${counts}`;
    const action = "查看最近錯誤代碼及重試時間，區分短暫故障與持續失敗。";
    return {
      control: control(controlId, label, owner, now, "warning", summary, action, observedAt),
      alert: alert(controlId, "warning", `${label}有工作正在重試`, summary, owner, action),
    };
  }
  return {
    control: control(
      controlId,
      label,
      owner,
      now,
      "healthy",
      depth.pending + depth.processing + depth.dueNow === 0
        ? `${label}沒有待處理、處理中或已放棄工作。`
        : `${label}的現有工作仍在觀察時限內，沒有已放棄或逾時項目。${counts}`,
      null,
      observedAt,
    ),
  };
}

export function recoveryStatus(now: number, reading?: RecoveryCheck | null) {
  const age = now - Date.parse(reading?.at ?? "");
  if (
    !reading ||
    !Number.isFinite(age) ||
    age < 0 ||
    !Number.isSafeInteger(reading.maxAgeHours) ||
    reading.maxAgeHours < 1 ||
    typeof reading.passed !== "boolean"
  )
    return "unknown";
  if (!reading.passed) return "failed";
  return age >= reading.maxAgeHours * 3600000 ? "expired" : "verified";
}

function recoveryOutcome(
  now: string,
  id: "backup" | "restore" | "storage",
  label: string,
  action: string,
  reading?: RecoveryCheck | null,
): ControlOutcome {
  const owner = "備份及復原負責人";
  const status = recoveryStatus(Date.parse(now), reading);
  if (!reading || status === "unknown") {
    return {
      control: control(
        id,
        label,
        owner,
        now,
        "unknown",
        "未能核實此事務所的復原證據。",
        action,
        null,
      ),
    };
  }
  const issue = status === "failed" ? "失敗" : status === "expired" ? "證據已過期" : null;
  const summary = `${label}${issue ?? "通過"}。核對時限為 ${reading.maxAgeHours} 小時。`;
  return {
    control: control(
      id,
      label,
      owner,
      now,
      issue ? "critical" : "healthy",
      summary,
      issue ? action : null,
      reading.at,
    ),
    alert: issue ? alert(id, "critical", `${label}${issue}`, summary, owner, action) : undefined,
  };
}

export function assessTrustOperations(input: TrustInput): TrustAssessment {
  const thresholds = {
    dueAgeWarningSeconds: checkedSeconds(
      input.thresholds?.dueAgeWarningSeconds ?? TRUST_DUE_AGE_WARNING_SECONDS,
      "dueAgeWarningSeconds",
    ),
    backlogAgeWarningSeconds: checkedSeconds(
      input.thresholds?.backlogAgeWarningSeconds ?? TRUST_BACKLOG_AGE_WARNING_SECONDS,
      "backlogAgeWarningSeconds",
    ),
  };
  const queues = input.queues;
  const outcomes: ControlOutcome[] = [
    schemaOutcome(input),
    schedulerOutcome(input),
    leaseOutcome(input),
    recoveryOutcome(
      input.now,
      "backup",
      "備份建立",
      "核對資料庫備份、檔案清單及簽署記錄。",
      input.recovery?.capture,
    ),
    recoveryOutcome(
      input.now,
      "restore",
      "資料庫還原",
      "在已批准的隔離環境核對還原資料及遷移記錄。",
      input.recovery?.restore,
    ),
    recoveryOutcome(
      input.now,
      "storage",
      "私密檔案還原核對",
      "核對同一復原點所有檔案的數量、大小及校驗碼。",
      input.recovery?.storage,
    ),
    queueOutcome({
      controlId: "document-scans",
      label: "文件掃描",
      owner: "文件掃描負責人",
      depth: queues?.documentScans ?? null,
      now: input.now,
      ...thresholds,
    }),
    queueOutcome({
      controlId: "document-analysis",
      label: "文件分析",
      owner: "文件分析負責人",
      depth: queues?.documentAnalysis ?? null,
      now: input.now,
      ...thresholds,
    }),
    queueOutcome({
      controlId: "notifications",
      label: "訊息派送",
      owner: "訊息派送負責人",
      depth: queues?.notifications ?? null,
      now: input.now,
      ...thresholds,
    }),
  ];
  const controls = outcomes.map((entry) => entry.control);
  const alerts = [
    ...outcomes.flatMap((entry) => (entry.alert?.severity === "critical" ? [entry.alert] : [])),
    ...outcomes.flatMap((entry) => (entry.alert?.severity === "warning" ? [entry.alert] : [])),
  ];
  const critical = alerts.filter((entry) => entry.severity === "critical").length;
  const warnings = alerts.filter((entry) => entry.severity === "warning").length;
  const unknown = controls.filter((entry) => entry.level === "unknown").length;
  const level: TrustAssessment["level"] =
    critical > 0 ? "critical" : warnings > 0 || unknown > 0 ? "warning" : "healthy";
  const summary =
    critical > 0
      ? `${critical} 項控制需要即時處理${warnings > 0 ? `，另有 ${warnings} 項警告` : ""}。`
      : warnings > 0
        ? `${warnings} 項營運警告需要跟進${unknown > 0 ? `，另有 ${unknown} 項控制缺少證據` : ""}。`
        : unknown > 0
          ? `${unknown} 項控制缺少證據；未知不等於正常。`
          : "所有已接駁的營運控制均在觀察範圍內正常。";
  return { level, summary, controls, alerts, thresholds };
}
