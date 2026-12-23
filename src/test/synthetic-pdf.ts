/**
 * Tiny synthetic PDFs for extraction tests.
 *
 * Built in code rather than committed as binaries so every fixture is reviewable
 * text, and so no client document can ever end up in the repository posing as
 * a fixture. Objects are numbered from 1 in array order; the xref offsets are
 * computed, so the files are well-formed rather than merely tolerated.
 */

function buildPdf(objects: string[], options: { encrypt?: boolean } = {}): ArrayBuffer {
  const all = [...objects];
  let trailerExtra = "";
  if (options.encrypt) {
    // Standard security handler with an O/U pair that matches no password, so
    // the empty user password fails and pdf.js raises PasswordException.
    all.push(
      `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -4 /O <${"11".repeat(32)}> /U <${"22".repeat(32)}> >>`,
    );
    trailerExtra = ` /Encrypt ${all.length} 0 R /ID [<${"33".repeat(16)}> <${"33".repeat(16)}>]`;
  }

  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  all.forEach((body, index) => {
    offsets.push(out.length);
    out += `${index + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) out += `${String(offset).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R${trailerExtra} >>\nstartxref\n${xref}\n%%EOF\n`;
  // Every character written above is ASCII, so string offsets are byte offsets.
  return new TextEncoder().encode(out).buffer as ArrayBuffer;
}

const stream = (content: string) =>
  `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;

/** Layout: 1 catalog, 2 page tree, then (page, contents) pairs, then fonts. */
function document(
  pages: string[],
  fonts: (firstFontObject: number) => string[],
  resources: (firstFontObject: number) => string,
): string[] {
  const firstFont = 3 + pages.length * 2;
  const kids = pages.map((_, index) => `${3 + index * 2} 0 R`).join(" ");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`,
  ];
  for (const content of pages) {
    const self = objects.length + 1;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${self + 1} 0 R /Resources << ${resources(firstFont)} >> >>`,
    );
    objects.push(stream(content));
  }
  return [...objects, ...fonts(firstFont)];
}

const helvetica = () => ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
const fontResource = (font: number) => `/Font << /F1 ${font} 0 R >>`;
const line = (text: string) => `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;

export const ENGLISH_PHRASE = "Kossilon synthetic fixture annual return 2026";
export const CHINESE_PHRASE = "周年申報表測試";

export function englishPdf(text: string = ENGLISH_PHRASE): ArrayBuffer {
  return buildPdf(document([line(text)], helvetica, fontResource));
}

/**
 * One line of `length` characters at a 0.001pt font size. pdf.js drops glyphs
 * positioned outside the page, so a long line at 12pt would lose everything
 * past the right edge; at this size the whole string stays on the page.
 */
export function longTextPdf(length: number): ArrayBuffer {
  return buildPdf(
    document([`BT /F1 0.001 Tf 1 720 Td (${"A".repeat(length)}) Tj ET`], helvetica, fontResource),
  );
}

export function twoLongPagesPdf(lengthPerPage: number): ArrayBuffer {
  return buildPdf(
    document(
      Array.from(
        { length: 2 },
        () => `BT /F1 0.001 Tf 1 720 Td (${"A".repeat(lengthPerPage)}) Tj ET`,
      ),
      helvetica,
      fontResource,
    ),
  );
}

export function threePagePdf(): ArrayBuffer {
  return buildPdf(
    document([line("Page one"), line("Page two"), line("Page three")], helvetica, fontResource),
  );
}

/** `count` pages, each one short line reading "Page <n>". */
export function manyPagePdf(count: number): ArrayBuffer {
  return buildPdf(
    document(
      Array.from({ length: count }, (_, index) => line(`Page ${index + 1}`)),
      helvetica,
      fontResource,
    ),
  );
}

export const SECOND_PAGE_MARKER = "Second page marker";

/**
 * Page 1 is one line of `length` characters (see `longTextPdf`); page 2 reads
 * `SECOND_PAGE_MARKER`. For proving the extractor stops before page 2.
 */
export function longFirstPagePdf(length: number, unit = "A"): ArrayBuffer {
  const body = unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
  return buildPdf(
    document(
      [`BT /F1 0.001 Tf 1 720 Td (${body}) Tj ET`, line(SECOND_PAGE_MARKER)],
      helvetica,
      fontResource,
    ),
  );
}

/** One page with a filled rectangle and no text operators: what a scan looks like. */
export function imageOnlyPdf(): ArrayBuffer {
  return buildPdf(
    document(
      ["q 0 0 1 rg 72 600 100 100 re f Q"],
      () => [],
      () => "",
    ),
  );
}

export function encryptedPdf(): ArrayBuffer {
  return buildPdf(document([line("secret")], helvetica, fontResource), { encrypt: true });
}

/** The first 200 bytes of a valid PDF: header present, everything else gone. */
export function truncatedPdf(): ArrayBuffer {
  return englishPdf().slice(0, 200);
}

/**
 * Traditional Chinese through a Type0 / Identity-H font with a ToUnicode map.
 *
 * No glyph program is embedded: extraction needs only the map, and this is the
 * shape system-generated Chinese PDFs take. It proves the text comes back as
 * characters rather than as CIDs.
 */
export function chinesePdf(): ArrayBuffer {
  const codePoints = [...CHINESE_PHRASE].map((character) =>
    character.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0"),
  );
  const cid = (index: number) => (index + 1).toString(16).toUpperCase().padStart(4, "0");
  const bfchar = codePoints.map((codePoint, index) => `<${cid(index)}> <${codePoint}>`).join("\n");
  const cmap =
    "/CIDInit /ProcSet findresource begin 12 dict begin begincmap " +
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def " +
    "/CMapName /Adobe-Identity-UCS def /CMapType 2 def " +
    "1 begincodespacerange <0000> <FFFF> endcodespacerange\n" +
    `${codePoints.length} beginbfchar\n${bfchar}\nendbfchar\n` +
    "endcmap CMapName currentdict /CMap defineresource pop end end";
  const content = `BT /F1 12 Tf 72 720 Td <${codePoints.map((_, index) => cid(index)).join("")}> Tj ET`;
  const fonts = (font: number) => [
    `<< /Type /Font /Subtype /Type0 /BaseFont /KossilonCJK /Encoding /Identity-H /DescendantFonts [${font + 1} 0 R] /ToUnicode ${font + 2} 0 R >>`,
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /KossilonCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 1000 /CIDToGIDMap /Identity >>",
    stream(cmap),
  ];
  return buildPdf(document([content], fonts, fontResource));
}

const utf16Hex = (text: string) =>
  Array.from({ length: text.length }, (_, index) =>
    text.charCodeAt(index).toString(16).toUpperCase().padStart(4, "0"),
  ).join("");

/** A ToUnicode map saying that every code is itself the character. */
const UNICODE_CODES_MAP =
  "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /KossilonUnicode def " +
  "1 begincodespacerange <0000> <FFFF> endcodespacerange " +
  "1 beginbfrange <4E00> <9FFF> <4E00> endbfrange endcmap end end";

/** A font that names a CMap instead of carrying one: no glyphs and, unless asked, no ToUnicode map. */
const namedCMapFont =
  (cmap: string, ordering: string, toUnicode = false) =>
  (font: number) => [
    `<< /Type /Font /Subtype /Type0 /BaseFont /KossilonCJK /Encoding /${cmap} /DescendantFonts [${font + 1} 0 R]${toUnicode ? ` /ToUnicode ${font + 3} 0 R` : ""} >>`,
    `<< /Type /Font /Subtype /CIDFontType0 /BaseFont /KossilonCJK /CIDSystemInfo << /Registry (Adobe) /Ordering (${ordering}) /Supplement 0 >> /DW 1000 /FontDescriptor ${font + 2} 0 R >>`,
    "<< /Type /FontDescriptor /FontName /KossilonCJK /Flags 4 /FontBBox [-200 -200 1200 1200] /ItalicAngle 0 /Ascent 1000 /Descent -200 /StemV 80 >>",
    stream(UNICODE_CODES_MAP),
  ];
const OBJECTS_PER_FONT = 4;

const hexLine = (hex: string) => `BT /F1 12 Tf 72 720 Td <${hex}> Tj ET`;

export type CjkFont = {
  cmap: string;
  ordering: "CNS1" | "GB1" | "Japan1" | "Korea1";
  text: string;
  /** The raw string in the CMap's own encoding, when that is not UTF-16. */
  codes?: string;
  /** Carry a ToUnicode map as well, so pdf.js needs no table for this font. */
  toUnicode?: true;
};

/**
 * CJK text through predefined CMaps such as `UniCNS-UCS2-H`. Each inner list is
 * one page, with one line per font; a string is a line of Helvetica.
 * This is the shape reportlab's `UnicodeCIDFont` and PyMuPDF's built-in CJK
 * fonts write. `ordering` is stated separately from `cmap` because real files
 * contradict themselves: reportlab's MSung-Light pairs a GB1 CMap with CNS1.
 */
export function cjkPagesPdf(...pages: (CjkFont | string)[][]): ArrayBuffer {
  const cjkFonts = pages.flat().filter((entry) => typeof entry !== "string");
  const nameOf = (entry: CjkFont | string) =>
    typeof entry === "string" ? "/F0" : `/F${cjkFonts.indexOf(entry) + 1}`;
  return buildPdf(
    document(
      pages.map((page) =>
        page
          .map((entry, index) =>
            (typeof entry === "string" ? line(entry) : hexLine(entry.codes ?? utf16Hex(entry.text)))
              .replace("/F1", nameOf(entry))
              .replace("720 Td", `${720 - index * 20} Td`),
          )
          .join("\n"),
      ),
      (first) => [
        ...helvetica(),
        ...cjkFonts.flatMap((font, index) =>
          namedCMapFont(
            font.cmap,
            font.ordering,
            font.toUnicode,
          )(first + 1 + index * OBJECTS_PER_FONT),
        ),
      ],
      (first) =>
        `/Font << /F0 ${first} 0 R ${cjkFonts.map((_, index) => `/F${index + 1} ${first + 1 + index * OBJECTS_PER_FONT} 0 R`).join(" ")} >>`,
    ),
  );
}

/** `cjkPagesPdf` with one font on each page. */
export const predefinedCMapPdf = (...cjkFonts: CjkFont[]): ArrayBuffer =>
  cjkPagesPdf(...cjkFonts.map((font) => [font]));

/** `pages` pages of vector drawing, `lines` strokes on each, and no text. */
export function drawingPdf(pages: number, lines: number): ArrayBuffer {
  return buildPdf(
    document(
      Array.from({ length: pages }, () => "0 0 m 9 9 l S\n".repeat(lines)),
      () => [],
      () => "",
    ),
  );
}

/** Shows text in a font naming a CMap that does not exist, so nothing can decode it. */
export function undecodableFontPdf(): ArrayBuffer {
  return buildPdf(
    document(
      [hexLine(utf16Hex(CHINESE_PHRASE))],
      namedCMapFont("Kossilon-Unknown-H", "CNS1"),
      fontResource,
    ),
  );
}

/** Page 1 is readable English; page 2 is `undecodableFontPdf`'s page. */
export function partlyUndecodablePdf(): ArrayBuffer {
  return buildPdf(
    document(
      [line(ENGLISH_PHRASE), hexLine(utf16Hex(CHINESE_PHRASE)).replace("/F1", "/F2")],
      (font) => [...helvetica(), ...namedCMapFont("Kossilon-Unknown-H", "CNS1")(font + 1)],
      (font) => `/Font << /F1 ${font} 0 R /F2 ${font + 1} 0 R >>`,
    ),
  );
}

/** One page holding a real (one-pixel) image and no text: a scan with its picture. */
export function scannedImagePdf(): ArrayBuffer {
  return buildPdf(
    document(
      ["q 595 0 0 842 0 0 cm /Im1 Do Q"],
      () => [
        "<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\nA\nendstream",
      ],
      (image) => `/XObject << /Im1 ${image} 0 R >>`,
    ),
  );
}

/** Real PNG magic followed by filler: sniffed as an image, never parsed. */
export function pngBytes(): ArrayBuffer {
  return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).buffer;
}
