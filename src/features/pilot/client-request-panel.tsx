import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmAction } from "@/components/confirm-action";
import { formatDateTime } from "@/lib/format-date";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  clientResponseChoiceLabels,
  clientResponseKindLabels,
  requestStatusForStaff,
  type ClientRequestDisplayStatus,
  type ClientResponseKind,
} from "./client-requests";
import type { CreatedClientResponse } from "./client-request-repository";
import {
  createClientRequestLink,
  listClientRequestLinks,
  revokeClientRequestLink,
} from "./client-request-server";

const statusLabels: Record<ClientRequestDisplayStatus, string> = {
  open: "等待回覆",
  submitted: "已回覆",
  revoked: "已撤銷",
  expired: "已過期",
};
const statusTones: Record<ClientRequestDisplayStatus, string> = {
  open: "text-status-green-text",
  submitted: "text-primary",
  revoked: "text-muted-foreground",
  expired: "text-status-yellow-text",
};

export function ClientRequestPanel() {
  const client = useQueryClient();
  const [companyCr, setCompanyCr] = useState("");
  const [kind, setKind] = useState<ClientResponseKind>("details_confirmation");
  const [expiresInHours, setExpiresInHours] = useState(168);
  const [created, setCreated] = useState<CreatedClientResponse>();
  const [error, setError] = useState("");
  const [copyStatus, setCopyStatus] = useState("");
  const [pending, setPending] = useState(false);
  const requests = useQuery({
    queryKey: ["pilot", "client-requests"],
    queryFn: () => listClientRequestLinks(),
    retry: false,
  });
  const create = useMutation({
    mutationFn: (input: { companyCr: string; kind: ClientResponseKind; expiresInHours: number }) =>
      createClientRequestLink({ data: input }),
  });
  const revoke = useMutation({
    mutationFn: (id: string) => revokeClientRequestLink({ data: { id } }),
  });

  async function submitCreate() {
    if (pending || !companyCr.trim()) return;
    setPending(true);
    setError("");
    setCopyStatus("");
    try {
      const result = await create.mutateAsync({ companyCr, kind, expiresInHours });
      if (!result) throw new Error("Unavailable");
      setCreated(result);
      setCompanyCr("");
      await client.invalidateQueries({ queryKey: ["pilot", "client-requests"] });
    } catch {
      setError("未能建立連結。請核對公司 CR、在職管理員權限及現有申報。");
    } finally {
      setPending(false);
    }
  }

  async function copyLink(value: string) {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(value);
      setCopyStatus("已複製。請自行透過已批准渠道交給客戶；系統不會自動發送。");
    } catch {
      setCopyStatus("未能自動複製。請選取上方連結並手動複製。");
    }
  }

  async function revokeItem(id: string, companyName: string) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const ok = await revoke.mutateAsync(id);
      if (!ok) throw new Error("Unavailable");
      toast.success(`已撤銷 ${companyName} 的連結。`);
      await client.invalidateQueries({ queryKey: ["pilot", "client-requests"] });
    } catch {
      setError("未能撤銷連結。請重新載入並核對最新狀態。");
    } finally {
      setPending(false);
    }
  }
  const now = new Date().toISOString();
  const link =
    created && typeof window !== "undefined"
      ? `${window.location.origin}/respond#${created.token}`
      : "";
  return (
    <section
      className="rounded-lg border bg-card p-4 text-sm"
      aria-labelledby="client-request-heading"
    >
      <h2 id="client-request-heading" className="text-base font-semibold">
        客戶回覆連結
      </h2>
      <p className="mt-1 text-muted-foreground">
        建立限時、只讀取指定公司快照的安全連結。系統不寄出電郵、不改動聯絡人，也不啟用任何提醒。
      </p>
      <div className="mt-3 grid gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_180px_auto] md:items-end">
        <label className="grid gap-1">
          公司 CR 號碼
          <Input
            value={companyCr}
            maxLength={24}
            onChange={(event) => setCompanyCr(event.target.value)}
            placeholder="例如 1234567"
          />
        </label>
        <label className="grid gap-1">
          請求類型
          <Select
            value={kind}
            onChange={(event) => setKind(event.target.value as ClientResponseKind)}
          >
            <option value="details_confirmation">確認公司登記資料</option>
            <option value="deadline_acknowledgement">確認周年申報期限</option>
          </Select>
        </label>
        <label className="grid gap-1">
          連結有效期
          <Select
            value={expiresInHours}
            onChange={(event) => setExpiresInHours(Number(event.target.value))}
          >
            <option value={24}>24 小時</option>
            <option value={72}>3 日</option>
            <option value={168}>7 日</option>
            <option value={720}>30 日</option>
          </Select>
        </label>
        <Button disabled={pending || !companyCr.trim()} onClick={() => void submitCreate()}>
          建立客戶回覆連結
        </Button>
      </div>
      {created ? (
        <div className="mt-3 space-y-2 rounded-md border p-3" aria-label="新客戶回覆連結">
          <p>連結只會顯示一次。請立即交給你授權的客戶聯絡人；重新載入後不會再次顯示。</p>
          <Input
            readOnly
            aria-label="一次性客戶回覆連結"
            value={link}
            onFocus={(event) => event.currentTarget.select()}
          />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => void copyLink(link)}>
              複製連結
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setCreated(undefined);
                create.reset();
                setCopyStatus("");
              }}
            >
              關閉連結視窗
            </Button>
          </div>
          {copyStatus ? <p role="status">{copyStatus}</p> : null}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-status-red-text">
          {error}
        </p>
      ) : null}
      <div className="mt-4 overflow-x-auto rounded-md border">
        {requests.isPending ? (
          <p className="p-3 text-muted-foreground">正在讀取客戶回覆請求…</p>
        ) : requests.data === null || requests.isError ? (
          <p role="alert" className="p-3 text-status-red-text">
            未能讀取客戶回覆請求。請核對管理員權限及資料庫遷移。
          </p>
        ) : requests.data?.length === 0 ? (
          <p className="p-3 text-muted-foreground">尚未建立客戶回覆連結。</p>
        ) : (
          <table className="w-full text-left">
            <thead>
              <tr className="border-b">
                <th className="p-2">公司</th>
                <th className="p-2">類型</th>
                <th className="p-2">狀態</th>
                <th className="p-2">有效期</th>
                <th className="p-2">回覆</th>
                <th className="p-2">操作</th>
              </tr>
            </thead>
            <tbody>
              {requests.data?.map((item) => {
                const status = requestStatusForStaff(item, now);
                return (
                  <tr key={item.id} className="border-t align-top">
                    <td className="p-2">{item.companyName}</td>
                    <td className="p-2">{clientResponseKindLabels[item.kind]}</td>
                    <td className={`p-2 ${statusTones[status]}`}>{statusLabels[status]}</td>
                    <td className="p-2">{formatDateTime(item.expiresAt)}</td>
                    <td className="p-2">
                      {item.responseChoice ? (
                        <>
                          <p className="font-medium">
                            {item.responseName} · {clientResponseChoiceLabels[item.responseChoice]}
                          </p>
                          {item.responseNote ? <p className="mt-1">{item.responseNote}</p> : null}
                        </>
                      ) : (
                        <span className="text-muted-foreground">尚未回覆</span>
                      )}
                    </td>
                    <td className="p-2">
                      {status === "open" ? (
                        <ConfirmAction
                          title={`撤銷「${item.companyName}」的回覆連結？`}
                          description="客戶手上的連結會即時失效，不能再用作回覆。"
                          undoNote="撤銷後不能復原；如仍需回覆，要建立新連結。"
                          confirmLabel="確認撤銷連結"
                          onConfirm={() => void revokeItem(item.id, item.companyName)}
                          trigger={
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={pending}
                              aria-label={`撤銷 ${item.companyName} 的連結`}
                            >
                              撤銷
                            </Button>
                          }
                        />
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
