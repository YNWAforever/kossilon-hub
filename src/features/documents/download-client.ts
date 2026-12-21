/**
 * The one browser path for reading a private document's bytes. Every caller
 * (staff documents archive, client portal, client file actions, safe preview)
 * goes through here so chunking, integrity checks, file naming and blob-URL
 * lifetime are decided once.
 */
import { fetchDocumentInSlices, type DownloadedDocument } from "@/lib/chunked-download";
import { downloadDocumentSlice } from "./server-fns";

export type { DownloadedDocument } from "@/lib/chunked-download";

/** Long enough for a new tab or the browser's save dialog to read the blob. */
export const BLOB_URL_LIFETIME_MS = 60_000;

export function fetchDocumentFile(input: {
  documentId: string;
  expectedVersionId?: string;
}): Promise<DownloadedDocument> {
  return fetchDocumentInSlices((slice) => downloadDocumentSlice({ data: slice }), input);
}

/** Saves under the document's real file name and revokes the URL later, not at click time. */
export function saveDocumentFile(file: Pick<DownloadedDocument, "blob" | "fileName">): void {
  const href = URL.createObjectURL(file.blob);
  const anchor = window.document.createElement("a");
  anchor.href = href;
  anchor.download = file.fileName;
  anchor.rel = "noopener";
  window.document.body.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(href), BLOB_URL_LIFETIME_MS);
  }
}

/**
 * Opens a document for viewing, once, without also downloading it.
 *
 * The tab is opened synchronously inside the click (before any await), so the
 * popup blocker treats it as user-initiated, and its opener is severed by hand.
 * The old `window.open(href, "_blank", "noopener,noreferrer")` always returns
 * null by specification, so its "popup blocked" download fallback ran on every
 * preview. Only a genuinely blocked tab now falls back to saving the file.
 */
export async function previewDocumentFile(
  load: () => Promise<DownloadedDocument>,
): Promise<"opened" | "downloaded"> {
  const tab = window.open("", "_blank");
  if (tab) tab.opener = null;
  let file: DownloadedDocument;
  try {
    file = await load();
  } catch (error) {
    tab?.close();
    throw error;
  }
  if (!tab || tab.closed) {
    saveDocumentFile(file);
    return "downloaded";
  }
  const href = URL.createObjectURL(file.blob);
  tab.location.href = href;
  setTimeout(() => URL.revokeObjectURL(href), BLOB_URL_LIFETIME_MS);
  return "opened";
}
