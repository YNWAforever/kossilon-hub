import { describe, expect, it } from "vitest";

import {
  BR_NUMBER_MESSAGE,
  HKID_MESSAGE,
  PASSPORT_MESSAGE,
  identificationNumberError,
  isValidBrNumber,
  isValidCrNumber,
  isValidHkid,
  isValidPassportNumber,
  normalizeBrNumber,
  normalizeCrNumber,
  normalizeHkid,
} from "./identifiers";

describe("Hong Kong company identifiers", () => {
  it.each(["1200042", "12000420", "F0012345", "f0012345", " 1200 042 "])(
    "accepts CR number %j",
    (value) => expect(isValidCrNumber(value)).toBe(true),
  );

  it.each(["12", "abc", "123456789", "F12", "12-00042", ""])("rejects CR number %j", (value) =>
    expect(isValidCrNumber(value)).toBe(false),
  );

  it.each(["60000138", "60000138-000", " 6000 0138 "])("accepts BR number %j", (value) =>
    expect(isValidBrNumber(value)).toBe(true),
  );

  it.each(["abc", "6000013", "600001380", "60000138-00", ""])("rejects BR number %j", (value) =>
    expect(isValidBrNumber(value)).toBe(false),
  );

  it("normalises what gets stored, so the unique constraints compare like with like", () => {
    expect(normalizeCrNumber(" f001 2345 ")).toBe("F0012345");
    expect(normalizeBrNumber("6000 0138-000")).toBe("60000138-000");
  });

  // The number printed on a BR certificate carries the certificate's expiry and
  // a check character after the branch number. Staff paste it whole; the
  // business registration number itself is only the first two parts.
  it("accepts a BR number pasted in its full certificate form and keeps the number itself", () => {
    expect(isValidBrNumber("60000138-000-07-27-A")).toBe(true);
    expect(isValidBrNumber("60000138-000-07-27-3")).toBe(true);
    expect(normalizeBrNumber("60000138-000-07-27-a")).toBe("60000138-000");
    expect(isValidBrNumber("60000138-000-07-27")).toBe(false);
  });
});

describe("personal and business identification numbers (M12)", () => {
  it.each([
    "A123456(3)",
    "A1234563",
    "a123456(3)",
    " A 123456 (3) ",
    "AB987654(3)",
    "C668668(9)",
    "A000002(A)",
    "A000007(0)",
  ])("accepts the valid HKID %j", (value) => expect(isValidHkid(value)).toBe(true));
  it.each(["A123456(4)", "A12345(3)", "123456(3)", "A1234567(3)", "ABC123456(3)", "A123456", ""])(
    "rejects the HKID %j",
    (value) => expect(isValidHkid(value)).toBe(false),
  );
  it("normalises an HKID to letters, digits and check character", () => {
    expect(normalizeHkid(" a123456(3) ")).toBe("A1234563");
  });
  it.each(["K12345678", "E1234567", "123456789", "AB1234567"])("accepts passport %j", (value) =>
    expect(isValidPassportNumber(value)).toBe(true),
  );
  it.each(["", "1234", "AB-123456", "A".repeat(21)])("rejects passport %j", (value) =>
    expect(isValidPassportNumber(value)).toBe(false),
  );
  it("checks a number against its declared type", () => {
    expect(identificationNumberError("hkid", "A123456(3)")).toBeNull();
    expect(identificationNumberError("hkid", "A123456(4)")).toBe(HKID_MESSAGE);
    expect(identificationNumberError("br_number", "60000138")).toBeNull();
    expect(identificationNumberError("br_number", "6000013")).toBe(BR_NUMBER_MESSAGE);
    expect(identificationNumberError("passport", "K12345678")).toBeNull();
    expect(identificationNumberError("passport", "1")).toBe(PASSPORT_MESSAGE);
  });
});
