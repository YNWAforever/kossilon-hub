/**
 * Hong Kong company identifiers as staff type them.
 *
 * The client forms only checked "not empty", so a company could be saved with
 * CR "12" and BR "abc" — and, since both columns are unique, that bad value
 * then blocked the real one. These are the formats the Companies Registry and
 * the IRD issue:
 *
 *  - CR (Company Registration) number: 7 digits, 8 for the newest companies,
 *    with an "F" prefix for registered non-Hong Kong companies.
 *  - BR (Business Registration) number: the 8-digit file number, optionally
 *    followed by the 3-digit branch number (12345678-000). The certificate
 *    prints more after it — expiry month and year and a check character
 *    (12345678-000-07-27-A) — which is accepted when pasted and dropped, since
 *    it changes with every renewal and is not part of the number.
 *
 * Spaces are ignored, so a number pasted from a certificate still validates.
 */
const CR_NUMBER = /^F?\d{7,8}$/;
const BR_NUMBER = /^\d{8}(-\d{3})?$/;

export const CR_NUMBER_MESSAGE = "CR 號碼須為 7 或 8 位數字（非香港公司以 F 開頭）。";
export const BR_NUMBER_MESSAGE = "BR 號碼須為 8 位數字，可附 3 位分行號碼（例如 12345678-000）。";

export function normalizeCrNumber(value: string): string {
  return value.replace(/\s+/g, "").toUpperCase();
}

const BR_CERTIFICATE_SUFFIX = /^(\d{8}-\d{3})-\d{2}-\d{2}-[0-9A-Z]$/;

export function normalizeBrNumber(value: string): string {
  const compact = value.replace(/\s+/g, "").toUpperCase();
  return BR_CERTIFICATE_SUFFIX.exec(compact)?.[1] ?? compact;
}

export function isValidCrNumber(value: string): boolean {
  return CR_NUMBER.test(normalizeCrNumber(value));
}

export function isValidBrNumber(value: string): boolean {
  return BR_NUMBER.test(normalizeBrNumber(value));
}

/**
 * Hong Kong Identity Card number: one or two letters, six digits and a check
 * character (0-9 or A), usually written A123456(3). The check character is
 * 11 - (weighted sum mod 11), weights 9..2 over the eight positions, letters
 * A-Z valued 10-35 and a leading space (single-letter prefix) valued 36; a
 * result of 10 is written "A" and 11 is written "0".
 */
const HKID = /^([A-Z]{1,2})(\d{6})([0-9A])$/;
export const HKID_MESSAGE = "香港身份證號碼無效，請核對格式及括號內的核對碼（例如 A123456(3)）。";
export const PASSPORT_MESSAGE = "護照號碼須為 5 至 20 個英文字母或數字。";

export function normalizeHkid(value: string): string {
  return value.replace(/[\s()]/g, "").toUpperCase();
}

export function isValidHkid(value: string): boolean {
  const match = HKID.exec(normalizeHkid(value));
  if (!match) return false;
  const [, prefix, digits, check] = match;
  const letterValue = (letter: string) => letter.charCodeAt(0) - 55;
  const values = [
    ...(prefix.length === 1 ? [36] : []),
    ...[...prefix].map(letterValue),
    ...[...digits].map(Number),
  ];
  const sum = values.reduce((total, value, index) => total + value * (9 - index), 0);
  const remainder = (11 - (sum % 11)) % 11;
  return check === (remainder === 10 ? "A" : String(remainder));
}

export function isValidPassportNumber(value: string): boolean {
  return /^[A-Z0-9]{5,20}$/.test(value.replace(/\s+/g, "").toUpperCase());
}

/** The 繁中 error for a number that does not fit its declared type, or null. */
export function identificationNumberError(
  type: "hkid" | "passport" | "br_number",
  value: string,
): string | null {
  if (type === "hkid") return isValidHkid(value) ? null : HKID_MESSAGE;
  if (type === "passport") return isValidPassportNumber(value) ? null : PASSPORT_MESSAGE;
  return isValidBrNumber(value) ? null : BR_NUMBER_MESSAGE;
}
