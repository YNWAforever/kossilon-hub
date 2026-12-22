import { describe, expect, it } from "vitest";

import type { AnnualReturnCase } from "./types";
import { buildAnnualCaseGuidance } from "./case-guidance";

const baseCase: AnnualReturnCase = {
  readiness: {
    sourceVersion: "a".repeat(32),
    readyToPrepare: true,
    readyForApproval: true,
    readyToTransmit: false,
    manifestPayload: null,
    blockers: [],
  },
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "22222222-2222-4222-8222-222222222222",
  companyTeamId: "33333333-3333-4333-8333-333333333333",
  companyName: "Example Company Limited",
  returnYear: 2026,
  madeUpDate: "2026-06-30",
  filingDueDate: "2026-08-12",
  currentStatus: "Payment received",
  riskLevel: "green",
  ownerId: "44444444-4444-4444-8444-444444444444",
  ownerName: "Mei Lam",
  reviewerId: null,
  reviewerName: null,
  remindersSent: 0,
  filingReference: null,
  confirmationDocumentId: null,
  lockedAt: null,
  completedAt: null,
  checklist: [
    {
      id: "55555555-5555-4555-8555-555555555555",
      caseId: "11111111-1111-4111-8111-111111111111",
      itemLabel: "Signed NAR1",
      required: true,
      status: "Verified",
      dueDate: "2026-08-01",
      receivedAt: "2026-07-10T00:00:00.000Z",
      verifiedAt: "2026-07-11T00:00:00.000Z",
      documentId: "66666666-6666-4666-8666-666666666666",
    },
  ],
  payment: {
    id: "77777777-7777-4777-8777-777777777777",
    caseId: "11111111-1111-4111-8111-111111111111",
    invoiceNumber: "INV-1",
    amount: 1800,
    currency: "HKD",
    status: "Payment received",
    dueDate: "2026-08-01",
    paidAt: "2026-07-11T00:00:00.000Z",
    paymentProofDocumentId: "88888888-8888-4888-8888-888888888888",
  },
};

describe("annual return guidance", () => {
  it("offers packet preparation from Payment received when the current evidence is ready", () => {
    const guidance = buildAnnualCaseGuidance(baseCase, { today: "2026-08-01" });
    expect(guidance.kind).toBe("packet");
    expect(guidance.packetReady).toBe(true);
    expect(guidance.steps[2]?.state).toBe("current");
    expect(guidance.dueLabel).toBe("尚餘 11 日");
  });

  it("prioritises checklist work over payment work", () => {
    const guidance = buildAnnualCaseGuidance({
      ...baseCase,
      checklist: [{ ...baseCase.checklist[0]!, status: "Received" }],
      payment: { ...baseCase.payment!, status: "Payment pending" },
      readiness: { ...baseCase.readiness!, readyToPrepare: false },
    });
    expect(guidance.kind).toBe("documents");
    expect(guidance.steps[0]?.state).toBe("current");
    expect(guidance.steps[1]?.state).toBe("upcoming");
  });

  it("focuses payment when documents are complete", () => {
    const guidance = buildAnnualCaseGuidance({
      ...baseCase,
      payment: { ...baseCase.payment!, status: "Payment pending" },
    });
    expect(guidance.kind).toBe("payment");
    expect(guidance.steps[0]?.state).toBe("done");
    expect(guidance.steps[1]?.state).toBe("current");
  });

  it("does not recommend receipt acceptance before the case is marked Filed", () => {
    for (const currentStatus of ["NAR1 prepared", "Signature pending", "Ready to file"] as const) {
      const guidance = buildAnnualCaseGuidance({ ...baseCase, currentStatus });
      expect(guidance.kind).toBe("status");
      expect(guidance.title).not.toContain("接納");
      expect(guidance.description).toContain("已遞交");
    }

    const filed = buildAnnualCaseGuidance({ ...baseCase, currentStatus: "Filed" });
    expect(filed.kind).toBe("receipt");
    expect(filed.title).toBe("接納遞交回條");
    expect(filed.steps[3]?.state).toBe("current");
  });

  it.each([
    { filingReference: "REF", confirmationDocumentId: null },
    { filingReference: null, confirmationDocumentId: baseCase.payment!.paymentProofDocumentId },
    { filingReference: "REF", confirmationDocumentId: "invalid" },
  ])("treats a partially registered receipt pair as review, never acceptance: %j", (pair) => {
    const guidance = buildAnnualCaseGuidance({
      ...baseCase,
      currentStatus: "Filed",
      ...pair,
    });
    expect(guidance.kind).toBe("review");
    expect(guidance.receiptPartial).toBe(true);
    expect(guidance.title).toBe("核對回條登記");
    expect(guidance.blockers).toEqual([]);
    expect(guidance.steps[3]?.state).toBe("current");
  });

  it("never treats checklist labels alone as ready when readiness evidence is missing", () => {
    const guidance = buildAnnualCaseGuidance({
      ...baseCase,
      readiness: {
        ...baseCase.readiness!,
        readyToPrepare: false,
        blockers: [
          {
            code: "required_evidence_unverified",
            stage: "prepare",
            message: "Signed NAR1 欠當前版本、安全掃描或人手覆核證據。",
            action: `/annual-returns/${baseCase.id}`,
          },
        ],
      },
    });
    expect(guidance.kind).toBe("documents");
    expect(guidance.description).toContain("欠當前版本");
    expect(guidance.packetReady).toBe(false);
  });

  it("treats an unknown readiness snapshot as review work", () => {
    const guidance = buildAnnualCaseGuidance({ ...baseCase, readiness: undefined });
    expect(guidance.kind).toBe("review");
    expect(guidance.steps[0]?.state).toBe("current");
    expect(guidance.steps[1]?.state).toBe("upcoming");
  });

  it("reviews approval or stale package blockers before prepared cases move forward", () => {
    const approval = buildAnnualCaseGuidance({
      ...baseCase,
      currentStatus: "NAR1 prepared",
      readiness: {
        ...baseCase.readiness!,
        readyForApproval: false,
        blockers: [
          {
            code: "missing-human-decision",
            stage: "approval",
            message: "套件尚有項目未經人手覆核。",
            action: "/documents",
          },
        ],
      },
    });
    expect(approval.kind).toBe("review");
    expect(approval.blockers).toHaveLength(1);

    const stale = buildAnnualCaseGuidance({
      ...baseCase,
      currentStatus: "Ready to file",
      readiness: {
        ...baseCase.readiness!,
        blockers: [
          {
            code: "package_approval_stale",
            stage: "transmit",
            message: "文件或需求已更新，舊套件批准不適用。",
            action: "/documents",
          },
        ],
      },
    });
    expect(stale.kind).toBe("review");
    expect(stale.title).toBe("先重新核對套件批准");
    expect(stale.blockers[0]?.code).toBe("package_approval_stale");
  });

  it("guides a status update when evidence is ahead of the recorded case state", () => {
    const guidance = buildAnnualCaseGuidance({ ...baseCase, currentStatus: "Documents pending" });
    expect(guidance.kind).toBe("status");
    expect(guidance.title).toBe("更新案件狀態");
    expect(guidance.steps[2]?.state).toBe("current");
  });

  it("stops offering actions when the case is locked, completed or receipted", () => {
    expect(buildAnnualCaseGuidance({ ...baseCase, lockedAt: "2026-08-01T00:00:00Z" }).kind).toBe(
      "none",
    );
    expect(buildAnnualCaseGuidance({ ...baseCase, currentStatus: "Completed" }).kind).toBe("none");
    const receipted = buildAnnualCaseGuidance({
      ...baseCase,
      currentStatus: "Filed",
      filingReference: "NAR1-2026-001",
      confirmationDocumentId: baseCase.payment!.paymentProofDocumentId,
    });
    expect(receipted.kind).toBe("none");
    expect(receipted.title).toBe("回條已登記");
  });

  it("does not call a completed case overdue", () => {
    const guidance = buildAnnualCaseGuidance(
      { ...baseCase, currentStatus: "Completed", lockedAt: "2026-08-10T00:00:00.000Z" },
      { today: "2026-12-22" },
    );
    expect(guidance.dueLabel).toBe("");
    expect(guidance.urgency).toBe("normal");
  });

  it("reports overdue urgency using the operation date", () => {
    const guidance = buildAnnualCaseGuidance(baseCase, { today: "2026-08-13" });
    expect(guidance.urgency).toBe("overdue");
    expect(guidance.dueLabel).toBe("已逾期 1 日");
  });
});
