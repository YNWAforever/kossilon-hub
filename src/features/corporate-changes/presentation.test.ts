import { describe, expect, it } from "vitest";

import type { CorporateChangeRequestDetail } from "./types";
import {
  buildCorporateChangeGuidance,
  corporateChangeSpecificDetails,
  primaryCorporateChangeValue,
} from "./presentation";

function request(
  overrides: Partial<CorporateChangeRequestDetail> = {},
): CorporateChangeRequestDetail {
  return {
    id: "request-1",
    companyName: "Test Co Ltd",
    companyId: "company-1",
    changeType: "address_change",
    status: "Requested",
    ownerId: "owner-1",
    quotedFee: 2800,
    currentNameEn: null,
    currentNameZh: null,
    newNameEn: null,
    newNameZh: null,
    transferorShareholdingId: null,
    transfereeShareholdingId: null,
    transfereeNewShareholderName: null,
    transfereeNewShareholderAddress: null,
    sharesTransferred: null,
    consideration: null,
    stampDutyAmount: null,
    officerId: null,
    officerAction: null,
    newOfficerType: null,
    newOfficerName: null,
    newOfficerIdentificationType: null,
    newOfficerIdentificationNumber: null,
    newOfficerAddress: null,
    effectiveDate: null,
    currentRegisteredOffice: "1 Old Road",
    newRegisteredOffice: "2 New Road",
    completedAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    checklistItems: [
      {
        id: "item-1",
        requestId: "request-1",
        itemLabel: "NR1 form",
        required: true,
        status: "Missing",
        note: null,
        receivedAt: null,
        verifiedAt: null,
      },
    ],
    ...overrides,
  };
}

describe("corporate change guidance", () => {
  it("advances a new request into document collection", () => {
    const guidance = buildCorporateChangeGuidance(request());
    expect(guidance.kind).toBe("advance");
    expect(guidance.nextStatus).toBe("Documents pending");
  });

  it("requires checklist verification before advancing a pending-document case", () => {
    const guidance = buildCorporateChangeGuidance(request({ status: "Documents pending" }));
    expect(guidance.kind).toBe("checklist");
    expect(guidance.pendingRequired).toHaveLength(1);
  });

  it("offers completion only after filing with verified required items", () => {
    const base = request({ status: "Filed with Registrar" });
    const verified = buildCorporateChangeGuidance({
      ...base,
      checklistItems: [{ ...base.checklistItems[0]!, status: "Verified" }],
    });
    expect(verified.kind).toBe("complete");
    expect(verified.canComplete).toBe(true);
  });

  it("keeps an unverified filed request on checklist review", () => {
    const guidance = buildCorporateChangeGuidance(request({ status: "Filed with Registrar" }));
    expect(guidance.kind).toBe("checklist");
    expect(guidance.canComplete).toBe(false);
  });

  // The Registry issues these only once the change has been filed.
  it("does not hold filing for documents the Registry issues afterwards", () => {
    const item = request().checklistItems[0]!;
    const checklistItems = [
      { ...item, id: "a", itemLabel: "NNC2 form", status: "Verified" as const },
      { ...item, id: "b", itemLabel: "Certificate of Change of Name" },
      { ...item, id: "c", itemLabel: "Updated Business Registration certificate" },
    ];
    const ready = buildCorporateChangeGuidance(
      request({ changeType: "name_change", status: "Documents pending", checklistItems }),
    );
    expect(ready.kind).toBe("advance");
    expect(ready.nextStatus).toBe("Ready to file");
    const filed = buildCorporateChangeGuidance(
      request({ changeType: "name_change", status: "Filed with Registrar", checklistItems }),
    );
    expect(filed.kind).toBe("checklist");
    expect(filed.pendingRequired.map((pending) => pending.id)).toEqual(["b", "c"]);
    expect(filed.canComplete).toBe(false);
    expect(filed.steps.map((step) => step.state)).toEqual(["done", "done", "done", "current"]);
  });

  it("shows the new Chinese name next to the English one", () => {
    const details = corporateChangeSpecificDetails(
      request({ changeType: "name_change", newNameEn: "New Ltd", newNameZh: "新有限公司" }),
    );
    expect(details).toContainEqual({ label: "新中文名稱", value: "新有限公司" });
  });

  it("marks terminal states read-only", () => {
    expect(buildCorporateChangeGuidance(request({ status: "Completed" })).kind).toBe("none");
    expect(buildCorporateChangeGuidance(request({ status: "Cancelled" })).kind).toBe("none");
  });

  it("derives a primary value and specific details without losing fields", () => {
    const transfer = request({
      changeType: "share_transfer",
      sharesTransferred: 1000,
      consideration: 100000,
      stampDutyAmount: 200,
      transfereeNewShareholderName: "New Holder Limited",
    });
    expect(primaryCorporateChangeValue(transfer)).toBe("1,000 股");
    expect(corporateChangeSpecificDetails(transfer)).toEqual(
      expect.arrayContaining([
        { label: "轉讓股份", value: "1,000 股" },
        { label: "代價", value: "HK$100,000" },
        { label: "承讓人", value: "New Holder Limited" },
      ]),
    );
  });
});
