import { describe, expect, it } from "vitest";
import type { CaseBusinessContext } from "./assignment-labels";
import {
  groupQueueTriage,
  primaryTriageGroup,
  receiptExceptionSummary,
  summarizeQueueWorkload,
  triageSignals,
  type QueueTriageItem,
} from "./triage";

function context(overrides: Partial<CaseBusinessContext> = {}): CaseBusinessContext {
  return {
    filingDueDate: "2026-11-01",
    sourceVersion: "v1",
    blockers: [],
    receiptExceptions: null,
    ...overrides,
  };
}

function item(overrides: Partial<QueueTriageItem> = {}): QueueTriageItem {
  return {
    id: "work",
    ownerId: "10000000-0000-0000-0000-000000000001",
    ownerName: "Amy Chan",
    ownerTeamName: "Team A",
    status: "open",
    escalationState: "none",
    businessContext: context(),
    ...overrides,
  };
}

describe("guided queue triage", () => {
  it("assigns each item once by highest-priority authoritative signal", () => {
    const receipt = item({
      id: "receipt",
      ownerId: null,
      escalationState: "breach",
      businessContext: context({
        receiptExceptions: { unreconciled: 1, rejected: 0, unknown: 0 },
        blockers: [
          {
            code: "required_document_missing",
            stage: "prepare",
            message: "Missing document",
            action: "/documents",
          },
        ],
      }),
    });
    const overdue = item({
      id: "overdue",
      ownerId: null,
      escalationState: "breach",
      businessContext: context({
        blockers: [
          {
            code: "payment_not_received",
            stage: "prepare",
            message: "Payment missing",
            action: "/payments",
          },
        ],
      }),
    });
    const unassigned = item({
      id: "unassigned",
      ownerId: null,
      businessContext: context({
        blockers: [
          {
            code: "required_document_missing",
            stage: "prepare",
            message: "Missing document",
            action: "/documents",
          },
        ],
      }),
    });
    const clientDocument = item({
      id: "client-document",
      businessContext: context({
        blockers: [
          {
            code: "required_document_missing",
            stage: "prepare",
            message: "Missing document",
            action: "/documents",
          },
        ],
      }),
    });
    const clientPayment = item({
      id: "client-payment",
      businessContext: context({
        blockers: [
          {
            code: "payment_not_received",
            stage: "prepare",
            message: "Payment missing",
            action: "/payments",
          },
        ],
      }),
    });
    const internal = item({
      id: "internal",
      businessContext: context({
        blockers: [
          {
            code: "internal_review_pending",
            stage: "prepare",
            message: "Awaiting internal review",
            action: "/documents",
          },
        ],
      }),
    });
    const closed = item({
      id: "closed",
      status: "completed",
      escalationState: "breach",
      businessContext: context({
        receiptExceptions: { unreconciled: 1, rejected: 1, unknown: 1 },
      }),
    });

    expect(primaryTriageGroup(receipt)).toBe("receipt_exception");
    expect(primaryTriageGroup(overdue)).toBe("overdue");
    expect(primaryTriageGroup(unassigned)).toBe("unassigned");
    expect(primaryTriageGroup(clientDocument)).toBe("client_waiting");
    expect(primaryTriageGroup(clientPayment)).toBe("client_waiting");
    expect(primaryTriageGroup(internal)).toBe("firm_work");
    expect(primaryTriageGroup(closed)).toBe("firm_work");

    expect(triageSignals(overdue)).toMatchObject({
      overdue: true,
      unassigned: true,
      clientWaiting: true,
    });
    const groups = groupQueueTriage([
      receipt,
      overdue,
      unassigned,
      clientDocument,
      clientPayment,
      internal,
      closed,
    ]);
    expect(Object.fromEntries(groups.map((group) => [group.key, group.count]))).toEqual({
      receipt_exception: 1,
      overdue: 1,
      unassigned: 1,
      client_waiting: 2,
      firm_work: 2,
    });
    expect(groups.flatMap((group) => group.items.map((entry) => entry.id))).toHaveLength(7);
  });

  it("never infers client waiting or receipt problems from missing or internal context", () => {
    const unknown = item({ businessContext: null });
    const internal = item({
      businessContext: context({
        blockers: [
          {
            code: "required_evidence_unverified",
            stage: "prepare",
            message: "Evidence still needs firm review",
            action: "/documents",
          },
        ],
      }),
    });
    const zeroReceipt = item({
      businessContext: context({
        receiptExceptions: { unreconciled: 0, rejected: 0, unknown: 0 },
      }),
    });
    expect(primaryTriageGroup(unknown)).toBe("firm_work");
    expect(primaryTriageGroup(internal)).toBe("firm_work");
    expect(primaryTriageGroup(zeroReceipt)).toBe("firm_work");
    expect(receiptExceptionSummary(unknown.businessContext)).toBeNull();
    expect(receiptExceptionSummary(zeroReceipt.businessContext)).toBeNull();
  });

  it("summarizes receipt exception facts without treating awaiting manual handoff as an exception", () => {
    expect(
      receiptExceptionSummary(
        context({
          receiptExceptions: { unreconciled: 2, rejected: 1, unknown: 3 },
        }),
      ),
    ).toBe("待核對回件 2 · 被拒或部分回件 1 · 派送結果不明 3");
  });
});

describe("page-scoped workload summary", () => {
  it("groups by owner and team, distinguishes namesakes, and keeps unassigned work out of team totals", () => {
    const summary = summarizeQueueWorkload([
      item({
        id: "one",
        ownerId: "10000000-0000-0000-0000-000000000001",
        escalationState: "breach",
      }),
      item({
        id: "two",
        ownerId: "10000000-0000-0000-0000-000000000001",
        escalationState: "warning",
      }),
      item({
        id: "namesake",
        ownerId: "20000000-0000-0000-0000-000000000002",
        ownerName: "Amy Chan",
        ownerTeamName: "Team A",
      }),
      item({
        id: "team-b",
        ownerId: "30000000-0000-0000-0000-000000000003",
        ownerName: "Iris Wong",
        ownerTeamName: "Team B",
      }),
      item({
        id: "unknown-team",
        ownerId: "40000000-0000-0000-0000-000000000004",
        ownerName: "Calvin Ho",
        ownerTeamName: null,
      }),
      item({
        id: "unassigned",
        ownerId: null,
        ownerName: null,
        ownerTeamName: null,
      }),
    ]);

    expect(summary.total).toBe(6);
    expect(summary.unassigned).toBe(1);
    expect(summary.owners).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "10000000-0000-0000-0000-000000000001",
          total: 2,
          overdue: 1,
          atRisk: 1,
          label: expect.stringContaining("· 0001"),
        }),
        expect.objectContaining({
          key: "20000000-0000-0000-0000-000000000002",
          total: 1,
          label: expect.stringContaining("· 0002"),
        }),
        expect.objectContaining({
          key: "unassigned",
          unassigned: true,
          total: 1,
          label: "未分配",
        }),
      ]),
    );
    expect(summary.teams).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Team A", total: 3, overdue: 1, atRisk: 1 }),
        expect.objectContaining({ label: "Team B", total: 1 }),
        expect.objectContaining({ label: "團隊待補", total: 1 }),
      ]),
    );
    expect(summary.teams.reduce((total, team) => total + team.total, 0)).toBe(
      summary.total - summary.unassigned,
    );
  });
});
