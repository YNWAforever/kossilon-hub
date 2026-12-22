import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Download } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status-pill";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format-date";
import { labelValue } from "@/lib/format-label";
import { userErrorMessage } from "@/lib/user-error-message";
import { fetchDocumentFile, saveDocumentFile } from "./download-client";
import type { DocumentSummary } from "./repository";
import { listDocumentPage } from "./server-fns";

/** Where one file stands, said the way a client would ask about it. */
function clientStatus(document: DocumentSummary) {
  if (document.reviewStatus === "rejected") return { label: "已退回", tone: "red" as const };
  if (document.uploadStatus === "rejected")
    return { label: "未能通過安全檢查", tone: "red" as const };
  if (document.reviewStatus === "verified" && document.uploadStatus === "available")
    return { label: "已核實", tone: "green" as const };
  return { label: "已收到，待我們核實", tone: "yellow" as const };
}

/**
 * 文件 for a signed-in client: their own companies' files and nothing else.
 *
 * The staff archive on the same route carries review controls, internal version
 * IDs and firm-wide filters, and its query is refused for a client who names no
 * company, so until this existed the client's 文件 link always ended in an error.
 */
export function ClientDocumentList({ actorScope }: { actorScope: string }) {
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: ["documents", "client", actorScope],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => listDocumentPage({ data: { limit: 50, cursor: pageParam } }),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
  const failed = query.isError && !query.isFetchNextPageError;
  const documents = failed ? [] : (query.data?.pages.flatMap((page) => page.documents) ?? []);

  async function download(document: DocumentSummary) {
    setDownloadError(null);
    try {
      saveDocumentFile(
        await fetchDocumentFile({
          documentId: document.id,
          expectedVersionId: document.currentVersionId ?? undefined,
        }),
      );
    } catch (error) {
      setDownloadError(userErrorMessage(error, "未能下載文件，請稍後再試。"));
    }
  }

  return (
    <main className="flex-1 space-y-6 p-6">
      <PageHeader
        eyebrow="客戶入口"
        title="文件"
        subtitle="貴公司的所有文件。如需提交文件，請在客戶入口開啟相關的周年申報。"
        actions={
          <Button asChild>
            <Link to="/portal" search={{}}>
              前往客戶入口
            </Link>
          </Button>
        }
      />
      {downloadError ? (
        <p role="alert" className="text-sm text-status-red-text">
          {downloadError}
        </p>
      ) : null}
      {query.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          正在載入文件…
        </p>
      ) : failed ? (
        <div role="alert" className="space-y-2 text-sm">
          <p>未能載入文件。</p>
          <Button disabled={query.isFetching} onClick={() => void query.refetch()}>
            重試
          </Button>
        </div>
      ) : documents.length === 0 ? (
        <p className="text-sm text-muted-foreground">暫未有文件。</p>
      ) : (
        <ul className="divide-y rounded-xl border border-border bg-card px-4">
          {documents.map((document) => {
            const status = clientStatus(document);
            return (
              <li
                key={document.id}
                className="flex flex-wrap items-center justify-between gap-3 py-4 text-sm"
              >
                <div className="min-w-0 space-y-1">
                  <p className="break-words font-medium">{document.fileName}</p>
                  <p className="text-xs text-muted-foreground">
                    {[
                      document.companyName,
                      labelValue(document.category),
                      formatDate(document.uploadedAt),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {document.reviewStatus === "rejected" ? (
                    <p className="whitespace-pre-wrap break-words text-status-orange-text">
                      {document.rejectionReason
                        ? `退回原因：${document.rejectionReason}`
                        : "退回原因未有記錄，請聯絡您的公司秘書。"}
                    </p>
                  ) : null}
                  {document.caseId ? (
                    <Link
                      to="/portal"
                      search={{ caseId: document.caseId }}
                      className="inline-block text-xs underline underline-offset-4"
                    >
                      開啟相關周年申報
                    </Link>
                  ) : null}
                </div>
                <div className="flex items-center gap-3">
                  <StatusPill tone={status.tone}>{status.label}</StatusPill>
                  {document.uploadStatus === "available" && document.reviewStatus === "verified" ? (
                    <Button
                      aria-label={`下載 ${document.fileName}`}
                      onClick={() => void download(document)}
                    >
                      <Download aria-hidden="true" /> 下載
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {query.hasNextPage ? (
        <Button
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage({ cancelRefetch: false })}
        >
          {query.isFetchNextPageError ? "重試載入更多" : "載入更多文件"}
        </Button>
      ) : null}
    </main>
  );
}
