import { AlertCircle, CheckCircle2, RotateCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  useRuntimeCapabilities,
  type RuntimeOperatingProfile,
} from "@/features/operations/use-runtime-capabilities";
import { setupRows } from "@/features/operations/integration-setup";

/**
 * Admin integration setup checklist.
 *
 * Values are read from Vercel environment variables; this panel never accepts or
 * stores provider secrets. It exists so an administrator can see, in one place,
 * which bindings are missing and what approval/action each one needs.
 */
function signInMethodLabels(
  methods: {
    password: boolean;
    magicLink: boolean;
    google: boolean;
  } | null,
): string {
  if (!methods) return "未能讀取";
  const labels: string[] = [];
  if (methods.password) labels.push("密碼");
  if (methods.magicLink) labels.push("登入連結");
  if (methods.google) labels.push("Google");
  return labels.length > 0 ? labels.join(" · ") : "無";
}

const PROFILE_LABELS: Record<RuntimeOperatingProfile["id"], string> = {
  standard: "標準運作",
  "email-first-pilot": "電郵優先試行",
  locked: "設定無效（已鎖定）",
};
const CHANNEL_LABELS: Record<
  RuntimeOperatingProfile["allows"]["outboundClientChannels"][number],
  string
> = {
  email: "電郵",
  whatsapp: "WhatsApp",
  in_app: "站內",
};
const INTAKE_LABELS: Record<RuntimeOperatingProfile["allows"]["documentUploadIntake"], string> = {
  allowed: "允許",
  "quarantine-only": "只進入隔離區",
  disabled: "停用",
};

function operatingProfileDetail(profile: RuntimeOperatingProfile): string {
  if (!profile.valid) return "設定值無法識別；敏感功能已鎖定。";
  const channels =
    profile.allows.outboundClientChannels.map((channel) => CHANNEL_LABELS[channel]).join("、") ||
    "無";
  return [
    `外送渠道：${channels}${profile.id === "email-first-pilot" && profile.allows.outboundClientChannels.includes("email") ? "（只限模擬）" : ""}`,
    `自動提醒掃描：${profile.allows.automaticReminderSweeps ? "啟用" : "暫停"}`,
    `文件接收：${INTAKE_LABELS[profile.allows.documentUploadIntake]}`,
    `文件掃描及釋放：${profile.allows.documentScanRelease ? "啟用" : "停用"}`,
  ].join(" · ");
}

export function IntegrationSetupPanel() {
  const { loaded, rows, security, operatingProfile, refresh } = useRuntimeCapabilities();
  const setup = setupRows(rows);

  return (
    <section aria-labelledby="integration-setup-heading" className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3">
        <div>
          <h2 id="integration-setup-heading" className="font-display text-base font-semibold">
            整合設定
          </h2>
          <p className="mt-0.5 max-w-2xl text-xs leading-5 text-muted-foreground">
            狀態來自 <code>/api/capabilities</code>；只顯示綁定名稱，不會顯示或儲存任何 secret。
            實際值由負責人設定於 Vercel Environment Variables，再重新部署。
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={refresh} disabled={!loaded}>
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
          重新整理
        </Button>
      </div>

      <div className="p-4">
        {!loaded ? (
          <p className="text-sm text-muted-foreground">正在讀取整合狀態…</p>
        ) : (
          <>
            {operatingProfile ? (
              <div
                role="status"
                aria-label="運作設定"
                className="mb-3 rounded-md border bg-muted/30 p-3 text-xs leading-5"
              >
                <p>
                  運作設定：<strong>{PROFILE_LABELS[operatingProfile.id]}</strong>
                </p>
                <p className="text-muted-foreground">{operatingProfileDetail(operatingProfile)}</p>
              </div>
            ) : null}
            <ul className="space-y-2">
              {setup.map((item) => (
                <li key={item.id} className="rounded-md border p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">{item.label}</span>
                    <span
                      className={
                        item.configured
                          ? "inline-flex items-center gap-1 rounded-full bg-status-green-soft px-2 py-0.5 text-xs text-status-green-text"
                          : "inline-flex items-center gap-1 rounded-full bg-status-yellow-soft px-2 py-0.5 text-xs text-status-yellow-text"
                      }
                    >
                      {item.configured ? (
                        <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      {item.configured ? "已配置" : "未配置"}
                    </span>
                  </div>
                  {!item.configured ? (
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">
                      缺少：<code className="break-all">{item.missing.join(", ")}</code>
                    </p>
                  ) : null}
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">{item.action}</p>
                  {item.secrets.length > 0 ? (
                    <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
                      以下名稱屬敏感值，只可設定在 Vercel（不經此介面）：{item.secrets.join(", ")}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
            {security ? (
              <div className="mt-3 space-y-1 text-xs leading-5 text-muted-foreground">
                <p>
                  CSP: <strong>{security.cspMode}</strong> (SECURITY_HEADERS)
                </p>
                <p>
                  登入方式: <strong>{signInMethodLabels(security.authMethods)}</strong>{" "}
                  (VITE_AUTH_METHODS)
                </p>
              </div>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
