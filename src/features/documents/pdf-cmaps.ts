/**
 * pdf.js's predefined CMaps, carried inside the server bundle.
 *
 * A Chinese, Japanese or Korean PDF may name a CMap (`UniCNS-UCS2-H`) instead
 * of embedding one, and pdf.js then needs that file to turn codes into
 * characters. Its own ways of getting it are a URL or a path into
 * `node_modules`; reading an untrusted upload may use neither. So the build
 * inlines each file from the pinned `pdfjs-dist` as its own lazy chunk: about
 * 1.6 MB on disk in all, and a document loads only the CMaps it names.
 */
const CMAPS = new Map(
  Object.entries(
    import.meta.glob<string>("/node_modules/pdfjs-dist/cmaps/*.bcmap", {
      query: "?url&inline",
      import: "default",
    }),
  ).map(([path, load]) => [path.slice(path.lastIndexOf("/") + 1), load]),
);

type Collection = "CNS1" | "GB1" | "Japan1" | "Korea1";

/** Which Adobe character collection a predefined CMap's CIDs belong to. */
export function collectionOf(cmap: string): Collection {
  if (/^(UniCNS|CNS|ETen|ETHK|HK|B5|Adobe-CNS1)/.test(cmap)) return "CNS1";
  if (/^(UniGB|GB|Adobe-GB1)/.test(cmap)) return "GB1";
  if (/^(UniKS|KSC|Adobe-Korea1)/.test(cmap)) return "Korea1";
  return "Japan1";
}

const UNICODE_TABLE = /^Adobe-(\w+)-UCS2$/;
/** CMaps whose input codes are themselves the characters. */
const UNICODE_CODES = /^Uni.*-(UCS2|UTF16)-/;
/** A valid binary CMap with a header and no entries. */
const EMPTY_CMAP = [0];

export type CMapSource = ReturnType<typeof cmapSource>;

/**
 * CMaps for one opened document: the `BinaryDataFactory` pdf.js asks, answering
 * from the bundle or not at all, and a record of what it asked for.
 *
 * The map is the allowlist: a file name derived from the document only ever
 * selects an entry, never a path. Standard fonts and image decoders are
 * refused, as they were when no URL was configured for them.
 */
export function cmapSource(emptyTables: ReadonlySet<Collection> = new Set()) {
  const requested = new Set<string>();

  class BinaryDataFactory {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      const load = kind === "cMapUrl" ? CMAPS.get(filename) : undefined;
      if (!load) throw new Error(`${kind} data is not bundled.`);
      const name = filename.replace(/\.bcmap$/, "");
      requested.add(name);
      if (UNICODE_TABLE.test(name) && emptyTables.has(collectionOf(name)))
        return new Uint8Array(EMPTY_CMAP);
      const dataUrl = await load();
      // A new array each time: pdf.js may take ownership of what it is handed.
      return Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (character) =>
        character.charCodeAt(0),
      );
    }
  }

  return { BinaryDataFactory, disagreement: () => disagreementIn(requested) };
}

/**
 * Whether a font's CMap and its declared collection disagree, judged from what
 * pdf.js asked for: it turns codes into CIDs with the CMap, then CIDs into
 * characters with the declared collection's table. reportlab's MSung-Light
 * pairs a GB1 CMap with CNS1, and the result is wrong but plausible Chinese.
 *
 * `tables` are the ones to empty on a second read: pdf.js then falls back to
 * the code itself, which is the character when every CMap takes Unicode codes.
 * `null` means that is not safe -- some code is not Unicode, or a sound font
 * uses the same CMap and nothing here tells the two apart.
 */
function disagreementIn(
  requested: ReadonlySet<string>,
): { tables: ReadonlySet<Collection> | null } | undefined {
  const names = [...requested];
  const cmaps = names.filter((name) => !UNICODE_TABLE.test(name));
  const cmapCollections = new Set(cmaps.map(collectionOf));
  const tables = new Set(names.filter((name) => UNICODE_TABLE.test(name)).map(collectionOf));
  const orphans = new Set([...tables].filter((table) => !cmapCollections.has(table)));
  // No CMap at all is an Identity font, whose codes are the collection's CIDs.
  if (cmaps.length === 0 || orphans.size === 0) return undefined;
  const recoverable =
    cmaps.every((name) => UNICODE_CODES.test(name)) && orphans.size === tables.size;
  return { tables: recoverable ? orphans : null };
}
