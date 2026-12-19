export type QuickSearchKind =
  | "company"
  | "annual-return"
  | "incorporation"
  | "corporate-change"
  | "document"
  | "page";

export type QuickSearchRecordKind = Exclude<QuickSearchKind, "page">;

export type QuickSearchResult = {
  key: string;
  kind: QuickSearchKind;
  id: string;
  title: string;
  subtitle?: string;
  status?: string;
  ownerName?: string | null;
  dueDate?: string | null;
  nextStep?: string | null;
  href: string;
};

export type QuickSearchContext = {
  currentHref: string;
  dataMode: "demo" | "production";
};

export const QUICK_SEARCH_RECORD_KINDS = [
  "company",
  "annual-return",
  "incorporation",
  "corporate-change",
  "document",
] as const satisfies readonly QuickSearchRecordKind[];

export const QUICK_SEARCH_KIND_LABELS: Record<QuickSearchKind, string> = {
  company: "公司",
  "annual-return": "周年申報",
  incorporation: "公司註冊",
  "corporate-change": "公司變更",
  document: "文件",
  page: "頁面",
};

export function quickSearchTokens(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function quickSearchMatches(haystack: string, tokens: readonly string[]): boolean {
  if (tokens.length === 0) return true;
  const value = haystack.toLowerCase();
  return tokens.every((token) => value.includes(token));
}
