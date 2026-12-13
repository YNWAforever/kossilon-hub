import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input, Select, Textarea } from "@/components/ui/field";
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
  SheetHeader,
} from "@/components/ui/sheet";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  actionNames,
  stateNames,
  followUpInput,
  type FollowUpDetail,
  type FollowUpAction,
  type FollowUpSource,
  type FollowUpInput,
} from "./follow-up";
import { getFollowUp, saveFollowUp } from "./portfolio-server";

type Props = {
  actor: AuthenticatedActor;
  source: FollowUpSource;
  title: string;
  today: string;
  close: () => void;
};

function FollowUpForm({
  detail,
  refreshing,
  source,
  actor,
  today,
  close,
  reload,
}: Props & { detail: FollowUpDetail; refreshing: boolean; reload: () => void }) {
  const { current, history, actions, people } = detail;
  const observed = JSON.stringify([
    detail.teamId,
    current?.revision ?? 0,
    people.map((p) => p.id),
    actions,
  ]);
  const [initial] = useState(observed);
  const client = useQueryClient();
  const [action, choose] = useState<FollowUpAction>(actions[0]);
  const [invalid, setInvalid] = useState(false);
  const mutation = useMutation({
    mutationFn: (data: FollowUpInput) => saveFollowUp({ data }),
    retry: false,
    onSuccess: () => {
      close();
      void client.invalidateQueries({ queryKey: ["operations", "portfolio"] });
    },
  });
  const assigning = action === "start" || action === "assign";
  const dated = action === "start" || action === "reschedule";
  const candidates = people.filter((p) =>
    action === "assign"
      ? p.id !== current?.assigneeId
      : actor.role !== "Staff" || p.id === actor.userId,
  );
  const assigned = people.find((p) => p.id === current?.assigneeId);
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (refreshing || mutation.isPending || mutation.isError || observed !== initial) return;
    const input = followUpInput.safeParse({
      ...Object.fromEntries(new FormData(e.currentTarget)),
      action,
      source,
      expectedTeamId: detail.teamId,
      revision: current?.revision ?? 0,
    });
    setInvalid(!input.success);
    if (input.success) mutation.mutate(input.data);
  };
  if (observed !== initial)
    return (
      <div className="mt-6 space-y-3">
        <p role="alert">紀錄已有更新，請重新核對後才儲存。</p>
        <Button onClick={reload}>重新載入紀錄</Button>
      </div>
    );
  return (
    <div className="mt-5 space-y-5 text-sm">
      {current && (
        <div className="rounded-lg bg-muted p-3">
          <p className="font-semibold">
            {stateNames[current.status]}
            {current.pending ? " · 待接手" : ""}
          </p>
          <p className="mt-1">
            {assigned?.name ?? "需重新指派"} · 跟進日 {current.due}
          </p>
        </div>
      )}
      <form className="space-y-3" onSubmit={submit}>
        <fieldset
          disabled={refreshing || mutation.isPending || mutation.isError}
          className="min-w-0 space-y-3"
        >
          {actions.length > 1 && (
            <label className="grid gap-1.5">
              操作
              <Select
                className="w-full"
                value={action}
                onChange={(e) => {
                  choose(e.target.value as FollowUpAction);
                  setInvalid(false);
                }}
              >
                {actions.map((a) => (
                  <option key={a} value={a}>
                    {actionNames[a]}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {assigning && (
            <label className="grid gap-1.5">
              跟進負責人
              <Select
                key={action}
                name="assigneeId"
                required
                defaultValue={action === "start" ? (actor.userId ?? "") : ""}
                className="w-full"
              >
                <option value="">請選擇接手人</option>
                {candidates.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.id === actor.userId ? "（我）" : ""}
                  </option>
                ))}
              </Select>
            </label>
          )}
          {dated && (
            <label className="grid gap-1.5">
              跟進日期
              <Input
                className="w-full"
                type="date"
                name="due"
                required
                defaultValue={action === "start" ? today : current?.due}
              />
            </label>
          )}
          {action !== "acknowledge" && (
            <label className="grid gap-1.5">
              內部備註
              <Textarea
                className="w-full"
                name="note"
                required
                maxLength={1000}
                rows={3}
                placeholder={action === "block" ? "說明阻礙及所需協助" : "記下下一步及交接事項"}
              />
            </label>
          )}
          {action === "requestReview" && (
            <p className="text-muted-foreground">由另一位主管覆核。此操作不會批准申報或文件。</p>
          )}
          {invalid && <p role="alert">請核對負責人、日期及備註。</p>}
          <Button type="submit" className="min-h-11 w-full" variant="primary">
            {mutation.isPending ? "儲存中…" : actionNames[action]}
          </Button>
        </fieldset>
        {mutation.isError && (
          <div role="alert" className="space-y-2">
            <p>無法確認儲存結果，請重新載入並核對紀錄。</p>
            <Button type="button" onClick={reload}>
              重新載入紀錄
            </Button>
          </div>
        )}
      </form>
      {!!history.length && (
        <section className="border-t pt-4">
          <h3 className="font-semibold">
            跟進紀錄{history.length < (current?.revision ?? 0) ? "（最近 40 項）" : ""}
          </h3>
          <ol className="divide-y">
            {history.map((h) => (
              <li key={h.revision} className="space-y-1 py-3 [overflow-wrap:anywhere]">
                <p className="font-medium">
                  {h.actor} · {actionNames[h.action]}
                </p>
                <p className="text-xs text-muted-foreground">{h.at} 香港時間</p>
                {h.note && <p className="whitespace-pre-wrap">{h.note}</p>}
                <p className="text-xs text-muted-foreground">
                  {h.assignee} · 跟進日 {h.due}
                </p>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  );
}
export function FollowUpSheet(props: Props) {
  const { actor, source, close, title } = props;
  const [reset, setReset] = useState(0);
  const detail = useQuery({
    queryKey: ["internal-follow-up", actor, source],
    queryFn: ({ signal }) => getFollowUp({ data: source, signal }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: true,
    refetchInterval: 60000,
  });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader className="pr-8 text-left">
          <SheetTitle className="[overflow-wrap:anywhere]">{title}</SheetTitle>
          <SheetDescription>只作內部跟進，不會更改案件負責人或向客戶發送訊息。</SheetDescription>
        </SheetHeader>
        {detail.isError || detail.fetchStatus === "paused" ? (
          <div className="mt-6 space-y-3">
            <p role="alert">未能讀取紀錄，請核對權限或連線。</p>
            <Button onClick={() => void detail.refetch()}>重試</Button>
          </div>
        ) : detail.isSuccess ? (
          <FollowUpForm
            key={reset}
            {...props}
            refreshing={detail.isFetching}
            detail={detail.data}
            reload={async () => {
              const result = await detail.refetch();
              if (result.isSuccess) setReset((n) => n + 1);
            }}
          />
        ) : (
          <p className="mt-5" role="status">
            讀取中…
          </p>
        )}
      </SheetContent>
    </Sheet>
  );
}
