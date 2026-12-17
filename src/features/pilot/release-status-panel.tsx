import type { EmergencyPauseId } from "@/features/runtime/operating-profile";
import type { EmailDeliveryStage } from "./email-activation";

const stageLabels: Record<EmailDeliveryStage, string> = {
  disabled: "停用",
  simulated: "單筆模擬",
  isolated_provider: "模擬供應商",
  pilot_recipients: "模擬收件人名單",
};
const environmentLabels: Record<string, string> = {
  preview: "預覽",
  production: "正式",
  development: "開發",
};
const trustedAttestations = new Set(["build-embedded", "vercel-git", "vercel-git-and-build"]);

type ReleaseStatusState = {
  activation: { stage: EmailDeliveryStage };
  pauses: Record<EmergencyPauseId, boolean>;
  release: {
    migration: { id: string; installed: boolean };
    deployment: {
      sha: string;
      environment: string;
      dataMode: string;
      host: string | null;
      attestation: string;
    };
    safety: { activeCompanyReminders: number; outboxRows: number };
  };
};

function deploymentLabel(deployment: ReleaseStatusState["release"]["deployment"]): string {
  if (!trustedAttestations.has(deployment.attestation) || !/^[a-f0-9]{40}$/i.test(deployment.sha))
    return "版本未核實";
  const environment = environmentLabels[deployment.environment] ?? deployment.environment;
  return `${environment}版本 ${deployment.sha.slice(0, 8)}`;
}

export function PilotReleaseStatusPanel({ state }: { state: ReleaseStatusState }) {
  const { activation, pauses, release } = state;
  const pauseCount = (Object.keys(pauses) as EmergencyPauseId[]).filter(
    (key) => pauses[key],
  ).length;
  const reminderSafe =
    release.safety.activeCompanyReminders === 0 && release.safety.outboxRows === 0;
  const items = [
    { label: "部署版本", value: deploymentLabel(release.deployment) },
    {
      label: "F4B 資料庫",
      value: release.migration.installed ? "遷移 0093 已部署" : "遷移 0093 未部署",
    },
    {
      label: "電郵控制",
      value: `${stageLabels[activation.stage]}（只限模擬）`,
    },
    {
      label: "職員邀請",
      value: pauses.staff_invitations ? "緊急暫停中" : "隔離測試可用",
    },
    {
      label: "提醒及外寄",
      value: `${reminderSafe ? "已暫停" : "需要檢查"} · 公司提醒 ${release.safety.activeCompanyReminders} · 外寄佇列 ${release.safety.outboxRows}`,
      attention: !reminderSafe,
    },
    {
      label: "獨立緊急控制",
      value: `6 項控制已部署 · ${pauseCount === 0 ? "全部待命" : `暫停 ${pauseCount} 項`}`,
    },
  ];
  return (
    <section role="region" aria-label="發布狀態" className="rounded-lg border bg-card p-4 text-sm">
      <header>
        <h2 className="font-display text-base font-semibold">發布狀態</h2>
        <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
          顯示目前已部署的控制及營運閘門。受保護預覽的結果不能取代正式環境的獨立批准。
        </p>
      </header>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => (
          <div key={item.label} className="rounded-md border p-3">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd
              className={
                item.attention ? "mt-1 font-medium text-status-red-text" : "mt-1 font-medium"
              }
            >
              {item.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="mt-4 border-t pt-3">
        <h3 className="font-semibold">待營運批准</h3>
        <ul className="mt-2 grid gap-2 sm:grid-cols-3">
          <li className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-3 py-2">
            <span>真實電郵發送</span>
            <strong className="text-status-yellow-text">待營運批准</strong>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-3 py-2">
            <span>正式環境部署</span>
            <strong className="text-status-yellow-text">待另行批准</strong>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/30 px-3 py-2">
            <span>文件掃描釋放</span>
            <strong className="text-status-yellow-text">待另行批准</strong>
          </li>
        </ul>
      </div>
    </section>
  );
}
