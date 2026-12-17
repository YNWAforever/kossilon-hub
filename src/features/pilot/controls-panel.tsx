import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { REHEARSAL_STAGES, type EmailDeliveryStage, type RehearsalStage } from "./email-activation";
import { changePilotControls, getPilotControls, type PilotCommand } from "./controls-server";
import type { EmergencyPauseId } from "@/features/runtime/operating-profile";
import { PilotReleaseStatusPanel } from "./release-status-panel";

const stages: Record<EmailDeliveryStage, string> = {
  disabled: "停用",
  simulated: "單筆模擬",
  isolated_provider: "模擬供應商",
  pilot_recipients: "模擬收件人名單",
};
const pauses: Record<EmergencyPauseId, string> = {
  client_links: "客戶回覆連結",
  client_messaging: "客戶訊息",
  automatic_reminders: "自動提醒",
  document_intake: "文件接收",
  document_scan_release: "掃描及釋放",
  staff_invitations: "職員邀請",
};
const states = { open: "待接受", revoked: "已撤銷", expired: "已過期", accepted: "已接受" };
function localTime(value: string) {
  return new Date(value).toLocaleString("zh-HK", {
    timeZone: "Asia/Hong_Kong",
    dateStyle: "short",
    timeStyle: "short",
  });
}

export function PilotControlsPanel() {
  const query = useQuery({
    queryKey: ["pilot", "controls"],
    queryFn: () => getPilotControls(),
    retry: false,
    refetchInterval: 30000,
  });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [token, setToken] = useState("");
  const [stage, setStage] = useState<RehearsalStage>("simulated");
  const state = query.data;
  if (!state || query.isError)
    return (
      <p role="status" className="rounded-lg border p-4 text-sm text-muted-foreground">
        {query.isPending
          ? "正在核實試行設定…"
          : "模擬控制未開放。請核對預覽環境、工作區及資料庫版本。"}
      </p>
    );
  const { activation, grant } = state;
  const stopped = (Object.keys(pauses) as EmergencyPauseId[])
    .filter((key) => state.pauses[key])
    .map((key) => pauses[key]);
  const canApprove =
    state.senderConfigured &&
    state.owners.length > 0 &&
    state.requestedStage !== "disabled" &&
    !state.pauses.client_messaging;
  const canRun =
    activation.stage !== "disabled" && !!activation.approvalId && !state.pauses.client_messaging;
  async function run(data: PilotCommand) {
    if (pending) return;
    setPending(true);
    setMessage("");
    setToken("");
    try {
      // Return the code to this mounted view only. Do not cache mutation responses.
      const result = await changePilotControls({ data });
      if (!result.ok) throw new Error();
      if (result.token) setToken(result.token);
      setMessage(
        result.simulated
          ? `已模擬 ${result.simulated} 封電郵，實際發送 0 封。`
          : "已更新試行紀錄。",
      );
    } catch {
      setMessage("未能完成。請核對輸入、權限、批准期限及模擬上限。");
    } finally {
      await query.refetch();
      setPending(false);
    }
  }
  return (
    <div className="space-y-4">
      {state.release ? <PilotReleaseStatusPanel state={state} /> : null}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">試行模擬</h2>
          <p className="text-muted-foreground">
            只用 .invalid 測試地址。實際發送及自動提醒已停用。
          </p>
        </div>
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void query.refetch()}>
          重新核實
        </Button>
      </header>
      {stopped.length > 0 ? (
        <p className="rounded-md bg-muted p-2" role="status">
          緊急暫停 · {stopped.join("、")}
        </p>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-3">
          <h3 className="font-semibold">電郵批准</h3>
          <p>
            環境上限 · {stages[state.requestedStage]} | 目前 · {stages[activation.stage]}
          </p>
          {grant ? (
            <div className="space-y-2 rounded-md border p-3">
              <p>
                {grant.approver} 批准 · {grant.owner} 負責
              </p>
              <p>
                {stages[grant.maxStage]} ·{" "}
                {grant.revokedAt
                  ? "已撤銷"
                  : !grant.eligible
                    ? "權限已變更"
                    : activation.reason === "limit-reached"
                      ? "已達模擬上限"
                      : activation.reason === "provider-mismatch"
                        ? "測試寄件人已變更"
                        : activation.reason === "approval-expired"
                          ? "已過期"
                          : `${localTime(grant.expiresAt)} 到期`}
              </p>
              <p>已模擬 {grant.used} / 10 封</p>
              <div className="flex flex-wrap gap-2">
                {canRun ? (
                  <Button
                    size="sm"
                    disabled={pending}
                    onClick={() => void run({ action: "simulate", id: grant.id })}
                  >
                    執行模擬
                  </Button>
                ) : null}
                {!grant.revokedAt ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={pending}
                    onClick={() => void run({ action: "revoke", id: grant.id })}
                  >
                    撤銷批准
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          {canApprove ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void run({
                  action: "approve",
                  approval: {
                    ownerUserId: String(form.get("owner")),
                    maxStage: stage,
                    expiresInHours: Number(form.get("hours")),
                    allowedRecipients:
                      stage === "simulated"
                        ? []
                        : String(form.get("targets"))
                            .split(",")
                            .map((x) => x.trim()),
                  },
                });
              }}
            >
              <label className="block">
                負責人
                <Select required name="owner" defaultValue="">
                  <option value="" disabled>
                    選擇另一名職員
                  </option>
                  {state.owners.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name}
                    </option>
                  ))}
                </Select>
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label>
                  模擬階段
                  <Select
                    value={stage}
                    onChange={(event) => setStage(event.target.value as RehearsalStage)}
                  >
                    {REHEARSAL_STAGES.map((key) => (
                      <option key={key} value={key}>
                        {stages[key]}
                      </option>
                    ))}
                  </Select>
                </label>
                <label>
                  有效時數
                  <Input name="hours" required type="number" min={1} max={24} defaultValue={1} />
                </label>
              </div>
              {stage !== "simulated" ? (
                <label className="block">
                  測試地址（逗號分隔，最多五個）
                  <Input name="targets" required placeholder="alpha@example.invalid" />
                </label>
              ) : null}
              <Button type="submit" disabled={pending} variant="outline" size="sm">
                {grant && !grant.revokedAt ? "撤銷舊批准並重新批准" : "批准模擬"}
              </Button>
            </form>
          ) : (
            <p className="text-muted-foreground">
              新增批准需要測試寄件人、模擬階段、另一名有效職員及未暫停的訊息設定。
            </p>
          )}
          {state.history.length ? (
            <details>
              <summary>模擬紀錄（香港時間）</summary>
              <ul>
                {state.history.map((item) => (
                  <li key={item.id}>
                    {localTime(item.at)} · {item.actor} · {stages[item.stage]} · {item.count} 封
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </div>
        <div className="space-y-3">
          <h3 className="font-semibold">職員邀請</h3>
          {!state.pauses.staff_invitations ? (
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                void run({
                  action: "invite",
                  displayName: String(form.get("displayName")),
                  email: String(form.get("email")),
                  role: String(form.get("role")) as "Staff" | "Manager" | "Admin",
                  teamId: String(form.get("team")) || null,
                });
              }}
            >
              <label className="block">
                職員姓名
                <Input name="displayName" maxLength={120} required />
              </label>
              <label className="block">
                職員測試電郵
                <Input name="email" type="email" placeholder="staff@example.invalid" required />
              </label>
              <div className="grid grid-cols-2 gap-3">
                <label>
                  職員角色
                  <Select name="role">
                    <option value="Staff">職員</option>
                    <option value="Manager">經理</option>
                    <option value="Admin">管理員</option>
                  </Select>
                </label>
                <label>
                  所屬團隊
                  <Select name="team" defaultValue="">
                    <option value="">無（只限管理員）</option>
                    {state.teams.map((team) => (
                      <option key={team.id} value={team.id}>
                        {team.name}
                      </option>
                    ))}
                  </Select>
                </label>
              </div>
              <Button type="submit" disabled={pending} size="sm" variant="outline">
                建立邀請碼
              </Button>
            </form>
          ) : null}
          {token ? (
            <div className="space-y-2 rounded-md border p-3">
              <p>只顯示一次，24 小時內以相符的已驗證帳戶登入並輸入。</p>
              <code className="block break-all">{token}</code>
              <Button size="sm" variant="outline" onClick={() => setToken("")}>
                隱藏邀請碼
              </Button>
            </div>
          ) : null}
          <ul className="divide-y">
            {state.invitations.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span>
                  {item.displayName} · {states[item.status]}
                  <small className="block text-muted-foreground">
                    {item.email} · {localTime(item.expiresAt)}
                  </small>
                </span>
                {item.status === "open" ? (
                  <Button
                    disabled={pending}
                    size="sm"
                    variant="outline"
                    onClick={() => void run({ action: "withdraw", id: item.id })}
                  >
                    撤銷邀請
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
