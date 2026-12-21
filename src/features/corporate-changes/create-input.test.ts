import { describe, expect, it } from "vitest";
import { createCorporateChangeRequestSchema } from "./server-fns";

const base = {
  changeType: "share_transfer" as const,
  companyId: "f7337fb9-0166-4166-8166-000000000001",
  quotedFee: 2500,
  transferorShareholdingId: "f7337fb9-0166-4166-8166-000000000002",
  transfereeShareholdingId: null,
  transfereeNewShareholderName: "QA UC166 new holder",
  transfereeNewShareholderAddress: null,
  sharesTransferred: 10,
  consideration: 0,
  stampDutyAmount: 0,
};
describe("UC166 share transfer field validation", () => {
  it.each([null, "", "   ", "\t\n"])("rejects missing/blank new holder %j", (name) => {
    const result = createCorporateChangeRequestSchema.safeParse({
      ...base,
      transfereeNewShareholderName: name,
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path[0])).toContain(
        "transfereeNewShareholderName",
      );
    }
  });
  it("reports both fields for ambiguous dual transferees", () => {
    const result = createCorporateChangeRequestSchema.safeParse({
      ...base,
      transfereeShareholdingId: "f7337fb9-0166-4166-8166-000000000003",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path[0])).toEqual(
        expect.arrayContaining(["transfereeShareholdingId", "transfereeNewShareholderName"]),
      );
    }
  });
  it.each([0, -1, 1.5, NaN, Infinity, -Infinity, 2147483648, Number.MAX_SAFE_INTEGER])(
    "rejects invalid quantity %s at its field",
    (sharesTransferred) => {
      const result = createCorporateChangeRequestSchema.safeParse({ ...base, sharesTransferred });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues.map((issue) => issue.path[0])).toContain("sharesTransferred");
      }
    },
  );
  it("trims a new holder name and accepts the storage integer boundary", () => {
    const result = createCorporateChangeRequestSchema.parse({
      ...base,
      transfereeNewShareholderName: "  QA UC166 new holder  ",
      sharesTransferred: 2147483647,
    });
    expect(result).toMatchObject({ transfereeNewShareholderName: "QA UC166 new holder" });
  });
  it("existing holder plus an empty new-holder field is unambiguous", () => {
    expect(
      createCorporateChangeRequestSchema.safeParse({
        ...base,
        transfereeShareholdingId: "f7337fb9-0166-4166-8166-000000000003",
        transfereeNewShareholderName: "   ",
      }).success,
    ).toBe(true);
  });
});

describe("M12: corporate change input validation", () => {
  const companyId = "f7337fb9-0166-4166-8166-000000000001";
  const appoint = {
    changeType: "officer_change" as const,
    companyId,
    quotedFee: 1800,
    officerAction: "appoint" as const,
    officerId: null,
    newOfficerType: "director" as const,
    newOfficerName: "Chan Tai Man",
    newOfficerIdentificationType: "hkid" as const,
    newOfficerIdentificationNumber: "A123456(3)",
    newOfficerAddress: "1 Test Street, Hong Kong",
    effectiveDate: "2026-03-01",
  };
  const fieldsOf = (input: unknown) => {
    const result = createCorporateChangeRequestSchema.safeParse(input);
    return result.success ? [] : result.error.issues.map((issue) => issue.path[0]);
  };

  it("accepts a valid appointment and stores the HKID normalised", () => {
    const parsed = createCorporateChangeRequestSchema.parse({
      ...appoint,
      newOfficerName: "  Chan Tai Man  ",
    });
    expect(parsed).toMatchObject({
      newOfficerName: "Chan Tai Man",
      newOfficerIdentificationNumber: "A1234563",
    });
  });
  it.each(["2025-02-31", "2026-02-29", "2026-13-01"])(
    "rejects the impossible effective date %s as a field error",
    (effectiveDate) => expect(fieldsOf({ ...appoint, effectiveDate })).toContain("effectiveDate"),
  );
  it("rejects an HKID with a wrong check digit", () =>
    expect(fieldsOf({ ...appoint, newOfficerIdentificationNumber: "A123456(4)" })).toContain(
      "newOfficerIdentificationNumber",
    ));
  it("rejects a BR number that is not 8 digits", () =>
    expect(
      fieldsOf({
        ...appoint,
        newOfficerType: "secretary",
        newOfficerIdentificationType: "br_number",
        newOfficerIdentificationNumber: "1234567",
      }),
    ).toContain("newOfficerIdentificationNumber"));
  it("requires an identification for an appointment", () => {
    expect(
      fieldsOf({
        ...appoint,
        newOfficerIdentificationType: null,
        newOfficerIdentificationNumber: null,
      }),
    ).toContain("newOfficerIdentificationNumber");
  });
  it("requires type and number together", () =>
    expect(fieldsOf({ ...appoint, newOfficerIdentificationNumber: null })).toContain(
      "newOfficerIdentificationNumber",
    ));
  it.each(["", "   "])("rejects a whitespace-only appointee name %j", (newOfficerName) =>
    expect(fieldsOf({ ...appoint, newOfficerName })).toContain("newOfficerName"),
  );
  it("requires a name for an appointment", () =>
    expect(fieldsOf({ ...appoint, newOfficerName: null })).toContain("newOfficerName"));
  it("lets a resignation omit appointee details", () =>
    expect(
      fieldsOf({
        ...appoint,
        officerAction: "resign",
        officerId: "f7337fb9-0166-4166-8166-000000000009",
        newOfficerType: null,
        newOfficerName: null,
        newOfficerIdentificationType: null,
        newOfficerIdentificationNumber: null,
        newOfficerAddress: null,
      }),
    ).toEqual([]));
  it.each(["   ", ""])("rejects a whitespace-only new English name %j", (newNameEn) =>
    expect(
      fieldsOf({ changeType: "name_change", companyId, quotedFee: 1, newNameEn, newNameZh: null }),
    ).toContain("newNameEn"),
  );
  it("trims names and turns a blank Chinese name into null", () =>
    expect(
      createCorporateChangeRequestSchema.parse({
        changeType: "name_change",
        companyId,
        quotedFee: 1,
        newNameEn: "  New Name Limited ",
        newNameZh: "   ",
      }),
    ).toMatchObject({ newNameEn: "New Name Limited", newNameZh: null }));
  it("rejects a whitespace-only registered office", () =>
    expect(
      fieldsOf({
        changeType: "address_change",
        companyId,
        quotedFee: 1,
        newRegisteredOffice: "  ",
      }),
    ).toContain("newRegisteredOffice"));
});
