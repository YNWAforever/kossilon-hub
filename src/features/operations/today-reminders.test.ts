import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import { buildReminderPreview, type AnnualReminderPreviewCandidate } from "./reminder-preview";
import { getTodayReminderDecisionsForActor, type TodayCandidate } from "./today-reminders";
import { todayReminderRequest } from "./today-reminders-server";

const staff: AuthenticatedActor = {
  active: true,
  role: "Staff",
  teamId: "east",
  userId: "owner",
  authUserId: "account",
};
const id = "d1290afe-9dc2-4cec-b89e-719b1a191651";
const other = "4469383f-3df6-4bba-b269-7875639ac478";
const annual: AnnualReminderPreviewCandidate = {
  kind: "annual_return",
  referenceId: id,
  companyId: "hidden-company",
  companyName: "Private name",
  dueDate: "2026-12-20",
  firedMilestones: [],
  checklist: [{ required: true, status: "Missing" }],
  contact: { email: "secretary@example.test", phone: "+85290000001" },
};
const env = {
  now: new Date("2026-12-12T16:00:00Z"),
  channels: { email: true, whatsapp: false },
  portalOriginAvailable: true,
};
const input = { caseIds: [id] };
function decide(rows: TodayCandidate[], options = env) {
  return getTodayReminderDecisionsForActor(staff, input, {
    ...options,
    read: async () => rows,
  });
}

describe("Today's page of reminder decisions", () => {
  it("reports eligibility only, without any company, contact or delivery fields", async () => {
    expect(await decide([annual])).toEqual([{ caseId: id, status: "eligible", channel: "email" }]);
  });

  it.each([
    [null, env, "no_primary_contact"],
    [{ email: " ", phone: null }, env, "unreachable_primary_contact"],
    [{ email: null, phone: "555" }, env, "no_configured_channel"],
    [annual.contact, { ...env, portalOriginAvailable: false }, "no_portal_origin"],
  ] as const)("keeps the Operations skip reason for %j", async (contact, options, reason) => {
    const candidate = { ...annual, contact };
    const operations = buildReminderPreview({
      ...options,
      businessDate: "2026-12-13",
      candidates: [candidate],
    });
    expect(operations.rows[0].reason).toBe(reason);
    expect(await decide([candidate], options)).toEqual([{ caseId: id, status: "skipped", reason }]);
  });

  it("changes milestone at Hong Kong midnight and distinguishes spent from rejected", async () => {
    const spent: TodayCandidate = { ...annual, firedMilestones: ["2_week"] };
    expect(await decide([spent], { ...env, now: new Date("2026-12-12T15:59:59Z") })).toEqual([
      { caseId: id, status: "none" },
    ]);
    expect(await decide([spent])).toEqual([{ caseId: id, status: "eligible", channel: "email" }]);
    expect(
      await decide([
        {
          ...annual,
          firedMilestones: ["1_week"],
          checklist: [{ required: true, status: "Rejected" }],
        },
      ]),
    ).toEqual([{ caseId: id, status: "requires_review" }]);
    expect(
      await decide([{ ...annual, checklist: [{ required: true, status: "Received" }] }]),
    ).toEqual([{ caseId: id, status: "none" }]);
  });

  it("separates a confirmed import exclusion from an incomplete or ambiguous read", async () => {
    expect(await decide([{ kind: "historical", referenceId: id }])).toEqual([
      { caseId: id, status: "historical" },
    ]);
    for (const rows of [
      [],
      [annual, annual],
      [{ ...annual, referenceId: other }],
      [{ ...annual, checklist: [] }],
    ]) {
      expect(await decide(rows)).toEqual([{ caseId: id, status: "unknown" }]);
    }
  });

  it("reads a scoped page only once and preserves request order on a partial match", async () => {
    const read = vi.fn(async () => [annual]);
    const result = await getTodayReminderDecisionsForActor(
      staff,
      { caseIds: [other, id], q: "Harbour" },
      { ...env, read },
    );
    expect(result).toEqual([
      { caseId: other, status: "unknown" },
      { caseId: id, status: "eligible", channel: "email" },
    ]);
    expect(read).toHaveBeenCalledExactlyOnceWith({
      businessDate: "2026-12-13",
      filters: { teamId: "east", visibleToUserId: "owner", q: "Harbour", caseIds: [other, id] },
    });
  });

  it("accepts at most 50 distinct case IDs without client-supplied access filters", () => {
    const caseIds = Array.from({ length: 50 }, () => crypto.randomUUID());
    caseIds[0] = "30000000-0000-0000-0000-000000000001";
    expect(todayReminderRequest.parse({ caseIds }).caseIds).toHaveLength(50);
    for (const data of [
      { caseIds: [] },
      { caseIds: [...caseIds, other] },
      { caseIds: [id, id] },
      { caseIds: [id, id.toUpperCase()] },
      { caseIds: ["bad"] },
      { ...input, teamId: "east" },
    ]) {
      expect(todayReminderRequest.safeParse(data).success).toBe(false);
    }
  });

  it("rejects clients, inactive users and unassigned staff before reading", async () => {
    const read = vi.fn(async () => [annual]);
    for (const actor of [
      { ...staff, role: "Client" as const },
      { ...staff, role: "Admin" as const, active: false },
      { ...staff, teamId: null },
    ]) {
      await expect(
        getTodayReminderDecisionsForActor(actor, input, { ...env, read }),
      ).rejects.toThrow(/Forbidden/);
    }
    expect(read).not.toHaveBeenCalled();
  });
});
