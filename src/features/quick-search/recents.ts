import type { QuickSearchKind, QuickSearchResult } from "./types";

export type QuickSearchRecentKind = Exclude<QuickSearchKind, "document">;
export type QuickSearchRecentEntry = {
  kind: QuickSearchRecentKind;
  id: string;
};

const KEY_PREFIX = "kossilon.quick-search.recents.v1:";
const MAX_RECENTS = 5;
const RECENT_KINDS = new Set<QuickSearchRecentKind>([
  "company",
  "annual-return",
  "incorporation",
  "corporate-change",
  "page",
]);

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function browserStorage(): StorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function isSafeId(id: string): boolean {
  return (
    id.trim().length > 0 &&
    id.length <= 512 &&
    [...id].every((character) => {
      const code = character.charCodeAt(0);
      return character !== "\\" && code >= 32 && code !== 127;
    })
  );
}

function isRecentKind(value: unknown): value is QuickSearchRecentKind {
  return typeof value === "string" && RECENT_KINDS.has(value as QuickSearchRecentKind);
}

function normalise(value: unknown): QuickSearchRecentEntry | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as { kind?: unknown; id?: unknown };
  if (!isRecentKind(candidate.kind) || typeof candidate.id !== "string") return null;
  const id = candidate.id.trim();
  if (!isSafeId(id)) return null;
  if (candidate.kind === "page" && (!id.startsWith("/") || id.startsWith("//"))) return null;
  return { kind: candidate.kind, id };
}

export function quickSearchRecentsKey(sessionId: string): string {
  return `${KEY_PREFIX}${encodeURIComponent(sessionId)}`;
}

export function readQuickSearchRecents(
  sessionId: string,
  storage: StorageLike | null = browserStorage(),
): QuickSearchRecentEntry[] {
  if (!storage || !sessionId) return [];
  try {
    const raw = storage.getItem(quickSearchRecentsKey(sessionId));
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const entries: QuickSearchRecentEntry[] = [];
    for (const value of parsed) {
      const entry = normalise(value);
      if (!entry) continue;
      const key = `${entry.kind}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push(entry);
      if (entries.length === MAX_RECENTS) break;
    }
    return entries;
  } catch {
    return [];
  }
}

export function rememberQuickSearchRecent(
  sessionId: string,
  entry: QuickSearchRecentEntry,
  storage: StorageLike | null = browserStorage(),
): QuickSearchRecentEntry[] {
  if (!storage || !sessionId) return [];
  const valid = normalise(entry);
  if (!valid) return readQuickSearchRecents(sessionId, storage);
  const current = readQuickSearchRecents(sessionId, storage);
  const next = [
    valid,
    ...current.filter((candidate) => candidate.kind !== valid.kind || candidate.id !== valid.id),
  ].slice(0, MAX_RECENTS);
  try {
    storage.setItem(quickSearchRecentsKey(sessionId), JSON.stringify(next));
  } catch {
    // Recent history is optional; search remains usable when storage is unavailable.
  }
  return next;
}

export function clearQuickSearchRecents(
  sessionId: string | null | undefined,
  storage: StorageLike | null = browserStorage(),
): void {
  if (!storage || !sessionId) return;
  try {
    storage.removeItem(quickSearchRecentsKey(sessionId));
  } catch {
    // Best effort only.
  }
}

export function recentEntryFromResult(result: QuickSearchResult): QuickSearchRecentEntry | null {
  if (result.kind === "document") return null;
  return { kind: result.kind, id: result.id };
}
