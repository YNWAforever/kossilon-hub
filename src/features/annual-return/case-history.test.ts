import { describe, expect, it } from "vitest";
import {
  describeCaseHistoryEntry,
  mergeCaseHistory,
  type AssignmentEventRow,
  type AuditEventRow,
} from "./case-history";

const baseAuditRow: AuditEventRow = {
  id: "a1000000-0000-0000-0000-000000000001",
  actor_id: "20000000-0000-0000-0000-000000000001",
  actor_name: "Amy Chan",
  actor_role: "Staff",
  action: "add_note",
  result: "succeeded",
  summary: "Note added.",
  metadata: {},
  created_at: "2026-08-01T09:00:00.000Z",
};

const baseAssignmentRow: AssignmentEventRow = {
  id: "b1000000-0000-0000-0000-000000000001",
  work_item_id: "c1000000-0000-0000-0000-000000000001",
  previous_assignee_id: "20000000-0000-0000-0000-000000000001",
  previous_assignee_name: "Amy Chan",
  assigned_to_id: "20000000-0000-0000-0000-000000000002",
  assigned_to_name: "Ken Wong",
  assigned_by_id: "20000000-0000-0000-0000-000000000003",
  assigned_by_name: "Mei Lam",
  decision: "manual",
  override_reason: null,
  recommendation_rank: null,
  recommendation_score: null,
  recommendation_factors: {},
  created_at: "2026-08-02T09:00:00.000Z",
};

describe("mergeCaseHistory", () => {
  it("sorts audit and assignment entries together, newest first", () => {
    const older = { ...baseAuditRow, created_at: "2026-08-01T09:00:00.000Z" };
    const newer = { ...baseAssignmentRow, created_at: "2026-08-02T09:00:00.000Z" };

    const merged = mergeCaseHistory([older], [newer]);

    expect(merged).toHaveLength(2);
    expect(merged[0]).toMatchObject({ kind: "assignment", id: newer.id });
    expect(merged[1]).toMatchObject({ kind: "audit", id: older.id });
  });

  it("maps an audit row to a fully-shaped audit entry", () => {
    const [entry] = mergeCaseHistory([baseAuditRow], []);

    expect(entry).toEqual({
      kind: "audit",
      id: baseAuditRow.id,
      createdAt: "2026-08-01T09:00:00.000Z",
      actorId: baseAuditRow.actor_id,
      actorName: baseAuditRow.actor_name,
      actorRole: baseAuditRow.actor_role,
      action: baseAuditRow.action,
      result: baseAuditRow.result,
      summary: baseAuditRow.summary,
      metadata: baseAuditRow.metadata,
    });
  });

  it("maps an assignment row to a fully-shaped assignment entry", () => {
    const [entry] = mergeCaseHistory([], [baseAssignmentRow]);

    expect(entry).toEqual({
      kind: "assignment",
      id: baseAssignmentRow.id,
      createdAt: "2026-08-02T09:00:00.000Z",
      workItemId: baseAssignmentRow.work_item_id,
      previousAssigneeId: baseAssignmentRow.previous_assignee_id,
      previousAssigneeName: baseAssignmentRow.previous_assignee_name,
      assignedToId: baseAssignmentRow.assigned_to_id,
      assignedToName: baseAssignmentRow.assigned_to_name,
      assignedById: baseAssignmentRow.assigned_by_id,
      assignedByName: baseAssignmentRow.assigned_by_name,
      decision: baseAssignmentRow.decision,
      overrideReason: baseAssignmentRow.override_reason,
      recommendationRank: baseAssignmentRow.recommendation_rank,
      recommendationScore: baseAssignmentRow.recommendation_score,
      recommendationFactors: baseAssignmentRow.recommendation_factors,
    });
  });

  it("accepts a Date object for created_at", () => {
    const [entry] = mergeCaseHistory(
      [{ ...baseAuditRow, created_at: new Date("2026-08-01T09:00:00.000Z") }],
      [],
    );

    expect(entry.createdAt).toBe("2026-08-01T09:00:00.000Z");
  });

  it("coerces the numeric string postgres returns for recommendation_score into a number", () => {
    const [entry] = mergeCaseHistory(
      [],
      [{ ...baseAssignmentRow, recommendation_score: "0.0000" }],
    );

    expect(entry).toMatchObject({ recommendationScore: 0 });
  });

  it("breaks ties on identical timestamps deterministically by id", () => {
    const at = "2026-08-02T09:00:00.000Z";
    const auditRow = {
      ...baseAuditRow,
      id: "a1000000-0000-0000-0000-000000000001",
      created_at: at,
    };
    const assignmentRow = {
      ...baseAssignmentRow,
      id: "b1000000-0000-0000-0000-000000000001",
      created_at: at,
    };

    const merged = mergeCaseHistory([auditRow], [assignmentRow]);

    expect(merged.map((entry) => entry.id)).toEqual([assignmentRow.id, auditRow.id]);
  });
});

describe("describeCaseHistoryEntry", () => {
  const auditActionLabels: Record<AuditEventRow["action"], string> = {
    create_case: "已建立案件",
    assign_owner: "已重新分配負責同事",
    add_note: "已加入備註",
    record_reminder: "已記錄提醒",
    update_checklist: "已更新清單",
    update_payment: "已更新付款",
    update_filing_proof: "已更新遞交證明",
    change_status: "已更改狀態",
    step_back: "已退回上一步",
    complete: "案件已完成",
  };

  it.each(Object.entries(auditActionLabels) as [AuditEventRow["action"], string][])(
    "labels audit action %s as %s",
    (action, label) => {
      const [entry] = mergeCaseHistory([{ ...baseAuditRow, action }], []);

      expect(describeCaseHistoryEntry(entry).label).toBe(label);
    },
  );

  // The stored summaries are English audit evidence and stay as written; the
  // screen describes them in the UI language.
  it.each([
    ["Annual return case created.", "已建立周年申報案件。"],
    ["Case note added.", "已加入備註。"],
    ["Note added.", "已加入備註。"],
    ["Annual return owner assigned.", "已分配負責同事。"],
    ["Annual return reviewer assigned.", "已分配覆核同事。"],
    [
      "Status changed from Upcoming to Client reminder sent.",
      "狀態由「即將開始」改為「已提醒客戶」。",
    ],
    ["Payment status changed to Payment pending.", "付款狀態改為「待付款」。"],
    ["Register of directors marked as Received.", "「Register of directors」已標記為「已收到」。"],
    [
      "Manual WhatsApp reminder logged for Ada Director.",
      "已記錄向 Ada Director 發出的 WhatsApp 提醒。",
    ],
    ["Filing reference and confirmation proof updated.", "已更新遞交編號及回條證明。"],
    ["Payment evidence record.", "已記錄付款證明。"],
    ["Payment evidence review.", "已覆核付款證明。"],
    ["Status changed from Signature pending to Ready to file.", "狀態由「待簽署」改為「可遞交」。"],
    [
      "Status returned from Ready to file to Signature pending. Reason: 簽署頁不符",
      "狀態由「可遞交」退回「待簽署」。原因：簽署頁不符",
    ],
    ["package_approved", "已批准交件套件。"],
    ["package_exported_not_submitted", "已匯出交件套件，尚未提交。"],
    ["manual_submission_attested_no_provider_receipt", "已記錄人手提交，未有系統收據。"],
    ["manual_return_recorded_not_reconciled", "已記錄回件，尚未核對。"],
    ["manual_return_reconciled_not_filing_accepted", "已核對回件，尚未接納為遞交回條。"],
    ["package_withdrawn: 客戶更正地址", "已撤回交件套件：客戶更正地址"],
  ])("describes the stored summary %j in Chinese", (summary, description) => {
    const [entry] = mergeCaseHistory([{ ...baseAuditRow, summary }], []);

    expect(describeCaseHistoryEntry(entry).description).toBe(description);
  });

  it("shows a summary it does not recognise as stored rather than hiding it", () => {
    const [entry] = mergeCaseHistory([{ ...baseAuditRow, summary: "approve_handoff" }], []);

    expect(describeCaseHistoryEntry(entry).description).toBe("approve_handoff");
  });

  it("labels a manual assignment and describes the reassignment", () => {
    const [entry] = mergeCaseHistory([], [baseAssignmentRow]);

    const { label, description } = describeCaseHistoryEntry(entry);
    expect(label).toBe("分配：手動");
    expect(description).toBe("Amy Chan → Ken Wong");
  });

  it("labels an overridden assignment and includes the override reason", () => {
    const [entry] = mergeCaseHistory(
      [],
      [{ ...baseAssignmentRow, decision: "override", override_reason: "Amy is on leave." }],
    );

    const { label, description } = describeCaseHistoryEntry(entry);
    expect(label).toBe("分配：已改選");
    expect(description).toBe("Amy Chan → Ken Wong (Amy is on leave.)");
  });

  it("labels an accepted-recommendation assignment", () => {
    const [entry] = mergeCaseHistory(
      [],
      [{ ...baseAssignmentRow, decision: "accepted_recommendation" }],
    );

    expect(describeCaseHistoryEntry(entry).label).toBe("分配：接納建議");
  });

  it("describes an assignment with no previous assignee as 未分配", () => {
    const [entry] = mergeCaseHistory(
      [],
      [{ ...baseAssignmentRow, previous_assignee_id: null, previous_assignee_name: null }],
    );

    expect(describeCaseHistoryEntry(entry).description).toBe("未分配 → Ken Wong");
  });
});
