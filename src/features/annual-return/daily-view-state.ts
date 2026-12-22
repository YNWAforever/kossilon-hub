import { WORK_VIEWS, type WorkViewKey } from "./work-views";
import { getSafeRedirectPath } from "@/features/auth/route-guard";
import { defaultStringifySearch } from "@tanstack/react-router";
import { parseEntityId } from "@/lib/entity-id";
import { searchTextFromUrl } from "@/lib/search-text-from-url";
export type DailyViewSearch = {
  view: WorkViewKey;
  q: string;
  sort: "deadline" | "company";
  cursor?: string;
  receivedCursor?: string;
  otherCursor?: string;
};
export function dailyViewSearch(input: Record<string, unknown>): DailyViewSearch {
  const q = searchTextFromUrl(input.q);
  return {
    view: WORK_VIEWS.some((x) => x.key === input.view)
      ? (input.view as WorkViewKey)
      : "awaitingMyReview",
    q: typeof q === "string" ? q.slice(0, 200) : "",
    sort: input.sort === "company" ? "company" : "deadline",
    ...(typeof input.cursor === "string" && input.cursor.length <= 2048
      ? { cursor: input.cursor }
      : {}),
    ...(typeof input.receivedCursor === "string" && input.receivedCursor.length <= 2048
      ? { receivedCursor: input.receivedCursor }
      : {}),
    ...(typeof input.otherCursor === "string" && input.otherCursor.length <= 4096
      ? { otherCursor: input.otherCursor }
      : {}),
  };
}
export function dailyReturnPath(search: DailyViewSearch) {
  return "/today" + defaultStringifySearch(dailyViewSearch(search));
}
/**
 * Staff list screens a detail page may send its Back link to. Quick search and
 * row links carry the page they were opened from as `returnTo`; a page missing
 * here silently sent Back to /annual-returns (search from 文件 or 付款 and Back
 * left the user somewhere they had never been).
 */
const RETURN_LIST_PATHS: readonly string[] = [
  "/today",
  "/operations",
  "/annual-returns",
  "/work-queue",
  "/clients",
  "/incorporation",
  "/corporate-changes",
  "/documents",
  "/payments",
  "/dashboard",
  "/imports",
  "/whatsapp",
  "/whatsapp/automation",
];

/** Staff detail screens, identified by a canonical UUID only. */
const RETURN_DETAIL_PREFIXES: readonly string[] = [
  "/clients/",
  "/annual-returns/",
  "/incorporation/",
  "/corporate-changes/",
];

/**
 * The internal path a staff detail page may return to, or /annual-returns.
 * Only same-origin paths on the lists above pass (getSafeRedirectPath already
 * rejects other origins and protocol-relative URLs); anything else falls back.
 */
export function caseReturnPath(input: unknown): string {
  if (typeof input !== "string" || getSafeRedirectPath(input) !== input) return "/annual-returns";
  const pathname = input.split(/[?#]/, 1)[0]!;
  if (RETURN_LIST_PATHS.includes(pathname)) return input;
  const prefix = RETURN_DETAIL_PREFIXES.find((candidate) => pathname.startsWith(candidate));
  if (prefix && parseEntityId(pathname.slice(prefix.length)) !== null) return input;
  return "/annual-returns";
}
