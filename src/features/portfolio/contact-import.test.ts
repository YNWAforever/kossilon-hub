import { describe, expect, it } from "vitest";
import { readContactRows, contactSource } from "./contact-import";
import { buildZip } from "@/test/xlsx-fixture";
import { readFileSync } from "node:fs";
import { readXlsxWorkbook } from "@/features/nar-import/xlsx/workbook";

describe("contact sheet", () => {
  it("ships the required four headers with no sample contacts", async () => {
    const { sheets } = await readXlsxWorkbook(
      readFileSync(new URL("./primary-contacts.xlsx", import.meta.url)),
    );
    expect(sheets).toHaveLength(1);
    expect(sheets[0].rows.size).toBe(1);
    const first = sheets[0].rows.get(1)!;
    expect(["A", "B", "C", "D"].map((k) => first.get(k)?.text)).toEqual([
      "CR",
      "Name",
      "Role",
      "Email",
    ]);
  });
  it("reads real XLSX cells and holds numeric CRs or cached formula values", async () => {
    const row = (index: number, values: string[]) =>
      `<row r="${index}">${values.map((v, i) => `<c r="${"ABCD"[i]}${index}" t="inlineStr"><is><t>${v}</t></is></c>`).join("")}</row>`;
    const contact = (n: number) => row(n, ["0123456", "Alex", "Owner", "a@example.test"]);
    const xml =
      row(1, ["CR", "Name", "Role", "Email"]) +
      contact(2) +
      contact(3).replace('t="inlineStr"><is><t>0123456</t></is>', 't="n"><v>1234567</v>') +
      contact(4).replace("<is><t>Alex", "<f>1+1</f><is><t>Alex");
    const bytes = await buildZip([
      { name: "[Content_Types].xml", content: "<Types/>" },
      {
        name: "xl/workbook.xml",
        content:
          '<workbook><sheets><sheet name="Contacts" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData>${xml}</sheetData></worksheet>`,
      },
    ]);
    const rows = await readContactRows({ workbook: Buffer.from(bytes).toString("base64") });
    expect(rows.map((r) => r.valid)).toEqual([true, false, false]);
  });
  it("preserves the source line, leading zeros and holds unsafe cells", async () => {
    const rows = await readContactRows({
      paste:
        "\uFEFFCR\tName\tRole\tEmail\r\n\r\n0012345\t 陳小姐 \t經理\tmanager@example.test\nF 1234567\t=cmd\t經理\tbad",
    });
    expect(rows[0]).toMatchObject({ line: 3, cr: "0012345", name: "陳小姐", valid: true });
    expect(rows[1]).toMatchObject({ line: 4, cr: "F1234567", valid: false });
  });
  it("refuses wrong headers, empty data, oversized batches and unexpected authority fields", async () => {
    const header = "CR\tName\tRole\tEmail\n";
    for (const paste of [
      "CR\tEmail\tName\tRole\nA\tB\tC\tD",
      header,
      header + "1\tA\tB\tC\n".repeat(101),
    ]) {
      await expect(readContactRows({ paste })).rejects.toThrow();
    }
    expect(contactSource.safeParse({ paste: header, actor: "admin" }).success).toBe(false);
  });
});
