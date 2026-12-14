import { definitions, displayCell, reportCaption, type Report } from "./report";
import { PRODUCT_NAME } from "@/lib/brand";
import fontURL from "./font/noto-sans-tc-chinese-traditional-400-normal.woff2?url";

export class PdfGlyphError extends Error {}
let reportFont: FontFace | undefined;
async function ensureFont() {
  if (reportFont) return;
  try {
    const face = await new FontFace(
      "Kossilon Reports TC",
      `url("${fontURL}") format("woff2")`,
    ).load();
    document.fonts.add(face);
    reportFont = face;
  } catch {
    throw new PdfGlyphError("Report font unavailable");
  }
}

// A small, self-contained A4 writer. Capture each used glyph once from the
// bundled Traditional Chinese face, with local fallbacks for uncommon names.
// Type 3 masks and Unicode maps keep the file searchable. User text is never PDF code.
const hex = (n: number) => n.toString(16).padStart(2, "0");
const unicode = (s: string) =>
  s
    .split("")
    .map((x) => x.charCodeAt(0).toString(16).padStart(4, "0"))
    .join("");
const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
class Pdf {
  objects: string[] = [];
  add(s: string) {
    return this.objects.push(s);
  }
  bytes() {
    let body = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (const [i, object] of this.objects.entries()) {
      offsets.push(body.length);
      body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    }
    const start = body.length,
      count = offsets.length + 1;
    body += `xref\n0 ${count}\n0000000000 65535 f \n`;
    for (const offset of offsets) body += String(offset).padStart(10, "0") + " 00000 n \n";
    body += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
    return new TextEncoder().encode(body);
  }
}
type Glyph = { char: string; code: number; font: number; width: number; object: number };
function glyphLibrary(pdf: Pdf) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 80;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw Error("Canvas unavailable");
  ctx.font =
    '56px "Kossilon Reports TC","Microsoft JhengHei","PingFang TC","Noto Sans CJK TC",sans-serif';
  const alphabet = new Map<string, Glyph>();
  const render = (char: string) => {
    ctx.clearRect(0, 0, 80, 80);
    ctx.fillText(char, 2, 60, 76);
    const width = Math.min(76, Math.max(1, Math.round(ctx.measureText(char).width)));
    const pixels = ctx.getImageData(0, 0, 80, 80).data;
    let mask = "";
    for (let i = 3; i < pixels.length; i += 32) {
      let byte = 0;
      for (let j = 0; j < 8; j++) if (pixels[i + j * 4] > 96) byte |= 128 >> j;
      mask += hex(byte);
    }
    return { mask, width };
  };
  const missing = new Set(
    ["\uFFFF", "\uFFFD", "\u{10FFFF}", "\u0378"].map((char) => render(char).mask),
  );
  const glyph = (char: string): Glyph => {
    const old = alphabet.get(char);
    if (old) return old;
    if (alphabet.size >= 8192) throw new PdfGlyphError("Too many characters");
    const { mask, width } = render(char);
    if (char.trim() && (missing.has(mask) || !/[1-9a-f]/.test(mask)))
      throw new PdfGlyphError("Unavailable character");
    const object = pdf.add(
      stream(
        `${width} 0 -2 -20 78 60 d1\nq 80 0 0 80 -2 -20 cm\nBI /W 80 /H 80 /IM true /BPC 1 /D [1 0] /F /AHx ID\n${mask}>\nEI\nQ`,
      ),
    );
    const next = {
      char,
      width,
      object,
      code: (alphabet.size % 96) + 1,
      font: Math.floor(alphabet.size / 96),
    };
    alphabet.set(char, next);
    return next;
  };
  function fonts() {
    const all = Array.from(alphabet.values());
    const resources: string[] = [];
    for (let start = 0; start < all.length; start += 96) {
      const group = all.slice(start, start + 96);
      const map = pdf.add(
        stream(`/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def
/CMapName /KossilonUnicode def /CMapType 2 def
1 begincodespacerange <00> <FF> endcodespacerange
${group.length} beginbfchar
${group.map((g) => "<" + hex(g.code) + "> <" + unicode(g.char) + ">").join("\n")}
endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`),
      );
      const ref =
        pdf.add(`<< /Type /Font /Subtype /Type3 /FontBBox [-2 -20 78 60] /FontMatrix [0.015625 0 0 0.015625 0 0] /Resources << >>
/CharProcs << ${group.map((g) => "/g" + g.code + " " + g.object + " 0 R").join(" ")} >>
/Encoding << /Type /Encoding /Differences [1 ${group.map((g) => "/g" + g.code).join(" ")}] >>
/FirstChar 1 /LastChar ${group.length} /Widths [${group.map((g) => g.width).join(" ")}] /ToUnicode ${map} 0 R >>`);
      resources.push("/F" + group[0].font + " " + ref + " 0 R");
    }
    return resources.join(" ");
  }
  return { glyph, fonts };
}
const green = "0.07 0.26 0.20",
  ink = "0.11 0.15 0.14",
  muted = "0.32 0.36 0.34";
export async function reportPdf(report: Report, signal: AbortSignal) {
  if (report.rows.length !== report.total) throw Error("Incomplete report");
  await ensureFont();
  signal.throwIfAborted();
  const pdf = new Pdf();
  pdf.add("<< /Type /Catalog /Pages 2 0 R >>");
  pdf.add("");
  const { glyph, fonts } = glyphLibrary(pdf);
  const def = definitions[report.kind];
  const widths = def.widths.map((x) => (x * 780) / def.widths.reduce((a, b) => a + b));
  const pages: string[] = [];
  let content = "",
    top = 0;
  function rect(x: number, y: number, w: number, h: number, color: string) {
    content += `${color} rg ${x} ${595 - y - h} ${w} ${h} re f\n`;
  }
  function text(line: string, x: number, y: number, size: number, color = ink) {
    if (!line) return;
    content += `${color} rg BT ${x.toFixed(2)} ${595 - y} Td `;
    let font = -1;
    for (const ch of line) {
      const g = glyph(ch);
      if (font !== g.font) {
        if (font !== -1) content += "> Tj ";
        font = g.font;
        content += "/F" + font + " " + size + " Tf <";
      }
      content += hex(g.code);
    }
    content += "> Tj ET\n";
  }
  function wrap(value: string, width: number) {
    const result: string[] = [];
    let line = "",
      used = 0;
    for (const ch of value.replace(/\p{Cc}/gu, " ")) {
      const w = (glyph(ch).width * 11) / 64;
      if (used + w > width && line) {
        result.push(line);
        line = "";
        used = 0;
      }
      line += ch;
      used += w;
    }
    result.push(line);
    return result;
  }
  function start() {
    rect(31, 24, 780, 3, green);
    text(PRODUCT_NAME + "    /    " + def.title, 31, 51, 19, green);
    text(reportCaption(report), 31, 70, 10, muted);
    text(
      report.metrics
        .map((m) => m.label + "  " + displayCell(m.value, report.kind))
        .join("      /      "),
      31,
      93,
      12,
      green,
    );
    rect(31, 106, 780, 24, green);
    let x = 31;
    def.columns.forEach((column, i) => {
      text(column, x + 6, 122, 10.5, "1 1 1");
      x += widths[i];
    });
    top = 130;
  }
  function finish() {
    rect(31, 556, 780, 1, "0.8 0.84 0.82");
    text("內部使用    /    " + def.hint, 31, 573, 9, muted);
    text(String(pages.length + 1), 785, 573, 10, green);
    pages.push(content);
    content = "";
  }
  start();
  for (const [index, row] of report.rows.entries()) {
    if (index % 50 === 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      signal.throwIfAborted();
    }
    const lines = row.map((v, i) => wrap(displayCell(v, report.kind), widths[i] - 13));
    const height = 10 + 14 * Math.max(...lines.map((l) => l.length));
    if (height > 420) throw Error("Row too long for PDF");
    if (top + height > 550) {
      finish();
      start();
    }
    if (index % 2 === 0) rect(31, top, 780, height, "0.947 0.964 0.956");
    let x = 31;
    lines.forEach((parts, i) => {
      for (const [j, line] of parts.entries()) {
        const offset =
          typeof row[i] === "number"
            ? widths[i] - 6 - Array.from(line).reduce((a, c) => a + (glyph(c).width * 11) / 64, 0)
            : 6;
        text(line, x + offset, top + 16 + j * 14, 11);
      }
      x += widths[i];
    });
    top += height;
  }
  finish();
  const resources = pdf.add("<< /Font << " + fonts() + " >> >>");
  const refs = pages.map((p) =>
    pdf.add(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources ${resources} 0 R /Contents ${pdf.add(stream(p))} 0 R >>`,
    ),
  );
  pdf.objects[1] = `<< /Type /Pages /Count ${refs.length} /Kids [${refs.map((n) => n + " 0 R").join(" ")}] >>`;
  return pdf.bytes();
}
