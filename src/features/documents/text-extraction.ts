type PDFDocumentProxy = Awaited<ReturnType<typeof import("unpdf").getDocumentProxy>>;
import { sniffContentType } from "./analysis-checks";
import { runDocumentOcr, type DocumentOcrProvider } from "./ocr-provider";

/**
 * Server-side text extraction for PDFs, inside the Worker.
 *
 * The only file that imports `unpdf` (text-extraction.convention.test.ts holds
 * that line). `doc-parser.ts` stays browser-only: `pdfjs-dist` evaluates
 * `new DOMMatrix()` at module scope, which workerd does not have. `unpdf` ships
 * a serverless build of the same pdf.js, so font handling -- including the
 * ToUnicode maps Chinese text depends on -- is pdf.js's own, not a rewrite.
 *
 * PDFs only. An image has no text layer to read, and OCR is a separate problem.
 */

/**
 * Stored with each version's text and never compared: raising it re-reads
 * nothing. It marks which reader produced a row.
 *
 * "2" reads predefined CMaps. A "1" row with method `none` may therefore be a
 * Chinese PDF that "1" could not decode rather than a scan.
 */
export const EXTRACTOR_VERSION = "2";

export type EvidenceSpan = { page: number; start: number; end: number; quote: string };
export type ExtractedEvidencePage = {
  page: number;
  text: string;
  spans: EvidenceSpan[];
  confidence: number | null;
  method: "text-layer" | "ocr" | "none";
};
export type ExtractedEvidence = {
  documentVersionId: string;
  sha256: string;
  pages: ExtractedEvidencePage[];
  method: "text-layer" | "ocr" | "manual";
  pageCount: number | null;
  truncated: boolean;
  unknownReason: string | null;
  provenance: {
    extractorVersion: string;
    providerReference: string | null;
    model: string | null;
    cost: number | null;
  };
};

/**
 * A ceiling on what one version stores. Generous for any real filing document;
 * the point is that one pathological upload cannot put megabytes in a row.
 */
export const MAX_EXTRACTED_CHARS = 200_000;

/**
 * A ceiling on pages parsed. Every page is parsed in the Worker's CPU budget,
 * so a document claiming more is refused before any page is read: one hostile
 * PDF must not exhaust the maintenance invocation and every job claimed after it.
 */
export const MAX_EXTRACTED_PAGES = 200;

/**
 * `undecodableText`: a page has text we could not decode, or could not trust,
 * so what is reported here is less than the document says. Failed fonts are
 * looked for only on pages that gave no text. Not `unreadable`, which makes the
 * scanner refuse the file: the file is fine, and the limit is ours.
 */
export type ExtractionResult =
  | {
      method: "text-layer";
      text: string;
      pageCount: number;
      truncated: boolean;
      pages?: ExtractedEvidencePage[];
      undecodableText?: true;
    }
  /**
   * Opened, no text read from any page (a scan, unless `undecodableText`), or not a PDF at all (`pageCount`
   * null). A real outcome, distinct from "not extracted yet", which is no row.
   */
  | { method: "none"; pageCount: number | null; undecodableText?: true }
  /**
   * Encrypted or corrupt. The error's class only: a message can carry file
   * content, and this ends up on a reviewer's screen.
   */
  | { method: "unreadable"; errorClass: string };

/** The reason code for `undecodableText`, in evidence and in findings. */
export const UNDECODABLE_TEXT = "undecodable-text";

/** What `document_version_texts` records. An unreadable result is not stored. */
export type StoredExtraction = Exclude<ExtractionResult, { method: "unreadable" }> & {
  extractorVersion: string;
  evidence?: ExtractedEvidence;
};

/**
 * pdf.js options for a Worker reading untrusted bytes.
 *
 * No eval, no system fonts, no font faces: nothing here renders, it only reads
 * text. `standardFontDataUrl`, `cMapUrl` and `wasmUrl` (image decoders) are set
 * to `undefined` explicitly: unpdf fills all three from the local `pdfjs-dist`
 * whenever it thinks it is in Node
 * (`process.release.name === "node"`, which `nodejs_compat` can make true in a
 * Worker), and outside real Node pdf.js loads those URLs with `fetch()`. Our
 * options are spread after unpdf's defaults, so `undefined` wins and there is
 * nothing to fetch. CMaps come from `cmapSource` instead, which `openPdf`
 * adds; `useWorkerFetch: false` is what makes pdf.js ask it.
 */
const PDF_OPTIONS = {
  isEvalSupported: false,
  useSystemFonts: false,
  disableFontFace: true,
  stopAtErrors: true,
  standardFontDataUrl: undefined,
  cMapUrl: undefined,
  wasmUrl: undefined,
  cMapPacked: true,
  useWorkerFetch: false,
} as const;

/** Postgres `text` cannot store NUL; the rest is whitespace at the edges. */
export function cleanExtractedText(text: string): string {
  return text.replaceAll("\u0000", "").trim();
}

type CMapSource = import("./pdf-cmaps").CMapSource;
type PageGlyphs = import("./pdf-glyphs").PageGlyphs;

async function openPdf(
  body: ArrayBuffer,
  cmaps: CMapSource,
  overrides: { stopAtErrors?: boolean; maxImageSize?: number; fontExtraProperties?: boolean } = {},
): Promise<PDFDocumentProxy> {
  // Loaded lazily so nothing that merely imports this module pays for pdf.js.
  const { getDocumentProxy } = await import("unpdf");
  // A copy: pdf.js takes ownership of the buffer it is handed and can detach
  // it, and the caller still needs its bytes.
  return getDocumentProxy(new Uint8Array(body.slice(0)), {
    ...PDF_OPTIONS,
    BinaryDataFactory: cmaps.BinaryDataFactory,
    ...overrides,
  });
}

/**
 * Page by page, stopping once the text limit is passed: the limit bounds the
 * work done, not only what is stored.
 */
async function readPageTexts(pdf: PDFDocumentProxy, lastPage = pdf.numPages): Promise<string[]> {
  const texts: string[] = [];
  let length = 0;
  for (let pageNumber = 1; pageNumber <= lastPage; pageNumber++) {
    const text = await pageText(pdf, pageNumber);
    texts.push(text);
    length += text.length + 1;
    if (length > MAX_EXTRACTED_CHARS) break;
  }
  return texts;
}

/**
 * Drawing operators read before giving up on the remaining pages. A page of
 * dense text has a few thousand; a drawing can have any number, and a page's
 * list is built whole before it can be counted.
 */
const MAX_OPERATORS = 250_000;

/** Glyphs of these pages, in order. Fewer entries than pages means the limit was reached. */
async function readPageGlyphs(pdf: PDFDocumentProxy, pageNumbers: number[]): Promise<PageGlyphs[]> {
  const { OPS, AnnotationMode } = await import("unpdf/pdfjs");
  const { wholeCharacter } = await import("./pdf-glyphs");
  const pages: PageGlyphs[] = [];
  let operators = 0;
  for (const pageNumber of pageNumbers) {
    if (operators > MAX_OPERATORS) break;
    const page = await pdf.getPage(pageNumber);
    const { fnArray, argsArray } = await page.getOperatorList({
      annotationMode: AnnotationMode.DISABLE,
    });
    operators += fnArray.length;

    const glyphs: PageGlyphs = { fonts: new Map(), undecodable: false, halves: new Map() };
    const saved: { font: string; failed: boolean }[] = [];
    let current = { font: "", failed: false };
    for (const [index, operator] of fnArray.entries()) {
      if (operator === OPS.save || operator === OPS.paintFormXObjectBegin) {
        saved.push(current);
      } else if (operator === OPS.restore || operator === OPS.paintFormXObjectEnd) {
        current = saved.pop() ?? current;
      } else if (operator === OPS.setFont) {
        const [id] = argsArray[index] as [string];
        // A font that failed is published as its error message.
        const failed = page.commonObjs.has(id) && typeof page.commonObjs.get(id) === "string";
        // The id is prefixed with the opened document's own, which differs each time.
        current = { font: id.replace(/^g_d\d+_/, ""), failed };
      } else if (operator === OPS.showText) {
        const [shown] = argsArray[index] as [
          (number | { unicode: string; originalCharCode: number })[],
        ];
        // ...and turns every string it is asked to show into no glyphs.
        if (current.failed && shown.length === 0) glyphs.undecodable = true;
        let text = "";
        for (const glyph of shown) {
          if (typeof glyph === "number") continue;
          text += glyph.unicode;
          const whole = wholeCharacter(glyph.originalCharCode);
          if (whole && glyph.unicode === whole[1])
            glyphs.halves.set(whole[1], (glyphs.halves.get(whole[1]) ?? new Set()).add(whole));
        }
        glyphs.fonts.set(current.font, (glyphs.fonts.get(current.font) ?? "") + text);
      }
    }
    pages.push(glyphs);
    page.cleanup();
  }
  return pages;
}

/**
 * Opens the document again to read its glyphs from the drawing operators, which
 * show what `getTextContent` hides. `maxImageSize: 0` drops every image
 * undecoded, so a scan costs little here, and dropping one is an error under
 * `stopAtErrors`. `fontExtraProperties` adds each glyph's original code.
 */
async function readGlyphs(
  body: ArrayBuffer,
  pageNumbers: number[],
  isEmptied?: (name: string) => boolean,
): Promise<PageGlyphs[]> {
  const { cmapSource } = await import("./pdf-cmaps");
  const pdf = await openPdf(body, cmapSource(isEmptied), {
    stopAtErrors: false,
    maxImageSize: 0,
    fontExtraProperties: true,
  });
  try {
    return await readPageGlyphs(pdf, pageNumbers);
  } finally {
    await pdf.loadingTask.destroy();
  }
}

/**
 * Checks what pdf.js read, and repairs or withholds what it got wrong: a page
 * whose text cannot be trusted comes back empty, since wrong text is worse than
 * none. `undecodable` says that some page has text missing from the result.
 */
async function checkPageTexts(
  body: ArrayBuffer,
  read: string[],
  requested: ReadonlySet<string>,
): Promise<{ texts: string[]; undecodable: boolean }> {
  let texts = read;
  let undecodable = false;
  const { hasHalves, restoreHalves, settleDisagreement } = await import("./pdf-glyphs");

  try {
    const settled = await settleDisagreement(requested, read.length, (pageNumbers, isEmptied) =>
      readGlyphs(body, pageNumbers, isEmptied),
    );
    if (settled) {
      const { cmapSource } = await import("./pdf-cmaps");
      const reopened = await openPdf(body, cmapSource(settled.isEmptied));
      try {
        const emptied = await readPageTexts(reopened, read.length);
        texts = settled.pages.map((page, index) =>
          page === "as-read" ? read[index] : page === "emptied" ? (emptied[index] ?? "") : "",
        );
      } finally {
        await reopened.loadingTask.destroy();
      }
      undecodable = settled.pages.some(
        (page, index) => page === "withheld" || (page === "emptied" && !texts[index]),
      );
    }
  } catch {
    // Nothing is known about any page, so none of the text can be vouched for.
    return { texts: read.map(() => ""), undecodable: true };
  }

  const suspects = texts.flatMap((text, index) =>
    !cleanExtractedText(text) || hasHalves(text) ? [index] : [],
  );
  if (suspects.length === 0) return { texts, undecodable };
  let glyphs: PageGlyphs[] = [];
  try {
    glyphs = await readGlyphs(
      body,
      suspects.map((index) => index + 1),
    );
  } catch {
    // The document was already read once. Failing to explain a page must not
    // turn that result into `unreadable`, which would refuse the upload.
  }
  texts = [...texts];
  for (const [position, index] of suspects.entries()) {
    const page = glyphs[position];
    if (hasHalves(texts[index])) {
      const before = texts[index].split("\uFFFD").length;
      texts[index] = restoreHalves(texts[index], page?.halves);
      undecodable ||= texts[index].split("\uFFFD").length > before;
    } else undecodable ||= page?.undecodable ?? false;
  }
  return { texts, undecodable };
}

/** A page's text as unpdf's `extractText` builds it: each item, a newline after `hasEOL`. */
async function pageText(pdf: PDFDocumentProxy, pageNumber: number): Promise<string> {
  const content = await (await pdf.getPage(pageNumber)).getTextContent();
  return content.items
    .map((item) => ("str" in item ? item.str + (item.hasEOL ? "\n" : "") : ""))
    .join("");
}

/** unpdf's `mergePages` normalisation, applied to the pages actually read. */
function mergePageTexts(texts: string[]): string {
  return texts
    .join("\n")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

function errorClassOf(error: unknown): string {
  if (error instanceof Error && error.name) return error.name;
  return "unknown";
}

export async function extractPdfText(input: {
  body: ArrayBuffer;
  /** Accepted so the call site reads honestly; deliberately not consulted. */
  contentType: string | null;
  includePages?: boolean;
  /**
   * For a caller asking only whether the file can be read, as the scanner does.
   * The text is then unchecked and must not be shown or stored.
   */
  readabilityOnly?: boolean;
}): Promise<ExtractionResult> {
  // Sniffed, not declared: the declaration is whatever the uploader said.
  const head = new Uint8Array(input.body, 0, Math.min(16, input.body.byteLength));
  if (sniffContentType(head) !== "application/pdf") return { method: "none", pageCount: null };

  try {
    const { cmapSource } = await import("./pdf-cmaps");
    const cmaps = cmapSource();
    const pdf = await openPdf(input.body, cmaps);
    try {
      const totalPages = pdf.numPages;
      if (totalPages > MAX_EXTRACTED_PAGES) {
        return { method: "unreadable", errorClass: "too-many-pages" };
      }

      const read = await readPageTexts(pdf);
      const { texts, undecodable: hasUndecodable } = input.readabilityOnly
        ? { texts: read, undecodable: false }
        : await checkPageTexts(input.body, read, cmaps.requested);
      const undecodable = hasUndecodable ? { undecodableText: true as const } : {};
      const clean = cleanExtractedText(mergePageTexts(texts));
      if (clean.length === 0) return { method: "none", pageCount: totalPages, ...undecodable };

      // Pages left unread are truncation too, even when what was read fits.
      const truncated = clean.length > MAX_EXTRACTED_CHARS || texts.length < totalPages;
      let pageBudget = MAX_EXTRACTED_CHARS;
      return {
        method: "text-layer",
        text: truncated ? clean.slice(0, MAX_EXTRACTED_CHARS) : clean,
        pageCount: totalPages,
        truncated,
        ...undecodable,
        ...(input.includePages
          ? {
              pages: texts.map((text, index) => {
                const bounded = cleanExtractedText(mergePageTexts([text])).slice(0, pageBudget);
                pageBudget -= bounded.length;
                return evidencePage(index + 1, bounded, "text-layer", null);
              }),
            }
          : {}),
      };
    } finally {
      // pdf.js 6 removed PDFDocumentProxy.destroy(); the loading task owns teardown.
      await pdf.loadingTask.destroy();
    }
  } catch (error) {
    return { method: "unreadable", errorClass: errorClassOf(error) };
  }
}

function evidencePage(
  page: number,
  text: string,
  method: ExtractedEvidencePage["method"],
  confidence: number | null,
): ExtractedEvidencePage {
  return {
    page,
    text,
    spans: text ? [{ page, start: 0, end: text.length, quote: text }] : [],
    method,
    confidence,
  };
}

export async function evidenceFromExtraction(
  input: {
    documentVersionId: string;
    sha256: string;
    body: ArrayBuffer;
    contentType: string | null;
    ocr?: DocumentOcrProvider | null;
  },
  extraction: ExtractionResult,
): Promise<ExtractedEvidence> {
  const digest = await crypto.subtle.digest("SHA-256", input.body.slice(0));
  const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  if (!/^[a-f0-9]{64}$/.test(input.sha256) || input.sha256 !== actual)
    throw new Error("Extracted evidence checksum identity changed.");
  const base = {
    documentVersionId: input.documentVersionId,
    sha256: actual,
    pageCount: extraction.method === "unreadable" ? null : extraction.pageCount,
    truncated: extraction.method === "text-layer" && extraction.truncated,
    provenance: {
      extractorVersion: "versioned-pages-2",
      providerReference: null,
      model: null,
      cost: null,
    },
  };
  if (extraction.method === "text-layer") {
    const pages =
      extraction.pages ??
      (extraction.pageCount === 1 ? [evidencePage(1, extraction.text, "text-layer", null)] : []);
    return {
      ...base,
      pages,
      method: pages.length ? "text-layer" : "manual",
      unknownReason: !pages.length
        ? "page-evidence-missing"
        : extraction.truncated
          ? "extraction-truncated"
          : extraction.undecodableText
            ? UNDECODABLE_TEXT
            : null,
    };
  }
  if (extraction.method === "unreadable")
    return {
      ...base,
      pages: [],
      method: "manual",
      unknownReason: `unreadable:${extraction.errorClass}`,
    };
  const ocr = await runDocumentOcr(input.ocr, input);
  if (ocr.status !== "extracted")
    return {
      ...base,
      pages: [],
      method: "manual",
      unknownReason: extraction.undecodableText ? UNDECODABLE_TEXT : ocr.errorCode,
    };
  if (
    base.pageCount !== null &&
    (ocr.pages.length !== base.pageCount || ocr.pages.some((page) => page.page > base.pageCount!))
  )
    return { ...base, pages: [], method: "manual", unknownReason: "ocr-pages-incomplete" };
  return {
    ...base,
    pages: [...ocr.pages]
      .sort((a, b) => a.page - b.page)
      .map((page) =>
        evidencePage(page.page, cleanExtractedText(page.text), "ocr", page.confidence),
      ),
    pageCount: base.pageCount ?? ocr.pages.length,
    method: "ocr",
    unknownReason: null,
    provenance: {
      extractorVersion: "versioned-pages-2",
      providerReference: ocr.providerReference,
      model: ocr.model,
      cost: ocr.cost,
    },
  };
}

export async function extractVersionedEvidence(
  input: Parameters<typeof evidenceFromExtraction>[0],
): Promise<ExtractedEvidence> {
  const digest = await crypto.subtle.digest("SHA-256", input.body.slice(0));
  const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join(
    "",
  );
  if (actual !== input.sha256) throw new Error("Extracted evidence checksum identity changed.");
  return evidenceFromExtraction(input, await extractPdfText({ ...input, includePages: true }));
}
