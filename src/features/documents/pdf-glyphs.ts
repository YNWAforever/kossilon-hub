import { cmapGroupOf, collectionOf, isUnicodeTable, type CMapGroup } from "./pdf-cmaps";

/**
 * Judges text by the glyphs pdf.js drew: the second look at a document whose
 * text alone does not show whether it was decoded correctly. `text-extraction`
 * does the reading; nothing here touches pdf.js.
 */

export type PageGlyphs = {
  /** What each font on the page shows, in order, by the font's id in this document. */
  fonts: Map<string, string>;
  /** Whether a font that failed to load was asked to show text. */
  undecodable: boolean;
  /** For a character pdf.js kept only the second half of, what the whole could be. */
  halves: Map<string, Set<string>>;
};

/** Reads the glyphs of these pages with some character tables or CMaps emptied. */
export type GlyphReader = (
  pageNumbers: number[],
  isEmptied: (name: string) => boolean,
) => Promise<PageGlyphs[]>;

/** The character a four-byte UTF-16 code stands for. */
export function wholeCharacter(code: number): string | undefined {
  const [high, low] = [code >>> 16, code & 0xffff];
  return high >= 0xd800 && high < 0xdc00 && low >= 0xdc00 && low < 0xe000
    ? String.fromCharCode(high, low)
    : undefined;
}

const HALF_CHARACTER = /\p{Surrogate}/gu;

export const hasHalves = (text: string): boolean => /\p{Surrogate}/u.test(text);

/** Puts back characters pdf.js halved. One it cannot identify becomes U+FFFD. */
export function restoreHalves(text: string, halves: PageGlyphs["halves"] | undefined): string {
  return text.replace(HALF_CHARACTER, (half) => {
    const candidates = [...(halves?.get(half) ?? [])];
    return candidates.length === 1 ? candidates[0] : "\uFFFD";
  });
}

/**
 * Settles which pages were decoded with the wrong character table.
 *
 * pdf.js turns codes into CIDs with a font's CMap, then CIDs into characters
 * with the table of the collection the font declares. reportlab's MSung-Light
 * pairs a GB1 CMap with CNS1, and the result is wrong but plausible Chinese.
 * pdf.js does not say which font uses what, so this finds out: with one table
 * or CMap emptied, the fonts whose characters change are the ones that use it.
 *
 * Emptying a disagreeing font's table makes pdf.js fall back to the code, which
 * is the character when the CMap takes Unicode codes. `emptied` are the tables
 * to do that with, and `pages` says for each page which reading is right.
 * `undefined` means no font disagrees with itself.
 */
export async function settleDisagreement(
  requested: ReadonlySet<string>,
  pageCount: number,
  readGlyphs: GlyphReader,
): Promise<
  | { isEmptied: (name: string) => boolean; pages: ("as-read" | "emptied" | "withheld")[] }
  | undefined
> {
  const names = [...requested];
  // A font that disagrees with itself always asks for two collections.
  if (new Set(names.map(collectionOf)).size < 2) return undefined;

  const pageNumbers = Array.from({ length: pageCount }, (_, index) => index + 1);
  const read = (isEmptied: (name: string) => boolean) => readGlyphs(pageNumbers, isEmptied);
  const sound = await read(() => false);
  const fontsUsing = async (isEmptied: (name: string) => boolean) => {
    const probe = await read(isEmptied);
    const changed = new Set<string>();
    for (const [index, page] of sound.entries())
      for (const [font, text] of page.fonts)
        if (probe[index]?.fonts.get(font) !== text) changed.add(font);
    return changed;
  };

  const tableOf = new Map<string, string>();
  const cmapOf = new Map<string, CMapGroup>();
  for (const table of names.filter(isUnicodeTable))
    for (const font of await fontsUsing((name) => name === table)) tableOf.set(font, table);
  const groups = new Map(
    names.filter((name) => !isUnicodeTable(name)).map((name) => [cmapGroupOf(name).key, name]),
  );
  for (const [key, name] of groups)
    for (const font of await fontsUsing(
      (other) => !isUnicodeTable(other) && cmapGroupOf(other).key === key,
    ))
      cmapOf.set(font, cmapGroupOf(name));

  const disagrees = (font: string) => {
    const [table, cmap] = [tableOf.get(font), cmapOf.get(font)];
    return table !== undefined && cmap !== undefined && collectionOf(table) !== cmap.collection;
  };
  const emptied = new Set([...tableOf].filter(([font]) => disagrees(font)).map(([, t]) => t));
  /** Whether a font still reads correctly once those tables are empty. */
  const survives = (font: string) =>
    !emptied.has(tableOf.get(font) ?? "") || cmapOf.get(font)?.unicodeCodes === true;

  const pages = pageNumbers.map((_, index) => {
    // Past the operator limit nothing is known, and wrong text is worse than none.
    if (!sound[index]) return "withheld" as const;
    const fonts = [...sound[index].fonts.keys()];
    if (!fonts.some(disagrees)) return "as-read" as const;
    return fonts.every(survives) ? ("emptied" as const) : ("withheld" as const);
  });
  if (pages.every((page) => page === "as-read")) return undefined;
  return { isEmptied: (name) => emptied.has(name), pages };
}
