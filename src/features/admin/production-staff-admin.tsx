import { describeWorkItemTitle } from "@/features/work-items/title";
import { formatDateTime } from "@/lib/format-date";
import { LoadingRows } from "@/components/ui/skeleton";
import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import {
  listStaff,
  updateStaff,
  listAdminTeams,
  previewReassignment,
  listStaffAudit,
} from "./server-fns";
import { annualReturnStatusLabel } from "@/features/annual-return/labels";
import { INCORPORATION_STATUS_LABELS } from "@/features/incorporation/labels";
import { CORPORATE_CHANGE_STATUS_LABELS } from "@/features/corporate-changes/labels";
import {
  STAFF_ROLES,
  STAFF_ROLE_LABELS,
  type StaffMember,
  type StaffFilters,
  type UpdateStaffInput,
} from "./types";
import { staffInvitationCapability } from "./auth-provider";
import { StaffHandoverPanel } from "./staff-handover-panel";
export function ProductionStaffAdmin({
  actorScope,
  children,
}: {
  actorScope: string;
  /** Further admin panels, kept inside this page's <main>. */
  children?: ReactNode;
}) {
  const [q, setQ] = useState(""),
    [role, setRole] = useState("all"),
    [team, setTeam] = useState("all"),
    [active, setActive] = useState("all");
  const filters: StaffFilters = {
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(role !== "all" ? { role: role as UpdateStaffInput["role"] } : {}),
    ...(team !== "all" ? { teamId: team } : {}),
    ...(active !== "all" ? { active: active === "true" } : {}),
  };
  const staff = useInfiniteQuery({
    queryKey: ["staff-admin", actorScope, "staff", filters],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listStaff({ data: { ...filters, limit: 50, ...(pageParam ? { cursor: pageParam } : {}) } }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const teams = useQuery({
    queryKey: ["staff-admin", actorScope, "teams"],
    queryFn: () => listAdminTeams({ data: {} }),
    retry: false,
  });
  const rows = [
    ...new Map(
      (staff.data?.pages.flatMap((p) => p.staff) ?? []).map((s) => [s.userId, s]),
    ).values(),
  ];
  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader title="管理" subtitle="用戶管理：員工與團隊" />
      <p>{staffInvitationCapability.message}</p>
      <p>只維護已核實綁定的既有身份。最後登入：沒有可靠紀錄時顯示未知。</p>
      <section aria-label="員工篩選" className="flex flex-wrap gap-3">
        <label>
          搜尋
          <Input
            aria-label="搜尋員工"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="ml-2"
          />
        </label>
        <label>
          角色
          <Select
            className="ml-2"
            aria-label="按角色篩選"
            value={role}
            onChange={(e) => setRole(e.target.value)}
          >
            <option value="all">全部</option>
            {STAFF_ROLES.map((r) => (
              <option key={r} value={r}>
                {STAFF_ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </label>
        <label>
          團隊
          <Select
            className="ml-2"
            aria-label="按團隊篩選"
            value={team}
            onChange={(e) => setTeam(e.target.value)}
          >
            <option value="all">全部</option>
            {teams.data?.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
                {!t.active ? "（停用）" : ""}
              </option>
            ))}
          </Select>
        </label>
        <label>
          狀態
          <Select
            className="ml-2"
            aria-label="按狀態篩選"
            value={active}
            onChange={(e) => setActive(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="true">有效</option>
            <option value="false">停用</option>
          </Select>
        </label>
      </section>
      {staff.isError || teams.isError ? (
        <p role="alert">未能取得員工資料，請重新載入。已讀取紀錄仍可查閱。</p>
      ) : null}
      {staff.isPending ? <LoadingRows label="員工資料載入中…" rows={4} /> : null}
      <section className="divide-y border-y">
        {rows.map((member) => (
          <StaffRow
            key={`${actorScope}:${member.userId}:${member.expectedVersion}`}
            member={member}
            teams={teams.data ?? []}
            actorScope={actorScope}
          />
        ))}
      </section>
      {!staff.isPending && !staff.isError && rows.length === 0 ? (
        <p>沒有符合條件的員工紀錄。</p>
      ) : null}
      {staff.hasNextPage ? (
        <Button
          disabled={staff.isFetchingNextPage}
          onClick={() => void staff.fetchNextPage({ cancelRefetch: false })}
        >
          載入更多員工
        </Button>
      ) : null}
      {staff.isFetchNextPageError ? (
        <p role="alert">下一頁未能載入；保留已讀取資料，可重試。</p>
      ) : null}
      {children}
    </main>
  );
}
const STAFF_EVENT_LABELS: Record<string, string> = {
  linked: "已連結帳戶",
  access_changed: "已更改帳戶",
  disabled: "已停用帳戶",
};
function StaffRow({
  member,
  teams,
  actorScope,
}: {
  member: StaffMember;
  teams: { id: string; name: string; active: boolean }[];
  actorScope: string;
}) {
  const [open, setOpen] = useState(false),
    [role, setRole] = useState(member.role),
    [teamId, setTeamId] = useState(member.teamId ?? ""),
    [active, setActive] = useState(member.active),
    [annualReturnTasks, setAnnualReturnTasks] = useState(member.annualReturnTasks);
  const client = useQueryClient();
  const preview = useQuery({
    queryKey: ["staff-admin", actorScope, "handover", member.userId, member.expectedVersion],
    queryFn: () =>
      previewReassignment({
        data: { userId: member.userId, expectedVersion: member.expectedVersion },
      }),
    enabled: open,
    retry: false,
  });
  const audit = useQuery({
    queryKey: ["staff-admin", actorScope, "audit", member.userId, member.expectedVersion],
    queryFn: () => listStaffAudit({ data: { userId: member.userId } }),
    enabled: open,
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: () =>
      updateStaff({
        data: {
          userId: member.userId,
          expectedVersion: member.expectedVersion,
          role,
          teamId: teamId || null,
          active,
          annualReturnTasks,
        },
      }),
    retry: false,
    onSuccess: () => {
      toast.success(`已更新 ${member.displayName} 的帳戶。`);
      // This row's preview names the version just replaced; re-reading it is refused.
      void client.invalidateQueries({
        queryKey: ["staff-admin"],
        predicate: ({ queryKey: key }) => !(key[2] === "handover" && key[3] === member.userId),
      });
      void client.invalidateQueries({ queryKey: ["work-queue"] });
      void client.invalidateQueries({ queryKey: ["annual-return"] });
      void client.invalidateQueries({ queryKey: ["clients"] });
    },
  });
  const unchanged =
    role === member.role &&
    teamId === (member.teamId ?? "") &&
    active === member.active &&
    annualReturnTasks === member.annualReturnTasks;
  const handoverNeeded = !active || teamId !== (member.teamId ?? "") || role === "Client";
  const blocked =
    handoverNeeded && (preview.data?.openCases ?? 0) + (preview.data?.openWorkItems ?? 0) > 0;
  return (
    <article className="space-y-2 p-4">
      <h2 className="font-semibold">
        {member.displayName} · {member.teamName ?? "未有團隊"}
      </h2>
      <p>
        {STAFF_ROLE_LABELS[member.role] ?? member.role} · {member.active ? "有效" : "停用"} ·
        未交案件 {member.openCases} · 未交工作 {member.openWorkItems} · 最後登入：未知
      </p>
      {member.stateMismatch ? (
        <p role="alert">身份及員工狀態不一致，請先核對；暫不可修改。</p>
      ) : null}
      <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>維護帳戶／轉交預覽</summary>
        <div className="space-y-3 py-3">
          <label>
            帳戶角色
            <Select
              aria-label={`${member.displayName} 的帳戶角色`}
              value={role}
              onChange={(e) => setRole(e.target.value as typeof role)}
            >
              {STAFF_ROLES.map((r) => (
                <option key={r} value={r}>
                  {STAFF_ROLE_LABELS[r]}
                </option>
              ))}
            </Select>
          </label>
          <label>
            所屬團隊
            <Select
              aria-label={`${member.displayName} 的所屬團隊`}
              value={teamId}
              onChange={(e) => setTeamId(e.target.value)}
            >
              <option value="">未有團隊</option>
              {teams.map((t) => (
                <option key={t.id} value={t.id} disabled={!t.active}>
                  {t.name}
                  {!t.active ? "（停用）" : ""}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={`${member.displayName} 的帳戶有效狀態`}
              checked={active}
              onChange={(e) => setActive(e.target.checked)}
            />
            帳戶有效
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              aria-label={`${member.displayName} 可處理周年申報工作`}
              checked={annualReturnTasks}
              onChange={(e) => setAnnualReturnTasks(e.target.checked)}
            />
            可處理周年申報工作
          </label>
          <p className="text-sm text-muted-foreground">
            工作隊列的周年申報工作只可分配或交接給已勾選此項、同一團隊的「同事」。
          </p>
          {preview.isPending ? (
            <p>核對未交工作…</p>
          ) : preview.isError ? (
            <p role="alert">未能取得當前轉交預覽，暫不可套用。</p>
          ) : preview.data ? (
            <div>
              <p>
                當前未交案件：{preview.data.openCases}；工作：{preview.data.openWorkItems}。
              </p>
              {preview.data.cases.map((c) => (
                <p key={c.id}>
                  {c.caseType === "incorporation" ? (
                    <Link
                      className="underline underline-offset-2"
                      to="/incorporation/$id"
                      params={{ id: c.id }}
                    >
                      公司註冊 · {c.companyName} ·{" "}
                      {(INCORPORATION_STATUS_LABELS as Record<string, string>)[c.status] ??
                        c.status}
                    </Link>
                  ) : c.caseType === "corporate_change" ? (
                    <Link
                      className="underline underline-offset-2"
                      to="/corporate-changes/$id"
                      params={{ id: c.id }}
                    >
                      公司變更 · {c.companyName} ·{" "}
                      {(CORPORATE_CHANGE_STATUS_LABELS as Record<string, string>)[c.status] ??
                        c.status}
                    </Link>
                  ) : (
                    <Link
                      className="underline underline-offset-2"
                      to="/annual-returns/$id"
                      params={{ id: c.id }}
                    >
                      {c.companyName} · {annualReturnStatusLabel(c.status)}
                    </Link>
                  )}
                </p>
              ))}
              {preview.data.workItems.map((w) => (
                <p key={w.id}>{describeWorkItemTitle(w.title)}</p>
              ))}
              {preview.data.truncated ? (
                <p>
                  只顯示首100筆，仍有未列出的案件。請在相應業務清單核對完整範圍；工作隊列不包含所有案件。
                </p>
              ) : null}
              <Link
                className="underline underline-offset-2"
                to="/work-queue"
                search={{
                  view: "team",
                  owner: member.userId,
                  workType: "all",
                  sla: "all",
                  priority: "all",
                  status: "all",
                }}
              >
                開啟工作隊列（只處理已建立的工作項）
              </Link>
            </div>
          ) : null}
          {blocked ? <p>必須先完成轉交，才可停用、移隊或改為客戶。</p> : null}
          {open ? <StaffHandoverPanel member={member} actorScope={actorScope} /> : null}
          <Button
            variant="primary"
            disabled={
              mutation.isPending ||
              unchanged ||
              member.stateMismatch ||
              !preview.data ||
              preview.isError ||
              blocked
            }
            onClick={() => mutation.mutate()}
          >
            套用帳戶變更
          </Button>
          {mutation.isError ? (
            <p role="alert">
              未能保存。身份、版本或未交工作可能已改變，請重新載入並核對；沒有自動重試。
            </p>
          ) : null}
          <h3>最近50筆帳戶紀錄</h3>
          {audit.isError ? (
            <p role="alert">帳戶紀錄未能載入。</p>
          ) : (
            audit.data?.map((event) => (
              <p key={event.id}>
                {event.command === "staff_handover"
                  ? `責任交接 · 操作 ${event.id}`
                  : event.command === "staff_handover_cancelled"
                    ? `取消交接 · 操作 ${event.id}`
                    : (STAFF_EVENT_LABELS[event.event_type] ?? event.event_type)}{" "}
                · {event.actor_name} · {formatDateTime(event.created_at)}
              </p>
            ))
          )}
        </div>
      </details>
    </article>
  );
}
