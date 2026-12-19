import { describe, expect, it } from "vitest";

import {
  clearQuickSearchRecents,
  quickSearchRecentsKey,
  readQuickSearchRecents,
  recentEntryFromResult,
  rememberQuickSearchRecent,
  type QuickSearchRecentEntry,
} from "./recents";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
    removeItem: (key: string) => void values.delete(key),
    values,
  };
}

describe("quick search recent items", () => {
  it("stores only route identifiers, deduplicates and caps at five per identity", () => {
    const storage = memoryStorage();
    rememberQuickSearchRecent("u-amy", { kind: "company", id: "client-1" }, storage);
    rememberQuickSearchRecent("u-amy", { kind: "annual-return", id: "case-1" }, storage);
    rememberQuickSearchRecent("u-amy", { kind: "company", id: "client-1" }, storage);
    for (let index = 0; index < 6; index += 1)
      rememberQuickSearchRecent("u-amy", { kind: "incorporation", id: `case-${index}` }, storage);

    expect(readQuickSearchRecents("u-amy", storage)).toHaveLength(5);
    expect(readQuickSearchRecents("u-amy", storage)[0]).toEqual({
      kind: "incorporation",
      id: "case-5",
    });
    const stored = JSON.parse(storage.values.get(quickSearchRecentsKey("u-amy"))!);
    expect(stored).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: expect.any(String), id: expect.any(String) }),
      ]),
    );
    for (const entry of stored) expect(Object.keys(entry).sort()).toEqual(["id", "kind"]);
    expect(JSON.stringify(stored)).not.toContain("Crestview");
  });

  it("scopes entries by session identity and clears only that identity", () => {
    const storage = memoryStorage();
    rememberQuickSearchRecent("u-amy", { kind: "company", id: "client-1" }, storage);
    rememberQuickSearchRecent("u-mei", { kind: "company", id: "client-2" }, storage);
    expect(readQuickSearchRecents("u-amy", storage)).toEqual([{ kind: "company", id: "client-1" }]);
    expect(readQuickSearchRecents("u-mei", storage)).toEqual([{ kind: "company", id: "client-2" }]);

    clearQuickSearchRecents("u-amy", storage);
    expect(readQuickSearchRecents("u-amy", storage)).toEqual([]);
    expect(readQuickSearchRecents("u-mei", storage)).toHaveLength(1);
  });

  it("drops malformed records, unsafe page paths and document entries", () => {
    const storage = memoryStorage();
    storage.setItem(
      quickSearchRecentsKey("u-amy"),
      JSON.stringify([
        { kind: "company", id: "client-1", title: "Should be dropped" },
        { kind: "page", id: "//evil.example" },
        { kind: "page", id: "/clients" },
        { kind: "document", id: "document-1" },
        { kind: "company", id: "" },
      ]),
    );
    expect(readQuickSearchRecents("u-amy", storage)).toEqual([
      { kind: "company", id: "client-1" },
      { kind: "page", id: "/clients" },
    ]);
    const stored = rememberQuickSearchRecent(
      "u-amy",
      { kind: "document", id: "document-1" } as unknown as QuickSearchRecentEntry,
      storage,
    );
    expect(stored).toEqual([
      { kind: "company", id: "client-1" },
      { kind: "page", id: "/clients" },
    ]);
  });

  it("builds recent entries from non-document results only", () => {
    expect(
      recentEntryFromResult({
        key: "company:client-1",
        kind: "company",
        id: "client-1",
        title: "Example Limited",
        href: "/clients/client-1",
      }),
    ).toEqual({ kind: "company", id: "client-1" });
    expect(
      recentEntryFromResult({
        key: "document:document-1",
        kind: "document",
        id: "document-1",
        title: "proof.pdf",
        href: "/documents?q=proof.pdf",
      }),
    ).toBeNull();
  });
});
