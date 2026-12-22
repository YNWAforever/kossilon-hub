import type { DocumentSummary } from "./repository";

/** Where one file stands, said the way a client would ask about it. */
export function clientDocumentStatus(
  document: Pick<DocumentSummary, "reviewStatus" | "uploadStatus" | "scanFailure">,
) {
  if (document.reviewStatus === "rejected") return { label: "已退回", tone: "red" as const };
  if (document.uploadStatus === "rejected")
    return { label: "未能通過安全檢查", tone: "red" as const };
  if (document.scanFailure === "unreadable")
    return { label: "檔案無法開啟，請重新上載", tone: "red" as const };
  if (document.reviewStatus === "verified" && document.uploadStatus === "available")
    return { label: "已核實", tone: "green" as const };
  return { label: "已收到，待我們核實", tone: "yellow" as const };
}
