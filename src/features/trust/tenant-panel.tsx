import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { formatHongKongTimestamp } from "@/features/whatsapp/conversations";
import { applyTenantCommand, reviewTenant } from "./tenant-server";
import { sha256 } from "./digest";
import {
  tenantActions,
  permittedAction,
  type TenantAction,
  type TenantBlocker,
  type TenantPreview,
} from "./tenant";

const labels: Record<TenantAction, string> = {
  export: "匯出事務所資料",
  "retention-review": "申請保留期審核",
  hold: "設定保留令",
  offboard: "申請終止服務審核",
};
const explanations: Record<TenantAction, string> = {
  export:
    "JSON 包含公司、聯絡人、申報、服務、款項及文件記錄。不含檔案內容、登入資料、備份或訊息。請將下載檔案存放在受保護的位置。",
  "retention-review": "登記保留期審核。審核期間暫停終止服務申請，現有資料保留期限不變。",
  hold: "立即暫停此事務所的到期訊息遮蔽及終止服務申請。只有獲授權的資料負責人可另行解除。外部儲存、備份及帳戶須另行保全。",
  offboard:
    "只登記審核申請，不會刪除資料、停用帳戶或通知客戶。資料負責人須另行核實交收、外部檔案、帳戶、備份及保留責任。",
};
const reasons: Record<TenantBlocker, string> = {
  hold: "保留令生效中",
  retention: "保留期未屆滿或有待審核",
  inventory: "文件清單未核實或超出匯出上限",
  recovery: "缺少有效的備份及復原證據",
  delivery: "仍有啟用的提醒或待處理訊息",
  export: "尚未匯出目前版本",
  requested: "已提交審核申請",
};

function download(content: string) {
  const href = URL.createObjectURL(new Blob([content], { type: "application/json" }));
  const link = document.createElement("a");
  try {
    link.href = href;
    link.download = "firm-portfolio.json";
    link.click();
  } finally {
    const revoke = URL.revokeObjectURL.bind(URL);
    setTimeout(() => revoke(href), 1000);
  }
}

export function TenantPanel() {
  const [view, setView] = useState<TenantPreview | null>(null);
  const [choice, setChoice] = useState<TenantAction | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [notice, setNotice] = useState("");
  const busy = useRef(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function run(action?: TenantAction) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(false);
    setNotice("");
    setChoice(null);
    try {
      if (action && view) {
        const result = await applyTenantCommand({
          data: { action, confirm: action, revision: view.revision },
        });
        if (!result || result.action !== action) throw Error();
        if (result.action === "export") {
          if ((await sha256(result.content)) !== result.sha256) throw Error();
          if (!mounted.current) return;
          download(result.content);
          setNotice(`已核對下載檔案。SHA-256 ${result.sha256}`);
        } else setNotice(action === "hold" ? "保留令已生效。" : "已登記審核申請。");
      }
      const next = await reviewTenant();
      if (!next) throw Error();
      setView(next);
    } catch {
      setView(null);
      setError(true);
    } finally {
      busy.current = false;
      setPending(false);
    }
  }
  return (
    <section className="rounded-lg border bg-card p-4 text-sm" aria-labelledby="tenant-heading">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="tenant-heading" className="text-base font-semibold">
          事務所資料與保留管理
        </h2>
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void run()}>
          {pending ? "核對中…" : "核對事務所資料"}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-status-red-text">
          未能確認結果。請重新核對事務所設定、權限及最新記錄。
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="mt-2 break-all">
          {notice}
        </p>
      ) : null}
      {view ? (
        <div className="mt-3 space-y-3">
          <div className="flex flex-wrap gap-3">
            <strong>{view.firm}</strong>
            <span>{view.held ? "已設定保留令" : "未設定保留令"}</span>
            <span>
              保留至 {view.retainUntil ? formatHongKongTimestamp(view.retainUntil) : "未指定"}
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-3 rounded-md border p-3 tabular-nums md:grid-cols-4">
            {(
              [
                ["公司", view.companies],
                ["申報", view.filings],
                ["文件", view.documents],
                ["檔案版本", view.versions],
                ["待核對項目", view.unverified],
                ["員工帳戶", view.staff],
                ["客戶成員資格", view.memberships],
                ["已屆期訊息", view.expiringMessages],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          {view.lastEvent ? (
            <p>
              最近操作 · {labels[view.lastEvent.action]} ·{" "}
              {formatHongKongTimestamp(view.lastEvent.at)}
            </p>
          ) : null}
          {view.blockers.length ? (
            <p className="rounded-md bg-status-yellow-soft p-2 text-status-yellow-text">
              暫停終止服務申請 · {view.blockers.map((id) => reasons[id]).join("、")}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {tenantActions.map((action) => (
              <Button
                key={action}
                size="sm"
                variant="outline"
                disabled={pending || !permittedAction(view, action)}
                onClick={() => setChoice(action)}
              >
                {labels[action]}
              </Button>
            ))}
          </div>
          {choice ? (
            <div className="space-y-3 rounded-md border p-3">
              <p>{explanations[choice]}</p>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" disabled={pending} onClick={() => void run(choice)}>
                  確認{labels[choice]}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={pending}
                  onClick={() => setChoice(null)}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
