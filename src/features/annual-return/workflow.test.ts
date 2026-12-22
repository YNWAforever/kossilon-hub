import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { AnnualReturnStatus } from "./types";
import { toHongKongBusinessDate } from "@/lib/hong-kong-time";
import {
  ANNUAL_RETURN_STATUSES,
  buildReminderDraft,
  calculateFilingDueDate,
  completionBlockers,
  hasRequiredChecklistEvidence,
  hongKongBusinessDate,
  isAllowedStatusTransition,
  nextAnnualReturnBasisDate,
  offsetDateOnly,
  riskForCase,
  shouldGenerateCase,
  stepBackTarget,
} from "./workflow";
import type { AnnualReturnCase, AnnualReturnChecklistItem } from "./types";

const baseCase: AnnualReturnCase = {
  id: "case-1",
  companyId: "company-1",
  companyTeamId: "team-1",
  companyName: "Harbour Trading Ltd",
  returnYear: 2026,
  madeUpDate: "2026-07-01",
  filingDueDate: "2026-08-12",
  currentStatus: "Documents pending",
  riskLevel: "green",
  ownerId: "user-1",
  ownerName: "Amy Chan",
  reviewerId: null,
  reviewerName: null,
  remindersSent: 0,
  filingReference: null,
  confirmationDocumentId: null,
  lockedAt: null,
  completedAt: null,
  checklist: [
    {
      id: "item-1",
      caseId: "case-1",
      itemLabel: "Signed NAR1 form",
      required: true,
      status: "Missing",
      dueDate: "2026-08-05",
      receivedAt: null,
      verifiedAt: null,
      documentId: null,
    },
  ],
  payment: {
    id: "payment-1",
    caseId: "case-1",
    invoiceNumber: "INV-2026-001",
    amount: 3800,
    currency: "HKD",
    status: "Payment pending",
    dueDate: "2026-08-01",
    paidAt: null,
    paymentProofDocumentId: null,
  },
};

const readyCase: AnnualReturnCase = {
  ...baseCase,
  currentStatus: "Filed",
  filingReference: "CR-NAR1-2026-0001",
  confirmationDocumentId: "doc-confirmation",
  checklist: [
    {
      ...baseCase.checklist[0],
      status: "Verified",
      receivedAt: "2026-07-20T09:00:00.000Z",
      verifiedAt: "2026-07-21T09:00:00.000Z",
      documentId: "doc-1",
    },
  ],
  payment: {
    ...baseCase.payment!,
    status: "Payment received",
    paidAt: "2026-07-21T10:00:00.000Z",
    paymentProofDocumentId: "doc-proof",
  },
};

describe("annual return workflow", () => {
  it("calculates the filing due date as 42 days after the basis date", () => {
    expect(calculateFilingDueDate("2026-07-01")).toBe("2026-08-12");
  });

  it("offsets a date-only string forward and backward", () => {
    expect(offsetDateOnly("2026-08-12", -14)).toBe("2026-07-29");
    expect(offsetDateOnly("2026-07-01", 42)).toBe("2026-08-12");
  });

  it("generates cases when the filing due date is 90 days away or overdue", () => {
    expect(shouldGenerateCase("2026-08-12", "2026-05-13")).toBe(false);
    expect(shouldGenerateCase("2026-08-12", "2026-05-14")).toBe(true);
    expect(shouldGenerateCase("2026-08-12", "2026-08-13")).toBe(true);
  });

  it("uses 60, 30, 14, 7, and overdue risk thresholds", () => {
    expect(riskForCase(baseCase, "2026-06-13")).toBe("green");
    expect(riskForCase(baseCase, "2026-07-13")).toBe("yellow");
    expect(riskForCase(baseCase, "2026-07-29")).toBe("orange");
    expect(riskForCase(baseCase, "2026-08-05")).toBe("red");
    expect(riskForCase(baseCase, "2026-08-13")).toBe("red");
  });

  it("allows only forward lifecycle transitions for normal staff flow", () => {
    expect(isAllowedStatusTransition("Upcoming", "Client reminder sent")).toBe(true);
    expect(isAllowedStatusTransition("Payment pending", "Payment received")).toBe(true);
    expect(isAllowedStatusTransition("Payment received", "Documents pending")).toBe(false);
    expect(isAllowedStatusTransition("Completed", "Filed")).toBe(false);
  });

  it("steps back only while the return is being signed or readied", () => {
    expect(stepBackTarget("Signature pending")).toBe("NAR1 prepared");
    expect(stepBackTarget("Ready to file")).toBe("Signature pending");
    for (const status of ANNUAL_RETURN_STATUSES.filter(
      (item) => item !== "Signature pending" && item !== "Ready to file",
    ))
      expect(stepBackTarget(status)).toBeNull();
  });

  it("exposes the approved status lifecycle in order", () => {
    expect(ANNUAL_RETURN_STATUSES).toEqual([
      "Upcoming",
      "Client reminder sent",
      "Documents pending",
      "Documents received",
      "Payment pending",
      "Payment received",
      "NAR1 prepared",
      "Signature pending",
      "Ready to file",
      "Filed",
      "Completed",
    ]);
  });

  it("blocks completion until evidence is present", () => {
    expect(completionBlockers(baseCase).map((b) => b.code)).toEqual([
      "required_checklist_unverified",
      "payment_not_received",
      "filing_reference_missing",
      "confirmation_document_missing",
    ]);
  });

  it("blocks completion when payment proof is missing", () => {
    const missingPaymentProof: AnnualReturnCase = {
      ...readyCase,
      payment: {
        ...readyCase.payment!,
        paymentProofDocumentId: null,
      },
    };

    expect(completionBlockers(missingPaymentProof).map((b) => b.code)).toEqual([
      "payment_proof_missing",
    ]);
  });

  it("allows completion when required evidence is present", () => {
    expect(completionBlockers(readyCase)).toEqual([]);
  });

  it("blocks completion when verified checklist evidence fields are missing", () => {
    const missingEvidence: AnnualReturnCase = {
      ...readyCase,
      checklist: [
        {
          ...readyCase.checklist[0],
          receivedAt: null,
          verifiedAt: null,
          documentId: null,
        },
      ],
    };

    expect(completionBlockers(missingEvidence).map((b) => b.code)).toEqual([
      "required_checklist_unverified",
    ]);
  });

  it("blocks completion when filing evidence identifiers are blank", () => {
    const blankFilingEvidence: AnnualReturnCase = {
      ...readyCase,
      filingReference: "   ",
      confirmationDocumentId: "\t",
    };

    expect(completionBlockers(blankFilingEvidence).map((b) => b.code)).toEqual([
      "filing_reference_missing",
      "confirmation_document_missing",
    ]);
  });

  it("keeps filed and completed cases green after the due date when evidence is complete", () => {
    expect(riskForCase(readyCase, "2026-08-13")).toBe("green");
    expect(
      riskForCase(
        {
          ...readyCase,
          currentStatus: "Completed",
        },
        "2026-08-13",
      ),
    ).toBe("green");
  });

  it("builds a staff-copyable Traditional Chinese reminder draft", () => {
    const draft = buildReminderDraft(baseCase, "Ada Chan", "2026-07-13");
    expect(draft).toContain("Ada Chan");
    expect(draft).toContain("Harbour Trading Ltd");
    expect(draft).toContain("2026-08-12");
    expect(draft).toContain("Signed NAR1 form");
    expect(draft).toContain("距離現時尚餘 30 天");
  });

  it("does not ask for outstanding items when required documents are complete", () => {
    const draft = buildReminderDraft(readyCase, "Ada Chan", "2026-07-13");
    expect(draft).not.toContain("我們已為貴公司準備申報文件");
    expect(draft).toContain("貴公司提供的文件已經齊備");
  });

  it("falls back to the generic company honorific when no contact name is resolved", () => {
    const draft = buildReminderDraft(baseCase, "貴公司", "2026-07-13");
    expect(draft).toContain("貴公司 您好，我是高仕輪企業服務。");
    expect(draft).not.toContain("undefined");
    expect(draft).not.toContain("null");
  });

  it("renders an overdue case as days-overdue rather than a negative day count", () => {
    const draft = buildReminderDraft(baseCase, "Ada Chan", "2026-08-20");
    expect(draft).toContain("已逾期 8 天");
    expect(draft).not.toContain("-8");
  });

  it("adds the protected client portal link when the deployment has one", () => {
    const link = "https://app.kossilon.test/portal?caseId=case-1";
    const draft = buildReminderDraft(baseCase, "Ada Chan", "2026-07-13", link);
    expect(draft).toContain("您可登入客戶專區查看申報進度及提交所需文件：");
    expect(draft).toContain(link);
  });

  it("omits the link section entirely when no origin is configured", () => {
    const draft = buildReminderDraft(baseCase, "Ada Chan", "2026-07-13", null);
    expect(draft).not.toContain("客戶專區");
    expect(draft).not.toContain("undefined");
    expect(draft).not.toContain("null");
  });

  it("composes from the narrow locked snapshot, not the hydrated case", () => {
    // ReminderDraftCase = the three fields the text is allowed to read. The
    // object below is structurally a Pick, which is what the sweep now passes.
    const locked = {
      companyName: baseCase.companyName,
      filingDueDate: baseCase.filingDueDate,
      checklist: baseCase.checklist,
    };
    const draft = buildReminderDraft(locked, "Ada Chan", "2026-07-13");
    expect(draft).toContain("Harbour Trading Ltd");
    expect(draft).toContain("2026-08-12");
    expect(draft).toContain("Signed NAR1 form");
  });

  it("treats an empty checklist as unknown, not as everything received", () => {
    const draft = buildReminderDraft({ ...baseCase, checklist: [] }, "Ada Chan", "2026-07-13");

    expect(draft).toContain("尚未收到貴公司的文件清單");
    expect(draft).toContain("查看申報詳情");
    expect(draft).not.toContain("已經齊備");
  });
});

describe("hongKongBusinessDate", () => {
  it("returns the Hong Kong calendar date regardless of the caller's timezone", () => {
    // 2026-07-30T17:30:00Z is 2026-07-31 01:30 in Hong Kong (UTC+8).
    expect(hongKongBusinessDate(new Date("2026-07-30T17:30:00.000Z"))).toBe("2026-07-31");
  });

  it("does not roll over before Hong Kong midnight", () => {
    // 2026-07-30T15:59:00Z is 2026-07-30 23:59 in Hong Kong.
    expect(hongKongBusinessDate(new Date("2026-07-30T15:59:00.000Z"))).toBe("2026-07-30");
  });

  it("zero-pads single-digit months and days", () => {
    expect(hongKongBusinessDate(new Date("2026-01-05T04:00:00.000Z"))).toBe("2026-01-05");
  });
});

describe("package scripts", () => {
  it("does not point database commands at missing script files", () => {
    const packageJson = JSON.parse(
      readFileSync(resolve(process.cwd(), "package.json"), "utf8"),
    ) as { scripts?: Record<string, string> };
    const scripts = packageJson.scripts ?? {};

    const databaseScripts = [
      ["db:migrate", "scripts/db-migrate.ts"],
      ["db:seed", "scripts/db-seed-annual-return.ts"],
    ] as const;

    for (const [scriptName, scriptPath] of databaseScripts) {
      if (scripts[scriptName]) {
        expect(scripts[scriptName]).toBe(`bun ${scriptPath}`);
        expect(existsSync(resolve(process.cwd(), scriptPath))).toBe(true);
      } else {
        expect(existsSync(resolve(process.cwd(), scriptPath))).toBe(false);
      }
    }
  });

  it("keeps annual return seed idempotency aligned with database natural keys", () => {
    const seedScript = readFileSync(
      resolve(process.cwd(), "scripts/db-seed-annual-return.ts"),
      "utf8",
    );

    expect(seedScript).toContain("Reserved fixture UUID ranges");
    expect(seedScript).toContain("on conflict (company_id, return_year)");
    expect(seedScript).toContain("returning company_id, id");
    expect(seedScript).toContain("on conflict (case_id)");
    expect(seedScript).toContain("returning case_id, id");
  });
});

describe("hasRequiredChecklistEvidence", () => {
  const verified: AnnualReturnChecklistItem = {
    id: "44444444-4444-4444-8444-444444444444",
    caseId: "11111111-1111-4111-8111-111111111111",
    itemLabel: "Signed NAR1",
    required: true,
    status: "Verified",
    dueDate: "2026-08-01",
    receivedAt: "2026-07-10T00:00:00.000Z",
    verifiedAt: "2026-07-11T00:00:00.000Z",
    documentId: "55555555-5555-4555-8555-555555555555",
  };

  it("accepts an item that is verified with full evidence", () => {
    expect(hasRequiredChecklistEvidence(verified)).toBe(true);
  });

  it("rejects a Verified item with no document", () => {
    expect(hasRequiredChecklistEvidence({ ...verified, documentId: null })).toBe(false);
  });

  it("rejects a Verified item that was never marked received", () => {
    expect(hasRequiredChecklistEvidence({ ...verified, receivedAt: null })).toBe(false);
  });

  it("rejects an item that is only Received", () => {
    expect(hasRequiredChecklistEvidence({ ...verified, status: "Received" })).toBe(false);
  });
});

describe("isAllowedStatusTransition with an unrecognised status", () => {
  // indexOf returns -1 outside the enum, which made `toIndex === fromIndex + 1`
  // true for an unknown `from` and the first status — so a case whose status had
  // drifted from the enum could be walked back to the start of the workflow.
  it("refuses a transition out of a status that is not in the workflow", () => {
    expect(
      isAllowedStatusTransition("Archived" as AnnualReturnStatus, ANNUAL_RETURN_STATUSES[0]),
    ).toBe(false);
  });

  it("refuses a transition into a status that is not in the workflow", () => {
    expect(
      isAllowedStatusTransition(ANNUAL_RETURN_STATUSES[0], "Archived" as AnnualReturnStatus),
    ).toBe(false);
  });

  it("still allows the ordinary one-step advance", () => {
    expect(isAllowedStatusTransition(ANNUAL_RETURN_STATUSES[0], ANNUAL_RETURN_STATUSES[1])).toBe(
      true,
    );
    expect(isAllowedStatusTransition(ANNUAL_RETURN_STATUSES[1], ANNUAL_RETURN_STATUSES[0])).toBe(
      false,
    );
  });
});

describe("reminder draft day count during the Hong Kong overnight window", () => {
  // The sweep's `now` is rendered straight into 「尚餘 N 天」, a number the client
  // reads and plans around. daysBetween slices the first ten characters, so a
  // raw tick instant between 16:00Z and 24:00Z -- 00:00 to 08:00 in Hong Kong --
  // silently counted from yesterday and overstated the remaining days by one.
  it("counts from the Hong Kong day, not the UTC day, of the tick", () => {
    const tick = "2026-07-05T17:00:00.000Z"; // 2026-07-06 01:00 in Hong Kong.
    const case_ = { ...baseCase, filingDueDate: "2026-07-10" };

    expect(buildReminderDraft(case_, "Ada Chan", toHongKongBusinessDate(tick))).toContain(
      "距離現時尚餘 4 天",
    );
    // What the un-normalised tick produced, kept as the contrast: one day too many.
    expect(buildReminderDraft(case_, "Ada Chan", tick)).toContain("距離現時尚餘 5 天");
  });

  it("flips an overdue case out of the remaining-days phrasing on the right day", () => {
    const tick = "2026-07-10T17:00:00.000Z"; // 2026-07-11 in Hong Kong: one day late.
    const case_ = { ...baseCase, filingDueDate: "2026-07-10" };

    expect(buildReminderDraft(case_, "Ada Chan", toHongKongBusinessDate(tick))).toContain(
      "已逾期 1 天",
    );
  });
});

describe("riskForCase at date boundaries", () => {
  // The mid-month dates the other cases use never exercise the arithmetic that
  // actually breaks: a month that is shorter than the one before it, a leap day,
  // and a year rollover. daysBetween is UTC-midnight based, so all three are
  // plain subtraction -- these pin that they stay so.
  const incomplete = (filingDueDate: string) => ({ ...baseCase, filingDueDate });

  it("treats the due date itself as not yet overdue", () => {
    // daysLeft === 0 is the boundary the red/overdue split turns on: due today
    // is red because evidence is missing, not because the case is late.
    expect(riskForCase(incomplete("2026-07-13"), "2026-07-13")).toBe("red");
    expect(riskForCase(incomplete("2026-07-13"), "2026-07-14")).toBe("red");
    expect(riskForCase({ ...readyCase, filingDueDate: "2026-07-13" }, "2026-07-13")).toBe("green");
  });

  it("counts across a month end", () => {
    // 31 Jan -> 28 Feb is 28 days, inside the 30-day yellow band but outside 14.
    expect(riskForCase(incomplete("2026-02-28"), "2026-01-31")).toBe("yellow");
    expect(riskForCase(incomplete("2026-02-14"), "2026-01-31")).toBe("orange");
  });

  it("counts across a leap day", () => {
    // 2028 is a leap year: 2028-02-20 -> 2028-03-05 is 14 days, not 13.
    expect(riskForCase(incomplete("2028-03-05"), "2028-02-20")).toBe("orange");
    expect(riskForCase(incomplete("2028-02-29"), "2028-02-29")).toBe("red");
  });

  it("counts across a year end", () => {
    // 2026-12-31 -> 2027-01-07 is 7 days: inside the red band, not a negative
    // count from subtracting the calendar year.
    expect(riskForCase(incomplete("2027-01-07"), "2026-12-31")).toBe("red");
    expect(riskForCase(incomplete("2027-01-30"), "2026-12-31")).toBe("yellow");
  });
});

describe("nextAnnualReturnBasisDate", () => {
  it("uses the stored basis date when the company has no case yet", () => {
    expect(nextAnnualReturnBasisDate("2026-07-01", null)).toBe("2026-07-01");
  });

  it("moves to the anniversary after the latest case's return year", () => {
    expect(nextAnnualReturnBasisDate("2026-07-01", 2026)).toBe("2027-07-01");
    expect(nextAnnualReturnBasisDate("2026-07-01", 2029)).toBe("2030-07-01");
  });

  it("never goes earlier than the stored basis date", () => {
    // A historical import for a year before the stored basis does not pull the
    // next return backwards.
    expect(nextAnnualReturnBasisDate("2026-07-01", 2024)).toBe("2026-07-01");
  });

  it("rolls a 29 February anniversary forward the way oneYearLater does", () => {
    expect(nextAnnualReturnBasisDate("2028-02-29", 2028)).toBe("2029-03-01");
    // Computed from the stored date each time, so a leap year lands back on the 29th.
    expect(nextAnnualReturnBasisDate("2028-02-29", 2031)).toBe("2032-02-29");
  });

  it("keeps the 42-day filing window on the rolled basis date", () => {
    expect(calculateFilingDueDate(nextAnnualReturnBasisDate("2026-07-01", 2026))).toBe(
      "2027-08-12",
    );
  });
});
