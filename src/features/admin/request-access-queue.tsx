import { useState } from "react";
import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";

import { Button } from "@/components/ui/button";
import { formatDateTime } from "@/lib/format-date";
import {
  completeRequestAccessOnboarding,
  decideRequestAccess,
  listRequestAccessQueue,
} from "@/features/onboarding/server-fns";
import type { RequestAccessQueueInput, RequestAccessQueueRow } from "@/features/onboarding/types";

type Queue = RequestAccessQueueInput["queue"];
type Action = "approved" | "rejected" | "complete";

export function RequestAccessQueue({ actorScope }: { actorScope: string }) {
  const client = useQueryClient();
  const [queue, setQueue] = useState<Queue>("pending");
  const [notice, setNotice] = useState<{ message: string; error?: boolean } | null>(null);
  const key = ["request-access-queue", actorScope] as const;
  const requests = useInfiniteQuery({
    queryKey: [...key, queue],
    initialPageParam: undefined as RequestAccessQueueInput["cursor"],
    queryFn: ({ pageParam }) => listRequestAccessQueue({ data: { queue, cursor: pageParam } }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const firstPage = requests.data?.pages[0];
  const rows = requests.data?.pages.flatMap((page) => page.rows) ?? [];
  const update = useMutation({
    mutationFn: ({ row, action }: { row: RequestAccessQueueRow; action: Action }) =>
      action === "complete"
        ? completeRequestAccessOnboarding({ data: { id: row.id } })
        : decideRequestAccess({ data: { id: row.id, status: action } }),
    onMutate: () => setNotice(null),
    onSuccess: async (result, { row, action }) => {
      await client.invalidateQueries({ queryKey: key });
      if (!result.ok) {
        setNotice({
          error: true,
          message:
            result.code === "unavailable"
              ? "開通確認尚未啟用。"
              : "此申請已由其他管理員處理。列表已重新整理。",
        });
        return;
      }
      const outcome = {
        approved: "已批准。請在 Neon Auth 發出邀請，並設定工作空間權限。",
        rejected: "已拒絕。",
        complete: "已記錄開通完成。",
      }[action];
      setNotice({ message: `${row.email}：${outcome}` });
    },
    onError: () => setNotice({ error: true, message: "未能更新申請，請重試。" }),
  });
  const readFailed = requests.isError && !requests.isFetchNextPageError;

  return (
    <section aria-labelledby="request-access-queue-heading" className="rounded-lg border bg-card">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <h2 id="request-access-queue-heading" className="font-display text-base font-semibold">
          開通申請
        </h2>
        <Button
          variant="outline"
          size="sm"
          onClick={() => void requests.refetch()}
          disabled={requests.isFetching}
        >
          重新整理
        </Button>
      </div>

      <div className="space-y-3 p-4">
        {(firstPage?.available || queue === "awaiting-onboarding") && (
          <div className="flex flex-wrap gap-2" aria-label="申請列表">
            {(
              [
                ["pending", "待審核"],
                ["awaiting-onboarding", "已批准 · 待開通"],
              ] as const
            ).map(([value, label]) => (
              <Button
                key={value}
                size="sm"
                variant={queue === value ? "primary" : "outline"}
                aria-pressed={queue === value}
                onClick={() => {
                  setQueue(value);
                  setNotice(null);
                }}
              >
                {label}
              </Button>
            ))}
          </div>
        )}
        {notice && (
          <p role={notice.error ? "alert" : "status"} className="text-sm">
            {notice.message}
          </p>
        )}
        {requests.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            正在讀取…
          </p>
        ) : readFailed ? (
          <p role="alert" className="text-sm text-status-red-text">
            未能讀取開通申請。請重新整理後再試。
          </p>
        ) : !firstPage?.available ? (
          <p className="text-sm text-muted-foreground">
            開通申請佇列尚未啟用（待資料庫遷移 0083）。目前仍以電郵處理開通申請。
          </p>
        ) : (
          <>
            {queue === "awaiting-onboarding" && (
              <p className="text-sm text-muted-foreground">
                {firstPage.completionAvailable
                  ? "在 Neon Auth 邀請此電郵，並確認已指派員工角色及團隊，或已設定客戶公司權限，然後標記完成。"
                  : "開通確認尚未啟用。請在管理員交接清單記錄邀請及權限設定。"}
              </p>
            )}
            {rows.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {queue === "pending" ? "暫無待處理申請。" : "暫無待開通申請。"}
              </p>
            ) : (
              <ul className="space-y-3">
                {rows.map((row) => (
                  <li key={row.id} className="space-y-2 rounded-md border p-3">
                    <p className="break-words text-sm font-medium">
                      {row.name}{" "}
                      <span className="text-xs font-normal text-muted-foreground">{row.email}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {row.firm}
                      {row.team ? ` · ${row.team}` : ""}
                    </p>
                    {row.message && (
                      <p className="whitespace-pre-wrap break-words text-xs leading-5 text-muted-foreground">
                        {row.message}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      提交於 {formatDateTime(row.createdAt)}
                    </p>
                    <div className="flex flex-wrap gap-2">
                      {queue === "pending" ? (
                        <>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={update.isPending}
                            onClick={() => update.mutate({ row, action: "rejected" })}
                          >
                            拒絕
                          </Button>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={update.isPending}
                            onClick={() => update.mutate({ row, action: "approved" })}
                          >
                            批准
                          </Button>
                        </>
                      ) : firstPage.completionAvailable ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={update.isPending}
                          onClick={() => update.mutate({ row, action: "complete" })}
                        >
                          標記開通完成
                        </Button>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            {requests.hasNextPage && (
              <div className="space-y-2">
                {requests.isFetchNextPageError && <p role="alert">未能載入更多申請。</p>}
                <Button
                  size="sm"
                  variant="outline"
                  disabled={requests.isFetching}
                  onClick={() => void requests.fetchNextPage({ cancelRefetch: false })}
                >
                  {requests.isFetchNextPageError ? "重試載入更多" : "載入更多"}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
