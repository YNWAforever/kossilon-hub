import { z } from "zod";
import { calculateFilingDueDate } from "@/features/annual-return/workflow";
import {
  isValidBrNumber,
  isValidCrNumber,
  normalizeBrNumber,
  normalizeCrNumber,
} from "@/features/clients/identifiers";
import { readXlsxWorkbook } from "@/features/nar-import/xlsx/workbook";

export const GUIDED_MIGRATION_HEADERS = [
  "CR",
  "BR",
  "CompanyName",
  "IncorporationDate",
  "BasisDate",
  "RegisteredOffice",
  "CompanySecretary",
  "OwnerEmail",
  "ReturnYear",
  "MadeUpDate",
  "FilingDueDate",
] as const;

export const guidedMigrationSource = z.union([
  z.object({ paste: z.string().min(1).max(250_000) }).strict(),
  z.object({ workbook: z.string().min(1).max(1_398_104).base64() }).strict(),
]);
export type GuidedMigrationSource = z.infer<typeof guidedMigrationSource>;

export type GuidedMigrationRow = {
  line: number;
  companyName: string;
  cr: string;
  br: string;
  incorporationDate: string;
  basisDate: string;
  registeredOffice: string;
  companySecretary: string;
  ownerEmail: string;
  returnYear: number | null;
  madeUpDate: string | null;
  filingDueDate: string | null;
  valid: boolean;
  issues: string[];
};

export type ExistingCompanyIdentity = { id: string; cr: string; br: string };
export type ImportOwnerCandidate = {
  userId: string;
  email: string;
  role: "Admin" | "Manager" | "Staff";
  teamId: string;
  active: boolean;
};
export type GuidedMigrationStatus =
  | "ready"
  | "duplicate"
  | "existing"
  | "invalid"
  | "owner-missing"
  | "owner-ambiguous";
export type GuidedMigrationItem = GuidedMigrationRow & {
  status: GuidedMigrationStatus;
  issues: string[];
  ownerId: string | null;
  companyId: string | null;
};
export type GuidedMigrationPreview = {
  items: GuidedMigrationItem[];
  token: string;
  readyCount: number;
};

type Line = { line: number; values: string[]; unsafe?: boolean };
const textCellTypes = new Set(["s", "str", "inlineStr"]);

function headerIndex(header: string[]): Map<string, number> {
  const expected = new Map(
    GUIDED_MIGRATION_HEADERS.map((name, index) => [name.toLowerCase(), index]),
  );
  if (header.length !== expected.size) throw new Error("Invalid guided migration headers");
  const actual = new Map<string, number>();
  for (const [column, raw] of header.entries()) {
    const name = raw.trim().toLowerCase();
    if (!expected.has(name) || actual.has(name))
      throw new Error("Invalid guided migration headers");
    actual.set(name, column);
  }
  return new Map(
    [...expected].map(([name, target]) => [String(actual.get(name)!), target] as const),
  );
}

function orderedValues(values: string[], mapping: Map<string, number>): string[] {
  const ordered = Array.from({ length: GUIDED_MIGRATION_HEADERS.length }, () => "");
  for (const [sourceColumn, targetIndex] of mapping)
    ordered[targetIndex] = values[Number(sourceColumn)] ?? "";
  return ordered;
}

async function workbookLines(base64: string): Promise<Line[]> {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (bytes.length > 1_048_576) throw new Error("Workbook too large");
  const { sheets } = await readXlsxWorkbook(bytes);
  if (sheets.length !== 1 || sheets[0].rows.size > 501)
    throw new Error("Expected one sheet of at most 500 rows");
  const sheet = sheets[0];
  const headerRow = sheet.rows.get(1);
  if (!headerRow || !headerRow.size) throw new Error("Worksheet header is missing");
  const actualHeader = Array.from(headerRow.values())
    .sort((a, b) => a.column.localeCompare(b.column))
    .map((cell) => {
      if (!textCellTypes.has(cell.type) || cell.fromFormula)
        throw new Error("Worksheet header must be text");
      return cell.text;
    });
  const mapping = headerIndex(actualHeader);
  const allowedColumns = new Map(
    Array.from(headerRow.entries()).map(([column, cell]) => [column, cell.text.toLowerCase()]),
  );
  const headerByName = new Map(
    Array.from(headerRow.values()).map((cell) => [cell.text.trim().toLowerCase(), cell.column]),
  );
  const mappedColumns = new Map(
    Array.from(mapping.entries()).map(([sourceColumn, targetIndex]) => [
      sourceColumn,
      headerByName.get(GUIDED_MIGRATION_HEADERS[targetIndex].toLowerCase())!,
    ]),
  );
  const data = Array.from(sheet.rows.entries())
    .filter(([line]) => line > 1)
    .map(([line, cells]) => {
      const values = GUIDED_MIGRATION_HEADERS.map(
        (header) => cells.get(headerByName.get(header.toLowerCase())!)?.text ?? "",
      );
      const unsafe =
        Array.from(cells.entries()).some(
          ([column, cell]) =>
            !allowedColumns.has(column) || cell.fromFormula || !textCellTypes.has(cell.type),
        ) || mappedColumns.size !== GUIDED_MIGRATION_HEADERS.length;
      return { line, values, unsafe };
    })
    .sort((a, b) => a.line - b.line);
  return [{ line: 1, values: [...GUIDED_MIGRATION_HEADERS] }, ...data];
}

function validDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

function safeText(value: string, max: number) {
  return (
    value.length > 0 &&
    value.length <= max &&
    !/^[=+@-]/.test(value) &&
    !/[\p{Cc}\p{Cf}]/u.test(value)
  );
}

export async function readGuidedMigrationRows(
  source: GuidedMigrationSource,
): Promise<GuidedMigrationRow[]> {
  const raw: Line[] =
    "paste" in source
      ? source.paste
          .replace(/^\uFEFF/, "")
          .split(/\r\n?|\n/)
          .map((text, index) => ({
            line: index + 1,
            values: text.includes("\t") ? text.split("\t") : [],
            unsafe: !text.includes("\t"),
          }))
          .filter((row) => row.values.some((value) => value.trim()))
      : await workbookLines(source.workbook);
  const [header, ...data] = raw;
  if (!header || header.unsafe) throw new Error("Invalid guided migration worksheet");
  const mapping = headerIndex(header.values.map((value) => value.trim()));
  if (data.length < 1 || data.length > 500)
    throw new Error("Expected between 1 and 500 company rows");
  return data.map(({ line, values, unsafe }) => {
    const ordered = orderedValues(values, mapping).map((value) => value.trim());
    const [
      rawCr,
      rawBr,
      companyName,
      incorporationDate,
      basisDate,
      registeredOffice,
      companySecretary,
      rawOwnerEmail,
      rawReturnYear,
      rawMadeUpDate,
      rawFilingDueDate,
    ] = ordered;
    const cr = normalizeCrNumber(rawCr ?? "");
    const br = normalizeBrNumber(rawBr ?? "");
    const ownerEmail = (rawOwnerEmail ?? "").toLowerCase();
    const issues: string[] = [];
    if (unsafe || values.length !== GUIDED_MIGRATION_HEADERS.length) issues.push("unsafe-cell");
    if (!isValidCrNumber(cr) || !isValidBrNumber(br)) issues.push("invalid-identifier");
    if (
      !safeText(companyName ?? "", 200) ||
      !safeText(registeredOffice ?? "", 500) ||
      !safeText(companySecretary ?? "", 200) ||
      !z.string().email().max(254).safeParse(ownerEmail).success
    )
      issues.push("invalid-text");
    if (
      !validDate(incorporationDate ?? "") ||
      !validDate(basisDate ?? "") ||
      (incorporationDate ?? "") > (basisDate ?? "")
    )
      issues.push("invalid-date");
    const filingFields = [rawReturnYear, rawMadeUpDate, rawFilingDueDate].map(
      (value) => value ?? "",
    );
    const hasFiling = filingFields.some(Boolean);
    let returnYear: number | null = null;
    let madeUpDate: string | null = null;
    let filingDueDate: string | null = null;
    if (hasFiling) {
      if (
        filingFields.every(Boolean) &&
        /^\d{4}$/.test(filingFields[0]) &&
        Number(filingFields[0]) >= 1900 &&
        Number(filingFields[0]) <= 2100 &&
        validDate(filingFields[1]) &&
        validDate(filingFields[2]) &&
        filingFields[1] === basisDate &&
        Number(filingFields[0]) === Number((basisDate ?? "").slice(0, 4)) &&
        filingFields[2] === calculateFilingDueDate(basisDate ?? "")
      ) {
        returnYear = Number(filingFields[0]);
        madeUpDate = filingFields[1];
        filingDueDate = filingFields[2];
      } else issues.push("invalid-filing");
    }
    if (issues.length) issues.push("invalid-row");
    return {
      line,
      companyName: companyName ?? "",
      cr,
      br,
      incorporationDate: incorporationDate ?? "",
      basisDate: basisDate ?? "",
      registeredOffice: registeredOffice ?? "",
      companySecretary: companySecretary ?? "",
      ownerEmail,
      returnYear,
      madeUpDate,
      filingDueDate,
      valid: issues.length === 0,
      issues: [...new Set(issues)],
    };
  });
}

export function matchGuidedRows(
  rows: GuidedMigrationRow[],
  companies: ExistingCompanyIdentity[],
  owners: ImportOwnerCandidate[],
): GuidedMigrationItem[] {
  const crCounts = new Map<string, number>();
  const brCounts = new Map<string, number>();
  for (const row of rows) {
    if (row.cr) crCounts.set(row.cr, (crCounts.get(row.cr) ?? 0) + 1);
    if (row.br) brCounts.set(row.br, (brCounts.get(row.br) ?? 0) + 1);
  }
  const byCr = new Map(companies.map((company) => [company.cr, company]));
  const byBr = new Map(companies.map((company) => [company.br, company]));
  const byOwner = new Map<string, ImportOwnerCandidate[]>();
  for (const owner of owners) {
    const list = byOwner.get(owner.email.toLowerCase()) ?? [];
    list.push(owner);
    byOwner.set(owner.email.toLowerCase(), list);
  }
  return rows.map((row) => {
    const issues = new Set(row.issues);
    if (row.valid && (crCounts.get(row.cr) ?? 0) > 1) issues.add("duplicate-cr");
    if (row.valid && (brCounts.get(row.br) ?? 0) > 1) issues.add("duplicate-br");
    const company = byCr.get(row.cr) ?? byBr.get(row.br) ?? null;
    const candidates = byOwner.get(row.ownerEmail) ?? [];
    let status: GuidedMigrationStatus;
    if (!row.valid) status = "invalid";
    else if (issues.has("duplicate-cr") || issues.has("duplicate-br")) status = "duplicate";
    else if (company) status = "existing";
    else if (candidates.length === 0) {
      issues.add("owner-missing");
      status = "owner-missing";
    } else if (candidates.length > 1) {
      issues.add("owner-ambiguous");
      status = "owner-ambiguous";
    } else status = "ready";
    return {
      ...row,
      status,
      issues: [...issues],
      ownerId: candidates.length === 1 ? candidates[0].userId : null,
      companyId: company?.id ?? null,
    };
  });
}

async function sha256Hex(value: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export { sha256Hex as digestGuidedMigrationSource, sha256Hex as digestGuidedMigrationToken };

export async function fingerprintGuidedPreview(
  actorId: string,
  rows: GuidedMigrationRow[],
  companies: ExistingCompanyIdentity[],
  owners: ImportOwnerCandidate[],
) {
  return sha256Hex(
    JSON.stringify({
      actorId,
      rows,
      companies: [...companies].sort((a, b) => a.id.localeCompare(b.id)),
      owners: [...owners].sort((a, b) => a.userId.localeCompare(b.userId)),
    }),
  );
}
