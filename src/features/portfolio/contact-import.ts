import { z } from "zod";
import { isValidCrNumber, normalizeCrNumber } from "@/features/clients/identifiers";
import { readXlsxWorkbook } from "@/features/nar-import/xlsx/workbook";

export const contactSource = z.union([
  z.object({ paste: z.string().min(1).max(100000) }).strict(),
  z.object({ workbook: z.string().min(1).max(1398104).base64() }).strict(),
]);
export type ContactSource = z.infer<typeof contactSource>;
export type ContactRow = {
  line: number;
  cr: string;
  name: string;
  role: string;
  email: string;
  valid: boolean;
};
export type ImportStatus =
  | "ready"
  | "duplicate"
  | "unmapped"
  | "invalid"
  | "existing"
  | "unavailable";
export type ContactPreview = {
  items: Array<
    ContactRow & { companyId: string | null; companyName: string | null; status: ImportStatus }
  >;
  token: string;
};
export type ContactCompany = {
  id: string;
  cr: string;
  name: string;
  available: boolean;
  revision: string;
  contacts: { id: string; primary: boolean; email: string | null }[];
};
export function matchContacts(
  rows: ContactRow[],
  companies: ContactCompany[],
): ContactPreview["items"] {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.cr, (counts.get(row.cr) ?? 0) + 1);
  const byCr = new Map(companies.map((c) => [c.cr, c]));
  return rows.map((row) => {
    const company = byCr.get(row.cr);
    const status: ImportStatus =
      (counts.get(row.cr) ?? 0) > 1 && row.cr
        ? "duplicate"
        : !row.valid
          ? "invalid"
          : !company
            ? "unmapped"
            : !company.available
              ? "unavailable"
              : company.contacts.some((p) => p.primary || p.email === row.email.toLowerCase())
                ? "existing"
                : "ready";
    return { ...row, companyId: company?.id ?? null, companyName: company?.name ?? null, status };
  });
}
type Line = { line: number; values: string[]; unsafe?: boolean };

async function workbookLines(base64: string): Promise<Line[]> {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  if (bytes.length > 1048576) throw new Error("Workbook too large");
  const { sheets } = await readXlsxWorkbook(bytes);
  if (sheets.length !== 1 || sheets[0].rows.size > 101)
    throw new Error("Expected one sheet of at most 100 contacts");
  return Array.from(sheets[0].rows, ([line, cells]) => ({
    line,
    values: ["A", "B", "C", "D"].map((key) => cells.get(key)?.text ?? ""),
    // Text only. Numeric CR cells can silently drop a leading zero.
    unsafe: Array.from(cells.values()).some(
      (c) =>
        !["A", "B", "C", "D"].includes(c.column) ||
        c.fromFormula ||
        !["s", "str", "inlineStr"].includes(c.type),
    ),
  })).sort((a, b) => a.line - b.line);
}

export async function readContactRows(source: ContactSource): Promise<ContactRow[]> {
  const lines =
    "paste" in source
      ? source.paste
          .split(/\r\n?|\n/)
          .map((text, index): Line => ({ line: index + 1, values: text.split("\t") }))
          .filter((row) => row.values.some((v) => v.trim()))
      : await workbookLines(source.workbook);
  const [header, ...data] = lines;
  if (
    !header ||
    header.unsafe ||
    header.values.map((v) => v.trim().toLowerCase()).join("\t") !== "cr\tname\trole\temail" ||
    data.length < 1 ||
    data.length > 100
  )
    throw new Error("Invalid contact worksheet");
  return data.map(({ line, values, unsafe }) => {
    const [raw = "", name = "", role = "", email = ""] = values.map((v) => v.trim());
    const cr = normalizeCrNumber(raw);
    const valid =
      !unsafe &&
      values.length === 4 &&
      isValidCrNumber(cr) &&
      [name, role, email].every(
        (v) => v.length > 0 && v.length <= 254 && !/^[=+@-]/.test(v) && !/[\p{Cc}\p{Cf}]/u.test(v),
      ) &&
      z.string().email().safeParse(email).success;
    return { line, cr, name, role, email, valid };
  });
}
