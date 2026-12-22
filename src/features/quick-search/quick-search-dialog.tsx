import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useQueries, useQuery } from "@tanstack/react-query";
import {
  Building2,
  CalendarClock,
  Compass,
  FileText,
  Loader2,
  Repeat2,
  Rocket,
  Search,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/field";
import { useAuth } from "@/features/auth/auth-context-neon";
import {
  hiddenNavPaths,
  useRuntimeCapabilities,
} from "@/features/operations/use-runtime-capabilities";
import { listClientPage, getClient } from "@/features/clients/server-fns";
import { getAnnualReturnCase, listAnnualReturnCasePage } from "@/features/annual-return/server-fns";
import {
  getIncorporationCase,
  listIncorporationCasePage,
} from "@/features/incorporation/server-fns";
import {
  getCorporateChangeRequest,
  listCorporateChangeRequestPage,
} from "@/features/corporate-changes/server-fns";
import { listDocumentPage } from "@/features/documents/server-fns";
import { resolveDemoQuickSearchRecent, searchDemoRecords } from "@/features/demo/demo-quick-search";
import { formatDate } from "@/lib/format-date";
import { cn } from "@/lib/utils";

import { allowedQuickPages, searchQuickPages } from "./pages";
import {
  readQuickSearchRecents,
  recentEntryFromResult,
  rememberQuickSearchRecent,
  type QuickSearchRecentEntry,
} from "./recents";
import {
  annualReturnQuickResult,
  companyQuickResult,
  corporateChangeDetailQuickResult,
  corporateChangeQuickResult,
  documentQuickResult,
  incorporationQuickResult,
} from "./result-builders";
import {
  QUICK_SEARCH_KIND_LABELS,
  QUICK_SEARCH_RECORD_KINDS,
  type QuickSearchContext,
  type QuickSearchKind,
  type QuickSearchRecordKind,
  type QuickSearchResult,
} from "./types";

const SEARCH_GROUP_LIMIT = 6;
const SEARCH_DEBOUNCE_MS = 160;

type RecentRecord =
  | { kind: "company"; record: Parameters<typeof companyQuickResult>[0] }
  | { kind: "annual-return"; record: Parameters<typeof annualReturnQuickResult>[0] }
  | { kind: "incorporation"; record: Parameters<typeof incorporationQuickResult>[0] }
  | { kind: "corporate-change"; record: Parameters<typeof corporateChangeDetailQuickResult>[0] };

function recentRecordResult(recent: RecentRecord, context: QuickSearchContext): QuickSearchResult {
  switch (recent.kind) {
    case "company":
      return companyQuickResult(recent.record, context);
    case "annual-return":
      return annualReturnQuickResult(recent.record, context);
    case "incorporation":
      return incorporationQuickResult(recent.record, context);
    case "corporate-change":
      return corporateChangeDetailQuickResult(recent.record, context);
  }
}

type DisplaySection = {
  key: string;
  label: string;
  results: QuickSearchResult[];
  loading?: boolean;
  errorMessage?: string;
  onRetry?: () => void;
};

function useDebouncedValue<T>(value: T, delay: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(timer);
  }, [delay, value]);
  return debounced;
}

function quickSearchErrorText(error: unknown): string {
  const failure = error as { status?: number; statusCode?: number; message?: unknown } | null;
  const status = failure?.status ?? failure?.statusCode;
  const message = typeof failure?.message === "string" ? failure.message : "";
  if (status === 401 || message.startsWith("Unauthorized:")) return "登入狀態已失效，請重新登入。";
  if (status === 403 || message.startsWith("Forbidden:")) return "沒有權限搜尋此分類。";
  return "暫時未能搜尋此分類，請稍後再試。";
}

function KindIcon({ kind }: { kind: QuickSearchKind }) {
  const Icon =
    kind === "company"
      ? Building2
      : kind === "annual-return"
        ? CalendarClock
        : kind === "incorporation"
          ? Rocket
          : kind === "corporate-change"
            ? Repeat2
            : kind === "document"
              ? FileText
              : Compass;
  return (
    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
      <Icon aria-hidden="true" className="size-4" />
    </span>
  );
}

function ResultOption({
  result,
  index,
  active,
  onHover,
  onSelect,
}: {
  result: QuickSearchResult;
  index: number;
  active: boolean;
  onHover: (index: number) => void;
  onSelect: (result: QuickSearchResult) => void;
}) {
  return (
    <div
      id={`quick-search-option-${index}`}
      role="option"
      aria-selected={active}
      data-kind={result.kind}
      className={cn(
        "flex cursor-pointer items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors",
        active ? "bg-accent text-accent-foreground" : "hover:bg-muted/60",
      )}
      onMouseEnter={() => onHover(index)}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onSelect(result)}
    >
      <KindIcon kind={result.kind} />
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
            {QUICK_SEARCH_KIND_LABELS[result.kind]}
          </span>
          <span className="min-w-0 break-words text-sm font-medium text-foreground">
            {result.title}
          </span>
          {result.status ? (
            <span className="rounded-full border border-border px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
              {result.status}
            </span>
          ) : null}
        </div>
        {result.subtitle ? (
          <p className="break-words text-xs text-muted-foreground">{result.subtitle}</p>
        ) : null}
        {result.ownerName || result.dueDate || result.nextStep ? (
          <dl className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {result.ownerName ? (
              <div className="flex gap-1">
                <dt>負責同事</dt>
                <dd className="font-medium text-foreground">{result.ownerName}</dd>
              </div>
            ) : null}
            {result.dueDate?.trim() ? (
              <div className="flex gap-1">
                <dt>到期日</dt>
                <dd className="font-medium text-foreground">{formatDate(result.dueDate)}</dd>
              </div>
            ) : null}
            {result.nextStep ? (
              <div className="flex min-w-0 gap-1">
                <dt>下一步</dt>
                <dd className="break-words font-medium text-foreground">{result.nextStep}</dd>
              </div>
            ) : null}
          </dl>
        ) : null}
      </div>
    </div>
  );
}

export function QuickSearchDialog({
  open,
  onOpenChange,
  dataMode,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dataMode: "demo" | "production";
}) {
  const navigate = useNavigate();
  const { session } = useAuth();
  const { configured } = useRuntimeCapabilities();
  const locationHref = useRouterState({
    select: (state) => `${state.location.pathname}${state.location.searchStr}`,
  });
  const role = session?.role;
  const sessionId = session?.id ?? null;
  const inputRef = useRef<HTMLInputElement>(null);

  const [query, setQuery] = useState("");
  const [selection, setSelection] = useState<{ resultsKey: string; index: number } | null>(null);
  const [recents, setRecents] = useState<QuickSearchRecentEntry[]>([]);

  const trimmedQuery = query.trim();
  const debouncedQuery = useDebouncedValue(trimmedQuery, SEARCH_DEBOUNCE_MS);
  const matchesDebounced = trimmedQuery.length > 0 && debouncedQuery === trimmedQuery;
  const productionEnabled = open && dataMode === "production" && matchesDebounced;
  const hiddenTo = useMemo(() => hiddenNavPaths({ dataMode, configured }), [configured, dataMode]);
  const context = useMemo<QuickSearchContext>(
    () => ({ currentHref: locationHref, dataMode }),
    [dataMode, locationHref],
  );

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelection(null);
    setRecents(sessionId ? readQuickSearchRecents(sessionId) : []);
  }, [open, sessionId]);

  const clientsQuery = useQuery({
    queryKey: ["quick-search", "company", sessionId, debouncedQuery],
    queryFn: () =>
      listClientPage({
        data: { q: debouncedQuery, limit: SEARCH_GROUP_LIMIT },
      }),
    enabled: productionEnabled,
    staleTime: 15_000,
    retry: false,
  });
  const annualReturnsQuery = useQuery({
    queryKey: ["quick-search", "annual-return", sessionId, debouncedQuery],
    queryFn: () =>
      listAnnualReturnCasePage({
        data: { q: debouncedQuery, limit: SEARCH_GROUP_LIMIT },
      }),
    enabled: productionEnabled,
    staleTime: 15_000,
    retry: false,
  });
  const incorporationsQuery = useQuery({
    queryKey: ["quick-search", "incorporation", sessionId, debouncedQuery],
    queryFn: () =>
      listIncorporationCasePage({
        data: { q: debouncedQuery, limit: SEARCH_GROUP_LIMIT, sort: "company" },
      }),
    enabled: productionEnabled,
    staleTime: 15_000,
    retry: false,
  });
  const corporateChangesQuery = useQuery({
    queryKey: ["quick-search", "corporate-change", sessionId, debouncedQuery],
    queryFn: () =>
      listCorporateChangeRequestPage({
        data: { q: debouncedQuery, limit: SEARCH_GROUP_LIMIT, sort: "company" },
      }),
    enabled: productionEnabled,
    staleTime: 15_000,
    retry: false,
  });
  const documentsQuery = useQuery({
    queryKey: ["quick-search", "document", sessionId, debouncedQuery],
    queryFn: () =>
      listDocumentPage({
        data: { q: debouncedQuery, limit: SEARCH_GROUP_LIMIT },
      }),
    enabled: productionEnabled,
    staleTime: 15_000,
    retry: false,
  });

  const recentDataEntries = useMemo(
    () =>
      recents.filter(
        (entry): entry is Exclude<QuickSearchRecentEntry, { kind: "page" }> =>
          entry.kind !== "page",
      ),
    [recents],
  );
  const recentQueriesEnabled =
    dataMode === "production" &&
    open &&
    trimmedQuery.length === 0 &&
    Boolean(sessionId) &&
    recentDataEntries.length > 0;
  // The key holds the record, not the current page: the record does not change
  // when the user navigates, only the returnTo in its link does, and that link is
  // built from `context` below. Keying on the location refetched every recent on
  // every navigation.
  const recentQueries = useQueries({
    queries: recentDataEntries.map((entry) => ({
      queryKey: ["quick-search", "recent", sessionId, entry.kind, entry.id],
      queryFn: async (): Promise<RecentRecord | null> => {
        if (entry.kind === "company") {
          const client = await getClient({ data: { id: entry.id } });
          return client ? { kind: "company", record: client } : null;
        }
        if (entry.kind === "annual-return") {
          const caseItem = await getAnnualReturnCase({ data: { id: entry.id } });
          return caseItem ? { kind: "annual-return", record: caseItem } : null;
        }
        if (entry.kind === "incorporation") {
          const caseItem = await getIncorporationCase({ data: { id: entry.id } });
          return caseItem ? { kind: "incorporation", record: caseItem } : null;
        }
        const request = await getCorporateChangeRequest({ data: { requestId: entry.id } });
        return request ? { kind: "corporate-change", record: request } : null;
      },
      enabled: recentQueriesEnabled,
      retry: false,
      staleTime: 30_000,
    })),
  });
  const recentQueryArray = recentQueries as Array<{
    data?: RecentRecord | null;
    isError: boolean;
    isFetching: boolean;
    isPending: boolean;
  }>;

  const resolvedRecents = useMemo(() => {
    if (!open || trimmedQuery.length > 0) return [];
    const pagesByPath = new Map(
      allowedQuickPages(role, hiddenTo).map((page) => [page.id, page] as const),
    );
    const recordsByKey = new Map(
      recentQueryArray
        .map((result) => result.data)
        .filter((record): record is RecentRecord => Boolean(record))
        .map((record) => recentRecordResult(record, context))
        .map((result) => [result.key, result] as const),
    );
    return recents.flatMap((entry) => {
      if (entry.kind === "page") {
        const page = pagesByPath.get(entry.id);
        return page ? [page] : [];
      }
      if (dataMode === "demo") {
        const result = resolveDemoQuickSearchRecent(entry, context);
        return result ? [result] : [];
      }
      const result = recordsByKey.get(`${entry.kind}:${entry.id}`);
      return result ? [result] : [];
    });
  }, [context, dataMode, hiddenTo, open, recentQueryArray, recents, role, trimmedQuery]);
  const recentLoading =
    recentQueriesEnabled &&
    recentQueryArray.some((queryResult) => queryResult.isPending || queryResult.isFetching);
  const recentFailed =
    recentQueriesEnabled && recentQueryArray.some((queryResult) => queryResult.isError);

  const demoGroups = useMemo(
    () =>
      dataMode === "demo" && matchesDebounced ? searchDemoRecords(debouncedQuery, context) : null,
    [context, dataMode, debouncedQuery, matchesDebounced],
  );

  const displayedSections = useMemo<DisplaySection[]>(() => {
    if (!trimmedQuery) {
      const sections: DisplaySection[] = [];
      if (resolvedRecents.length > 0 || recentLoading || recentFailed) {
        sections.push({
          key: "recent",
          label: "最近開啟",
          results: resolvedRecents,
          loading: recentLoading && resolvedRecents.length === 0,
          errorMessage: recentFailed
            ? resolvedRecents.length === 0
              ? "部分最近項目暫時未能載入。"
              : "部分最近項目暫時未能載入；其他項目仍可使用。"
            : undefined,
        });
      }
      const recentKeys = new Set(resolvedRecents.map((result) => result.key));
      const quickPages = searchQuickPages("", role, { hiddenTo, limit: 6 }).filter(
        (page) => !recentKeys.has(page.key),
      );
      if (quickPages.length > 0) {
        sections.push({
          key: "quick-pages",
          label: "快速前往",
          results: quickPages,
        });
      }
      return sections;
    }
    if (!matchesDebounced) return [];
    const sections: DisplaySection[] = [];
    if (dataMode === "demo") {
      for (const kind of QUICK_SEARCH_RECORD_KINDS) {
        const results = demoGroups?.[kind] ?? [];
        if (results.length > 0) {
          sections.push({
            key: kind,
            label: QUICK_SEARCH_KIND_LABELS[kind],
            results,
          });
        }
      }
    } else {
      const querySections: Array<{
        kind: QuickSearchRecordKind;
        results: QuickSearchResult[];
        isError: boolean;
        error: unknown;
        refetch: () => void;
      }> = [
        {
          kind: "company",
          results:
            clientsQuery.data?.clients.map((client) => companyQuickResult(client, context)) ?? [],
          isError: clientsQuery.isError,
          error: clientsQuery.error,
          refetch: () => void clientsQuery.refetch(),
        },
        {
          kind: "annual-return",
          results:
            annualReturnsQuery.data?.cases.map((caseItem) =>
              annualReturnQuickResult(caseItem, context),
            ) ?? [],
          isError: annualReturnsQuery.isError,
          error: annualReturnsQuery.error,
          refetch: () => void annualReturnsQuery.refetch(),
        },
        {
          kind: "incorporation",
          results:
            incorporationsQuery.data?.items.map((caseItem) =>
              incorporationQuickResult(caseItem, context),
            ) ?? [],
          isError: incorporationsQuery.isError,
          error: incorporationsQuery.error,
          refetch: () => void incorporationsQuery.refetch(),
        },
        {
          kind: "corporate-change",
          results:
            corporateChangesQuery.data?.items.map((request) =>
              corporateChangeQuickResult(request, context),
            ) ?? [],
          isError: corporateChangesQuery.isError,
          error: corporateChangesQuery.error,
          refetch: () => void corporateChangesQuery.refetch(),
        },
        {
          kind: "document",
          results:
            documentsQuery.data?.documents.map((document) =>
              documentQuickResult(document, context),
            ) ?? [],
          isError: documentsQuery.isError,
          error: documentsQuery.error,
          refetch: () => void documentsQuery.refetch(),
        },
      ];
      for (const section of querySections) {
        if (section.results.length === 0 && !section.isError) continue;
        sections.push({
          key: section.kind,
          label: QUICK_SEARCH_KIND_LABELS[section.kind],
          results: section.results,
          errorMessage: section.isError ? quickSearchErrorText(section.error) : undefined,
          onRetry: section.isError ? section.refetch : undefined,
        });
      }
    }
    const matchingPages = searchQuickPages(debouncedQuery, role, { hiddenTo, limit: 5 });
    if (matchingPages.length > 0) {
      sections.push({
        key: "pages",
        label: "頁面",
        results: matchingPages,
      });
    }
    return sections;
  }, [
    annualReturnsQuery,
    clientsQuery,
    context,
    corporateChangesQuery,
    dataMode,
    debouncedQuery,
    demoGroups,
    documentsQuery,
    hiddenTo,
    incorporationsQuery,
    matchesDebounced,
    recentFailed,
    recentLoading,
    resolvedRecents,
    role,
    trimmedQuery,
  ]);

  const flatResults = useMemo(
    () => displayedSections.flatMap((section) => section.results),
    [displayedSections],
  );
  const optionIndexByKey = useMemo(
    () => new Map(flatResults.map((result, index) => [result.key, index] as const)),
    [flatResults],
  );
  const flatKeySignature = flatResults.map((result) => result.key).join("|");

  // The first result is highlighted whenever the results change, so Enter opens
  // it without an arrow key first (the usual command-palette behaviour). This is
  // derived, not set in an effect: an effect runs after the results are on
  // screen, and an Enter in between was ignored or used the old position.
  const resultsKey = `${trimmedQuery}\n${flatKeySignature}`;
  const activeIndex =
    flatResults.length === 0 ? -1 : selection?.resultsKey === resultsKey ? selection.index : 0;
  const selectIndex = (index: number) => setSelection({ resultsKey, index });

  useEffect(() => {
    if (activeIndex < 0 || !open) return;
    const option = document.getElementById(`quick-search-option-${activeIndex}`);
    option?.scrollIntoView?.({ block: "nearest" });
  }, [activeIndex, open]);

  const searching =
    trimmedQuery.length > 0 &&
    (!matchesDebounced ||
      (dataMode === "production" &&
        productionEnabled &&
        [
          clientsQuery,
          annualReturnsQuery,
          incorporationsQuery,
          corporateChangesQuery,
          documentsQuery,
        ].some((queryResult) => queryResult.isLoading || queryResult.isFetching)));
  const productionGroupError =
    dataMode === "production" &&
    matchesDebounced &&
    [
      clientsQuery,
      annualReturnsQuery,
      incorporationsQuery,
      corporateChangesQuery,
      documentsQuery,
    ].some((queryResult) => queryResult.isError);
  const partialFailure = productionGroupError && flatResults.length > 0;
  const empty =
    trimmedQuery.length > 0 &&
    matchesDebounced &&
    !searching &&
    !productionGroupError &&
    flatResults.length === 0;

  function openResult(result: QuickSearchResult) {
    if (sessionId) {
      const entry = recentEntryFromResult(result);
      if (entry) setRecents(rememberQuickSearchRecent(sessionId, entry));
    }
    onOpenChange(false);
    void navigate({ href: result.href });
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (flatResults.length === 0) return;
      selectIndex(Math.min(activeIndex + 1, flatResults.length - 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (flatResults.length === 0) return;
      selectIndex(Math.max(activeIndex - 1, 0));
      return;
    }
    if (event.key === "Enter") {
      const selected = flatResults[activeIndex];
      if (!selected) return;
      event.preventDefault();
      openResult(selected);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[min(760px,calc(100dvh-1.5rem))] w-[calc(100vw-1.5rem)] max-w-2xl gap-0 overflow-hidden p-0 sm:rounded-xl">
        <DialogTitle className="sr-only">快速搜尋</DialogTitle>
        <DialogDescription className="sr-only">
          搜尋公司、周年申報、公司註冊、公司變更、文件及頁面。使用上下方向鍵選擇，按 Enter 開啟。
        </DialogDescription>

        <div className="flex items-center gap-2 border-b border-border px-4 py-3 pr-12">
          <Search aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
          <Input
            ref={inputRef}
            autoFocus
            role="combobox"
            aria-label="搜尋公司、案件或文件"
            aria-expanded="true"
            aria-controls="quick-search-results"
            aria-autocomplete="list"
            aria-activedescendant={
              activeIndex >= 0 ? `quick-search-option-${activeIndex}` : undefined
            }
            className="h-11 min-w-0 flex-1 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0"
            maxLength={120}
            placeholder="搜尋公司名稱、CR/BR、案件或文件名稱…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleInputKeyDown}
          />
          {query ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="清除搜尋"
              className="h-11 w-11 shrink-0"
              onClick={() => {
                setQuery("");
                setSelection(null);
                inputRef.current?.focus();
              }}
            >
              <X aria-hidden="true" className="size-4" />
            </Button>
          ) : null}
        </div>

        {/* Status, alerts and the retry buttons sit beside the listbox, not in
            it: a listbox may only own options and groups of options, and a
            button inside one is unreachable for screen-reader users. */}
        <div className="max-h-[min(58dvh,520px)] min-h-[14rem] overflow-y-auto overscroll-contain px-2 py-2">
          {searching ? (
            <p
              role="status"
              className="flex items-center gap-2 px-3 py-3 text-sm text-muted-foreground"
            >
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              {flatResults.length > 0 ? "正在搜尋更多結果…" : "正在搜尋…"}
            </p>
          ) : null}

          {partialFailure ? (
            <p
              role="alert"
              className="mx-1 mb-2 rounded-md bg-status-yellow-soft px-3 py-2 text-xs text-status-yellow-text"
            >
              部分分類暫時未能搜尋；以下只顯示已載入的結果。
            </p>
          ) : null}

          {!trimmedQuery ? (
            <p className="px-3 pb-2 pt-1 text-xs text-muted-foreground">
              輸入公司名稱、CR/BR、案件或文件名稱，或使用上方快速前往。
            </p>
          ) : null}

          {displayedSections
            .filter((section) => section.errorMessage)
            .map((section) => (
              <div
                key={`error-${section.key}`}
                role="alert"
                className="mx-1 mb-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive"
              >
                <span>
                  {section.label}：<span>{section.errorMessage}</span>
                </span>
                {section.onRetry ? (
                  <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="min-h-11"
                    onClick={section.onRetry}
                  >
                    重試
                  </Button>
                ) : null}
              </div>
            ))}

          <div id="quick-search-results" role="listbox" aria-label="搜尋結果">
            {displayedSections
              .filter((section) => section.loading || section.results.length > 0)
              .map((section) => (
                <div
                  key={section.key}
                  role="group"
                  aria-labelledby={`quick-search-section-${section.key}`}
                  className="mb-2 last:mb-0"
                >
                  <div className="flex items-center justify-between gap-2 px-3 pb-1 pt-2">
                    <p
                      id={`quick-search-section-${section.key}`}
                      className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground"
                    >
                      {section.label}
                    </p>
                    {section.loading ? (
                      <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                        <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                        載入中
                      </span>
                    ) : section.results.length > 0 ? (
                      <span className="text-[11px] text-muted-foreground">
                        {section.results.length >= SEARCH_GROUP_LIMIT
                          ? `顯示前 ${SEARCH_GROUP_LIMIT} 項`
                          : `${section.results.length} 項`}
                      </span>
                    ) : null}
                  </div>
                  {section.results.map((result) => {
                    const index = optionIndexByKey.get(result.key) ?? 0;
                    return (
                      <ResultOption
                        key={result.key}
                        result={result}
                        index={index}
                        active={index === activeIndex}
                        onHover={selectIndex}
                        onSelect={openResult}
                      />
                    );
                  })}
                </div>
              ))}
          </div>

          {empty ? (
            <div className="px-3 py-8 text-center">
              <p className="text-sm font-medium text-foreground">找不到符合的結果</p>
              <p className="mt-1 text-sm text-muted-foreground">
                可嘗試公司名稱、CR/BR 號碼、案件名稱或文件名稱。
              </p>
            </div>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-2 text-[11px] text-muted-foreground">
          <span className="flex flex-wrap items-center gap-2">
            <span>↑↓ 選擇</span>
            <span>Enter 開啟</span>
            <span>Esc 關閉</span>
          </span>
          {dataMode === "demo" ? <span>示範資料 · 只在本機檢索</span> : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
