import { caseReturnPath } from "@/features/annual-return/daily-view-state";
import { demoCaseReturnPath } from "@/features/demo/demo-return-path";
import type { QuickSearchContext, QuickSearchKind } from "./types";

function safeCaseReturnTo(currentHref: string, dataMode: QuickSearchContext["dataMode"]) {
  if (!currentHref.startsWith("/")) return undefined;
  const safe =
    dataMode === "demo" ? demoCaseReturnPath(currentHref, "") : caseReturnPath(currentHref);
  return safe === currentHref ? safe : undefined;
}

function safeCompanyReturnTo(currentHref: string) {
  if (!currentHref.startsWith("/")) return undefined;
  const safe = caseReturnPath(currentHref);
  return safe === currentHref ? safe : undefined;
}

function withReturnTo(path: string, returnTo: string | undefined) {
  if (!returnTo) return path;
  return `${path}?${new URLSearchParams({ returnTo }).toString()}`;
}

export function buildDocumentSearchHref(input: {
  caseId?: string | null;
  fileName?: string | null;
}) {
  const params = new URLSearchParams();
  if (input.caseId) params.set("caseId", input.caseId);
  if (input.fileName?.trim()) params.set("q", input.fileName.trim().slice(0, 200));
  const query = params.toString();
  return `/documents${query ? `?${query}` : ""}`;
}

export function buildQuickSearchHref(
  kind: Exclude<QuickSearchKind, "document">,
  id: string,
  context: QuickSearchContext,
) {
  switch (kind) {
    case "company":
      return withReturnTo(
        `/clients/${encodeURIComponent(id)}`,
        safeCompanyReturnTo(context.currentHref),
      );
    case "annual-return":
      return withReturnTo(
        `/annual-returns/${encodeURIComponent(id)}`,
        safeCaseReturnTo(context.currentHref, context.dataMode),
      );
    case "incorporation":
      return withReturnTo(
        `/incorporation/${encodeURIComponent(id)}`,
        safeCaseReturnTo(context.currentHref, context.dataMode),
      );
    case "corporate-change":
      return withReturnTo(
        `/corporate-changes/${encodeURIComponent(id)}`,
        safeCaseReturnTo(context.currentHref, context.dataMode),
      );
    case "page":
      return id.startsWith("/") && !id.startsWith("//") ? id : "/today";
  }
}
