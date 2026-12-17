import { describe, expect, it } from "vitest";
import { buildZip } from "@/test/xlsx-fixture";
import {
  GUIDED_MIGRATION_HEADERS,
  fingerprintGuidedPreview,
  matchGuidedRows,
  readGuidedMigrationRows,
  type ImportOwnerCandidate,
} from "./migration";
import { calculateFilingDueDate } from "@/features/annual-return/workflow";

const HEADER = GUIDED_MIGRATION_HEADERS.join("\t");
const VALID = [
  "1234567",
  "12345678",
  "Paper Lantern Limited",
  "2021-07-01",
  "2026-07-01",
  "Room 1, Central Plaza",
  "Example Secretary Limited",
  "owner@example.test",
  "2026",
  "2026-07-01",
  calculateFilingDueDate("2026-07-01"),
].join("\t");

describe("guided firm migration rows", () => {
  it("reads the fixed sheet contract, keeps CR leading zeros and accepts reordered headers", async () => {
    const reordered = [...GUIDED_MIGRATION_HEADERS].reverse();
    const reversed = [...VALID.split("\t")].reverse();
    const rows = await readGuidedMigrationRows({
      paste: `${reordered.join("\t")}\n${reversed.join("\t")}`,
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      cr: "1234567",
      br: "12345678",
      companyName: "Paper Lantern Limited",
      ownerEmail: "owner@example.test",
      returnYear: 2026,
      valid: true,
      issues: [],
    });
  });

  it("rejects wrong headers, missing or extra cells, bad dates and invalid statutory dates", async () => {
    const original = VALID.split("\t");
    const changed = (index: number, value: string) =>
      original.map((current, at) => (at === index ? value : current)).join("\t");
    await expect(
      readGuidedMigrationRows({ paste: HEADER.replace("OwnerEmail", "Email") + `\n${VALID}` }),
    ).rejects.toThrow();
    for (const paste of [
      `${HEADER}\n${VALID}\textra`,
      `${HEADER}\n${VALID.replace("12345678", "123")}`,
      `${HEADER}\n${changed(3, "2021-02-30")}`,
      `${HEADER}\n${changed(4, "2026-02-30")}`,
      `${HEADER}\n${changed(8, "2025")}`,
      `${HEADER}\n${changed(9, "2026-07-02")}`,
      `${HEADER}\n${changed(10, "2026-08-13")}`,
    ]) {
      const rows = await readGuidedMigrationRows({ paste });
      expect(rows[0]?.valid).toBe(false);
    }
    await expect(readGuidedMigrationRows({ paste: "wrong" })).rejects.toThrow();
    await expect(readGuidedMigrationRows({ paste: `${HEADER}\n` })).rejects.toThrow();
  });

  it("refuses numeric or formula cells in workbooks and reads valid text workbooks", async () => {
    const row = (index: number, values: string[]) =>
      `<row r="${index}">${values
        .map(
          (value, i) =>
            `<c r="${String.fromCharCode(65 + i)}${index}" t="inlineStr"><is><t>${value}</t></is></c>`,
        )
        .join("")}</row>`;
    const make = async (second: string[]) => {
      const bytes = await buildZip([
        { name: "[Content_Types].xml", content: "<Types/>" },
        {
          name: "xl/workbook.xml",
          content:
            '<workbook><sheets><sheet name="Companies" sheetId="1" r:id="rId1"/></sheets></workbook>',
        },
        {
          name: "xl/_rels/workbook.xml.rels",
          content:
            '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>',
        },
        {
          name: "xl/worksheets/sheet1.xml",
          content: `<worksheet><sheetData>${row(1, [...GUIDED_MIGRATION_HEADERS])}${row(2, second)}</sheetData></worksheet>`,
        },
      ]);
      return readGuidedMigrationRows({ workbook: Buffer.from(bytes).toString("base64") });
    };
    expect((await make(VALID.split("\t")))[0].valid).toBe(true);
    const numeric = await buildZip([
      { name: "[Content_Types].xml", content: "<Types/>" },
      {
        name: "xl/workbook.xml",
        content:
          '<workbook><sheets><sheet name="Companies" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content:
          '<Relationships><Relationship Id="rId1" Type="ws" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<worksheet><sheetData>${row(1, [...GUIDED_MIGRATION_HEADERS])}${row(
          2,
          VALID.split("\t"),
        ).replace(
          't="inlineStr"><is><t>1234567</t></is>',
          't="n"><v>1234567</v>',
        )}</sheetData></worksheet>`,
      },
    ]);
    const unsafe = await readGuidedMigrationRows({
      workbook: Buffer.from(numeric).toString("base64"),
    });
    expect(unsafe[0].valid).toBe(false);
    expect(unsafe[0].issues).toContain("unsafe-cell");
  });

  it("enforces the 500-row limit", async () => {
    const rows = await readGuidedMigrationRows({
      paste: `${HEADER}\n${Array.from({ length: 500 }, (_, index) =>
        VALID.replace("1234567", String(1200000 + index)).replace(
          "12345678",
          String(60000000 + index),
        ),
      ).join("\n")}`,
    });
    expect(rows).toHaveLength(500);
    await expect(
      readGuidedMigrationRows({
        paste: `${HEADER}\n${Array.from({ length: 501 }, (_, index) =>
          VALID.replace("1234567", String(1200000 + index)).replace(
            "12345678",
            String(60000000 + index),
          ),
        ).join("\n")}`,
      }),
    ).rejects.toThrow();
  });
});

describe("guided firm migration matching", () => {
  const withIdentifiers = (cr: string, br: string, owner = "owner@example.test") => {
    const values = VALID.split("\t");
    values[0] = cr;
    values[1] = br;
    values[7] = owner;
    return values.join("\t");
  };
  it("reports in-file duplicates, existing CR/BR, invalid rows and unknown owners", async () => {
    const rows = await readGuidedMigrationRows({
      paste: [
        HEADER,
        VALID,
        withIdentifiers("1234567", "12345679"),
        withIdentifiers("1234568", "12345678"),
        withIdentifiers("1234569", "12345670"),
        withIdentifiers("7654321", "87654321"),
        withIdentifiers("2345678", "23456789", "unknown@example.test"),
        withIdentifiers("3456789", "34567890").replace("Paper Lantern Limited", "=formula"),
      ].join("\n"),
    });
    const items = matchGuidedRows(
      rows,
      [
        { id: "company-existing-cr", cr: "7654321", br: "70000001" },
        { id: "company-existing-br", cr: "9000000", br: "87654321" },
      ],
      [
        {
          userId: "owner-1",
          email: "owner@example.test",
          role: "Staff",
          teamId: "team-1",
          active: true,
        },
      ],
    );
    expect(items.map((item) => item.status)).toEqual([
      "duplicate",
      "duplicate",
      "duplicate",
      "ready",
      "existing",
      "owner-missing",
      "invalid",
    ]);
    expect(items[0].issues).toEqual(expect.arrayContaining(["duplicate-cr", "duplicate-br"]));
    expect(items[5].issues).toContain("owner-missing");
    expect(items[6].issues).toContain("invalid-row");
  });

  it("rejects a stale selection token when rows, matches or owners change", async () => {
    const rows = await readGuidedMigrationRows({ paste: `${HEADER}\n${VALID}` });
    const owners: ImportOwnerCandidate[] = [
      {
        userId: "owner-1",
        email: "owner@example.test",
        role: "Staff",
        teamId: "team-1",
        active: true,
      },
    ];
    const first = await fingerprintGuidedPreview("admin-1", rows, [], owners);
    expect(await fingerprintGuidedPreview("admin-2", rows, [], owners)).not.toBe(first);
    expect(
      await fingerprintGuidedPreview(
        "admin-1",
        rows,
        [{ id: "company", cr: "1234567", br: "12345678" }],
        owners,
      ),
    ).not.toBe(first);
  });
});
