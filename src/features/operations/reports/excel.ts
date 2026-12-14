import { buildZip } from "@/lib/write-zip";
import { PRODUCT_NAME } from "@/lib/brand";
import { definitions, reportCaption, displayCell, type Cell, type Report } from "./report";

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const sheet = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const mime = "application/vnd.openxmlformats-officedocument.spreadsheetml";
const styles = `<styleSheet xmlns="${sheet}">
<fonts count="3"><font><sz val="11"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Microsoft JhengHei"/></font><font><b/><sz val="16"/><color rgb="FFFFFFFF"/><name val="Microsoft JhengHei"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF184936"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F3EC"/></patternFill></fill></fills>
<borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">${[
  [0, 0, 0],
  [2, 2, 0],
  [0, 3, 0],
  [1, 2, 0],
  [0, 0, 4],
  [0, 0, 1],
]
  .map(
    ([font, fill, num]) =>
      `<xf xfId="0" fontId="${font}" fillId="${fill}" borderId="0" numFmtId="${num}" applyAlignment="1" applyFont="1" applyFill="1" applyNumberFormat="1"><alignment vertical="center" wrapText="1"/></xf>`,
  )
  .join("")}</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

// Inline strings have no formula, hyperlink or macro interpretation in OOXML.
function escapeText(s: string) {
  return s
    .replace(/_x[0-9a-f]{4}_/gi, (v) => "_x005F_" + v.slice(1))
    .replace(/[\p{Cc}\uFFFE\uFFFF]/gu, " ")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
function col(index: number) {
  return String.fromCharCode(65 + index);
}
function row(line: number, values: Cell[], style: number, height: number, money = false) {
  const cells = values
    .map((v, i) => {
      const ref = col(i) + line;
      if (typeof v === "number") {
        if (!Number.isFinite(v)) throw Error("Non-finite value");
        return `<c r="${ref}" s="${money ? 4 : 5}" t="n"><v>${v}</v></c>`;
      }
      return `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeText(v)}</t></is></c>`;
    })
    .join("");
  return `<row r="${line}" ht="${height}" customHeight="1">${cells}</row>`;
}
export async function workbook(report: Report) {
  if (report.rows.length !== report.total) throw Error("Incomplete report");
  const def = definitions[report.kind],
    last = col(def.columns.length - 1),
    end = report.total + 4;
  const summary = report.metrics
    .map((m) => m.label + "  " + displayCell(m.value, report.kind))
    .join("     /     ");
  const page = `<worksheet xmlns="${sheet}">
 <dimension ref="A1:${last}${end}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="4" topLeftCell="A5" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
 <cols>${def.widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>
 <sheetData>
 ${row(1, [PRODUCT_NAME + "   /   " + def.title], 1, 34)}
 ${row(2, [reportCaption(report) + "   /   內部使用"], 0, 24)}
 ${row(3, [summary], 2, 28)}
 ${row(4, def.columns, 3, 25)}
 ${report.rows.map((values, i) => row(i + 5, values, 0, Math.min(405, Math.max(30, ...values.map((v, k) => Math.ceil(String(v).replace(/[^\x20-\x7e]/g, "aa").length / (def.widths[k] - 2)) * 18))), report.kind === "payments")).join("")}
 </sheetData><autoFilter ref="A4:${last}${end}"/>
 <mergeCells count="3">${[1, 2, 3].map((n) => `<mergeCell ref="A${n}:${last}${n}"/>`).join("")}</mergeCells>
 <pageSetup orientation="landscape" paperSize="9"/></worksheet>`;
  const relations = (pairs: string[][]) =>
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${pairs.map(([t, path], i) => `<Relationship Id="rId${i + 1}" Type="${rel}/${t}" Target="${path}"/>`).join("")}</Relationships>`;
  const parts = {
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${mime}.styles+xml"/></Types>`,
    "_rels/.rels": relations([["officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `<workbook xmlns="${sheet}" xmlns:r="${rel}"><sheets><sheet name="${def.title}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relations([
      ["worksheet", "worksheets/sheet1.xml"],
      ["styles", "styles.xml"],
    ]),
    "xl/styles.xml": styles,
    "xl/worksheets/sheet1.xml": page,
  };
  return buildZip(
    Object.entries(parts).map(([name, content]) => ({ name, content: XML + content, store: true })),
  );
}
