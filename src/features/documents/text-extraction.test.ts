import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHINESE_PHRASE,
  ENGLISH_PHRASE,
  SECOND_PAGE_MARKER,
  chinesePdf,
  encryptedPdf,
  englishPdf,
  imageOnlyPdf,
  longFirstPagePdf,
  longTextPdf,
  twoLongPagesPdf,
  manyPagePdf,
  partlyUndecodablePdf,
  pngBytes,
  predefinedCMapPdf,
  scannedImagePdf,
  threePagePdf,
  truncatedPdf,
  undecodableFontPdf,
} from "@/test/synthetic-pdf";
import {
  MAX_EXTRACTED_CHARS,
  MAX_EXTRACTED_PAGES,
  cleanExtractedText,
  extractPdfText,
  extractVersionedEvidence,
} from "./text-extraction";

/**
 * The real unpdf, with every document proxy's `getPage` recorded. Nothing is
 * faked: the proxy is pdf.js's own, so the page numbers here are the pages the
 * extractor actually asked pdf.js to parse.
 */
const pagesRead = vi.hoisted(() => [] as number[]);
const optionsPassed = vi.hoisted(() => [] as unknown[]);
vi.mock("unpdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("unpdf")>();
  return {
    ...actual,
    getDocumentProxy: async (...args: Parameters<typeof actual.getDocumentProxy>) => {
      optionsPassed.push(args[1]);
      const pdf = await actual.getDocumentProxy(...args);
      const getPage = pdf.getPage.bind(pdf);
      pdf.getPage = (pageNumber: number) => {
        pagesRead.push(pageNumber);
        return getPage(pageNumber);
      };
      return pdf;
    },
  };
});

const cnsPdf = () =>
  predefinedCMapPdf({ cmap: "UniCNS-UCS2-H", ordering: "CNS1", text: CHINESE_PHRASE });

afterEach(() => {
  vi.restoreAllMocks();
  pagesRead.length = 0;
  optionsPassed.length = 0;
});

describe("extractPdfText", () => {
  it("checks the bound SHA before reading any PDF page", async () => {
    await expect(
      extractVersionedEvidence({
        documentVersionId: "11111111-1111-4111-8111-111111111111",
        sha256: "a".repeat(64),
        body: englishPdf(),
        contentType: "application/pdf",
      }),
    ).rejects.toThrow(/checksum/);
    expect(pagesRead).toEqual([]);
  });
  it("bounds the sum of page evidence, not each page separately", async () => {
    const result = await extractPdfText({
      body: twoLongPagesPdf(120_000),
      contentType: "application/pdf",
      includePages: true,
    });
    expect(result.method).toBe("text-layer");
    if (result.method !== "text-layer") throw new Error("expected synthetic text");
    expect(result.pages!.reduce((sum, page) => sum + page.text.length, 0)).toBeLessThanOrEqual(
      MAX_EXTRACTED_CHARS,
    );
  });
  it("reads the text layer and page count of a digital PDF", async () => {
    const result = await extractPdfText({ body: englishPdf(), contentType: "application/pdf" });

    expect(result).toEqual({
      method: "text-layer",
      text: ENGLISH_PHRASE,
      pageCount: 1,
      truncated: false,
    });
  });

  /**
   * The reason for choosing unpdf over a hand-written parser. Without the
   * ToUnicode map applied, this comes back as CIDs or mojibake, and wrong text
   * presented as extracted text is worse than none.
   */
  it("returns Traditional Chinese as characters, verbatim", async () => {
    const result = await extractPdfText({ body: chinesePdf(), contentType: "application/pdf" });

    expect(result.method).toBe("text-layer");
    if (result.method !== "text-layer") return;
    expect(result.text).toBe(CHINESE_PHRASE);
  });

  /**
   * Fonts that name a predefined CMap and embed no map of their own. These used
   * to come back as "no text layer", which is a claim that the file is a scan.
   */
  it.each([
    { cmap: "UniCNS-UCS2-H", ordering: "CNS1", text: CHINESE_PHRASE },
    { cmap: "UniCNS-UTF16-H", ordering: "CNS1", text: CHINESE_PHRASE },
    { cmap: "UniGB-UCS2-H", ordering: "GB1", text: "年度申报表测试" },
    { cmap: "UniGB-UTF16-H", ordering: "GB1", text: "年度申报表测试" },
    { cmap: "UniJIS-UCS2-H", ordering: "Japan1", text: "年次報告書テスト" },
    { cmap: "UniJIS-UTF16-H", ordering: "Japan1", text: "年次報告書テスト" },
    { cmap: "UniKS-UCS2-H", ordering: "Korea1", text: "연차보고서" },
    // Big5, and a CMap that is itself defined on top of another one.
    { cmap: "ETenms-B5-H", ordering: "CNS1", text: "中文", codes: "A4A4A4E5" },
  ] as const)("reads text shown through the predefined CMap $cmap", async (font) => {
    const result = await extractPdfText({
      body: predefinedCMapPdf(font),
      contentType: "application/pdf",
    });

    expect(result).toEqual({
      method: "text-layer",
      text: font.text,
      pageCount: 1,
      truncated: false,
    });
  });

  /**
   * reportlab's MSung-Light: a GB1 CMap in a font that declares CNS1. Following
   * both to the letter gives other, plausible Chinese characters. The codes are
   * UCS-2, so they already are the text.
   */
  it("reads Unicode codes as they are when a font's CMap and collection disagree", async () => {
    const result = await extractPdfText({
      body: predefinedCMapPdf({ cmap: "UniGB-UCS2-H", ordering: "CNS1", text: CHINESE_PHRASE }),
      contentType: "application/pdf",
    });

    expect(result).toEqual({
      method: "text-layer",
      text: CHINESE_PHRASE,
      pageCount: 1,
      truncated: false,
    });
  });

  it.each([
    [
      "the codes are not Unicode",
      [{ cmap: "GBK-EUC-H", ordering: "CNS1", text: "", codes: "D6D0CEC4" }],
    ],
    [
      "a sound font shares the CMap",
      [
        { cmap: "UniGB-UCS2-H", ordering: "GB1", text: "年度申报表测试" },
        { cmap: "UniGB-UCS2-H", ordering: "CNS1", text: CHINESE_PHRASE },
      ],
    ],
  ] as const)("withholds the text of a disagreeing font when %s", async (_, fonts) => {
    const result = await extractPdfText({
      body: predefinedCMapPdf(...fonts),
      contentType: "application/pdf",
    });

    expect(result).toEqual({ method: "none", pageCount: fonts.length, undecodableText: true });
  });

  it("reads fonts of different collections side by side", async () => {
    const result = await extractPdfText({
      body: predefinedCMapPdf(
        { cmap: "UniGB-UCS2-H", ordering: "GB1", text: "年度申报表测试" },
        { cmap: "UniCNS-UCS2-H", ordering: "CNS1", text: CHINESE_PHRASE },
      ),
      contentType: "application/pdf",
    });

    expect(result).toEqual({
      method: "text-layer",
      text: `年度申报表测试\n${CHINESE_PHRASE}`,
      pageCount: 2,
      truncated: false,
    });
  });

  /** Text is on the page; only its font defeats us. Not the same as a scan. */
  it("says so when a page's text is in a font it cannot decode", async () => {
    const result = await extractPdfText({
      body: undecodableFontPdf(),
      contentType: "application/pdf",
    });

    expect(result).toEqual({ method: "none", pageCount: 1, undecodableText: true });
  });

  it("does not present a partly decoded document as complete", async () => {
    const result = await extractPdfText({
      body: partlyUndecodablePdf(),
      contentType: "application/pdf",
    });

    expect(result).toEqual({
      method: "text-layer",
      text: ENGLISH_PHRASE,
      pageCount: 2,
      truncated: false,
      undecodableText: true,
    });
  });

  it("still reports a page holding only an image as having no text", async () => {
    const result = await extractPdfText({
      body: scannedImagePdf(),
      contentType: "application/pdf",
    });

    expect(result).toEqual({ method: "none", pageCount: 1 });
  });

  it.each([
    ["no page", undecodableFontPdf, "manual"],
    ["only some pages", partlyUndecodablePdf, "text-layer"],
  ] as const)(
    "gives undecodable text as the evidence gap when %s decoded",
    async (_, pdf, method) => {
      const body = pdf();
      const evidence = await extractVersionedEvidence({
        documentVersionId: "11111111-1111-4111-8111-111111111111",
        sha256: createHash("sha256").update(new Uint8Array(body)).digest("hex"),
        body,
        contentType: "application/pdf",
      });

      expect(evidence).toMatchObject({ method, unknownReason: "undecodable-text" });
    },
  );

  it("counts every page", async () => {
    const result = await extractPdfText({ body: threePagePdf(), contentType: "application/pdf" });

    expect(result).toMatchObject({ method: "text-layer", pageCount: 3 });
  });

  /**
   * A scan. `none` with a real page count -- not `unreadable`, because the file
   * opened fine, and not an empty `text-layer`, which would claim text was found.
   */
  it("reports no text layer for a PDF that has none", async () => {
    const result = await extractPdfText({ body: imageOnlyPdf(), contentType: "application/pdf" });

    expect(result).toEqual({ method: "none", pageCount: 1 });
  });

  it("reports an encrypted PDF as unreadable by class, never by message", async () => {
    const result = await extractPdfText({ body: encryptedPdf(), contentType: "application/pdf" });

    expect(result).toEqual({ method: "unreadable", errorClass: "PasswordException" });
  });

  it("reports a truncated PDF as unreadable rather than throwing", async () => {
    const result = await extractPdfText({ body: truncatedPdf(), contentType: "application/pdf" });

    expect(result).toEqual({ method: "unreadable", errorClass: "InvalidPDFException" });
  });

  /**
   * Sniffed from the bytes, not the declared type. An image declared as a PDF
   * is still an image, and a PDF declared as an image is still read.
   */
  it("does not parse an image, whatever it was declared as", async () => {
    const result = await extractPdfText({ body: pngBytes(), contentType: "application/pdf" });

    expect(result).toEqual({ method: "none", pageCount: null });
  });

  it("reads a PDF even when the upload declared something else", async () => {
    const result = await extractPdfText({ body: englishPdf(), contentType: "image/png" });

    expect(result.method).toBe("text-layer");
  });

  it("cuts text at the limit and says so", async () => {
    const result = await extractPdfText({
      body: longTextPdf(MAX_EXTRACTED_CHARS + 50),
      contentType: "application/pdf",
    });

    expect(result.method).toBe("text-layer");
    if (result.method !== "text-layer") return;
    expect(result.text).toHaveLength(MAX_EXTRACTED_CHARS);
    expect(result.truncated).toBe(true);
  });

  /**
   * The limit bounds work, not just storage: once page 1 alone passes it, no
   * later page is parsed, yet the page count is still the document's own.
   */
  it("stops reading pages once the text limit is passed", async () => {
    const result = await extractPdfText({
      body: longFirstPagePdf(MAX_EXTRACTED_CHARS + 50),
      contentType: "application/pdf",
    });

    expect(result).toMatchObject({ method: "text-layer", pageCount: 2, truncated: true });
    if (result.method !== "text-layer") return;
    expect(result.text).toHaveLength(MAX_EXTRACTED_CHARS);
    expect(result.text).not.toContain(SECOND_PAGE_MARKER);
    expect(pagesRead).toEqual([1]);
  });

  /**
   * Stopping early is itself truncation. What was read back can fit within the
   * limit, and a result that skipped pages must not then claim to be complete.
   */
  it("reports truncation when it stopped early, even if the text fits", async () => {
    // Exactly at the limit: the joining newline counted per page trips the
    // early stop, yet the cleaned text is not longer than the limit.
    const result = await extractPdfText({
      body: longFirstPagePdf(MAX_EXTRACTED_CHARS),
      contentType: "application/pdf",
    });

    expect(pagesRead).toEqual([1]);
    expect(result).toMatchObject({ method: "text-layer", pageCount: 2, truncated: true });
  });

  it("reads every page, one at a time, when the limit is not reached", async () => {
    await extractPdfText({ body: threePagePdf(), contentType: "application/pdf" });

    expect(pagesRead).toEqual([1, 2, 3]);
  });

  /** A hostile page count is refused before any page is parsed. */
  it("refuses a PDF with more than MAX_EXTRACTED_PAGES pages without parsing a page", async () => {
    const result = await extractPdfText({
      body: manyPagePdf(MAX_EXTRACTED_PAGES + 1),
      contentType: "application/pdf",
    });

    expect(result).toEqual({ method: "unreadable", errorClass: "too-many-pages" });
    expect(pagesRead).toEqual([]);
  });

  it("still reads a PDF of exactly MAX_EXTRACTED_PAGES pages", async () => {
    const result = await extractPdfText({
      body: manyPagePdf(MAX_EXTRACTED_PAGES),
      contentType: "application/pdf",
    });

    expect(result).toMatchObject({
      method: "text-layer",
      pageCount: MAX_EXTRACTED_PAGES,
      truncated: false,
    });
    if (result.method !== "text-layer") return;
    expect(result.text).toContain(`Page ${MAX_EXTRACTED_PAGES}`);
  });

  /**
   * Postgres `text` refuses NUL. A PDF can carry one in its text layer, and
   * letting it through would turn a readable document into a failed write and a
   * retry loop.
   */
  it("strips NUL characters, which Postgres text cannot store", async () => {
    const result = await extractPdfText({
      body: englishPdf("before\\000after"),
      contentType: "application/pdf",
    });

    expect(result.method).toBe("text-layer");
    if (result.method !== "text-layer") return;
    expect(result.text).not.toContain("\u0000");
    expect(result.text).toContain("before");
    expect(result.text).toContain("after");
  });

  /**
   * The PDF route cannot prove this: pdf.js maps `\000` in a simple font to a
   * space before the text reaches us. The sanitize step is tested directly.
   */
  it("removes every NUL from extracted text", () => {
    expect(cleanExtractedText("  a\u0000b\u0000\u0000c  ")).toBe("abc");
  });

  /**
   * unpdf defaults `standardFontDataUrl` / `cMapUrl` to local files in Node; in
   * a Worker the same URLs would be fetched. pdf.js logs the URL it failed to
   * load, so no such log line means no URL was configured.
   */
  it("configures no font or CMap data URL", async () => {
    const log = vi.spyOn(console, "log");
    const warn = vi.spyOn(console, "warn");

    await extractPdfText({ body: englishPdf(), contentType: "application/pdf" });
    await extractPdfText({ body: chinesePdf(), contentType: "application/pdf" });
    await extractPdfText({ body: cnsPdf(), contentType: "application/pdf" });

    const urls = [...log.mock.calls, ...warn.mock.calls]
      .flat()
      .map(String)
      .filter((line) => /standard_fonts|cmaps|file:\/\//.test(line));
    expect(urls).toEqual([]);
  });

  /**
   * Reading text never decodes an image, so a decoder URL would leave no log
   * line for the test above. The override itself is what keeps it unset.
   */
  it("overrides every resource URL unpdf fills in by default", async () => {
    await extractPdfText({ body: englishPdf(), contentType: "application/pdf" });

    expect(optionsPassed).toHaveLength(1);
    for (const key of ["standardFontDataUrl", "cMapUrl", "wasmUrl"]) {
      expect(optionsPassed[0]).toHaveProperty(key, undefined);
    }
  });

  /** The Worker must not reach out to a CDN for font or CMap data while reading a client's document. */
  it("makes no network request", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    await extractPdfText({ body: chinesePdf(), contentType: "application/pdf" });
    await extractPdfText({ body: englishPdf(), contentType: "application/pdf" });
    await extractPdfText({ body: cnsPdf(), contentType: "application/pdf" });
    await extractPdfText({ body: undecodableFontPdf(), contentType: "application/pdf" });

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("does not detach the caller's buffer", async () => {
    const body = englishPdf();
    const before = body.byteLength;

    await extractPdfText({ body, contentType: "application/pdf" });

    expect(body.byteLength).toBe(before);
  });
});
