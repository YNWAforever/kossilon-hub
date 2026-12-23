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

/** Whether this file turns a collection's CIDs into characters, rather than codes into CIDs. */
export const isUnicodeTable = (name: string): boolean => /^Adobe-(\w+)-UCS2$/.test(name);

export type CMapGroup = { key: string; collection: Collection; unicodeCodes: boolean };

/** CMaps that decode alike: into the same collection, and whether from Unicode codes. */
export function cmapGroupOf(cmap: string): CMapGroup {
  const collection = collectionOf(cmap);
  // CMaps whose input codes are themselves the characters.
  const unicodeCodes = /^Uni.*-(UCS2|UTF16)-/.test(cmap);
  return { key: `${collection}:${unicodeCodes}`, collection, unicodeCodes };
}

/**
 * The UTF-16 CMap that stands in for a UCS-2 one. Writers such as reportlab put
 * four-byte characters through UCS-2 CMaps, which have no such codes, and pdf.js
 * then loses its place and garbles the rest of the string. The two agree on
 * two-byte codes, except that UCS-2's older glyphs turn a few characters into
 * others or into none (U+5553, common in Hong Kong names).
 */
const supersetOf = (filename: string): string =>
  filename.replace(/^(Uni(?:CNS|GB|JIS|KS))-UCS2-([HV]\.)/, "$1-UTF16-$2");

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
export function cmapSource(isEmptied: (name: string) => boolean = () => false) {
  const requested = new Set<string>();

  class BinaryDataFactory {
    async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
      const load = kind === "cMapUrl" ? CMAPS.get(supersetOf(filename)) : undefined;
      if (!load) throw new Error(`${kind} data is not bundled.`);
      const name = filename.replace(/\.bcmap$/, "");
      requested.add(name);
      if (isEmptied(name)) return new Uint8Array(EMPTY_CMAP);
      const dataUrl = await load();
      // A new array each time: pdf.js may take ownership of what it is handed.
      return Uint8Array.from(atob(dataUrl.slice(dataUrl.indexOf(",") + 1)), (character) =>
        character.charCodeAt(0),
      );
    }
  }

  return { BinaryDataFactory, requested: requested as ReadonlySet<string> };
}
