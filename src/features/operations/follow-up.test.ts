import { describe, expect, it } from "vitest";
import { followUpInput, actionsFor, transition, type FollowUpState } from "./follow-up";

const expectedTeamId = crypto.randomUUID();
const source = { kind: "filing", id: crypto.randomUUID(), companyId: crypto.randomUUID() } as const;
const alice = crypto.randomUUID(),
  bob = crypto.randomUUID();
const open: FollowUpState = {
  revision: 1,
  status: "open",
  assigneeId: alice,
  due: "2026-12-18",
  pending: false,
  requestedBy: null,
};
const manager = { id: bob, manager: true },
  staff = { id: alice, manager: false };
describe("internal follow-up actions", () => {
  it("rejects forged authority, invalid dates, missing notes and ambiguous renewal periods", () => {
    const base = {
      source,
      expectedTeamId,
      revision: 0,
      action: "start",
      assigneeId: alice,
      note: "Read file",
      due: "2026-12-18",
    };
    expect(followUpInput.parse(base)).toMatchObject(base);
    for (const invalid of [
      { manager: true },
      { actorId: alice },
      { note: "  " },
      { note: "x".repeat(1001) },
      { revision: -1 },
      { due: "2026-02-30" },
      { source: { ...source, kind: "renewal" } },
      { source: { ...source, period: "2026-12-18" } },
      { action: "acknowledge" },
    ]) {
      expect(followUpInput.safeParse({ ...base, ...invalid }).success).toBe(false);
    }
  });
  it("requires the recipient to acknowledge and prevents a handover from silently clearing a blocker", () => {
    const hand = transition(
      { ...open, status: "blocked" },
      { source, expectedTeamId, action: "assign", revision: 1, assigneeId: bob, note: "handover" },
      staff,
    );
    expect(hand).toMatchObject({ pending: true, status: "blocked", revision: 2 });
    expect(actionsFor(hand, staff)).not.toContain("acknowledge");
    expect(actionsFor(hand, manager)).not.toContain("complete");
    expect(() =>
      transition(hand, { source, expectedTeamId, revision: 2, action: "acknowledge" }, staff),
    ).toThrow();
    expect(
      transition(hand, { source, expectedTeamId, revision: 2, action: "acknowledge" }, manager),
    ).toMatchObject({ pending: false, status: "blocked" });
  });
  it("allows only another supervisor to resolve a review and preserves the review requester after notes", () => {
    const request = transition(
      open,
      { source, expectedTeamId, revision: 1, action: "requestReview", note: "check" },
      { ...staff, manager: true },
    );
    expect(actionsFor(request, { ...staff, manager: true })).not.toContain("complete");
    expect(actionsFor(request, { ...manager, manager: false })).not.toContain("return");
    expect(actionsFor(request, manager)).toContain("return");
    expect(
      transition(
        request,
        { source, expectedTeamId, revision: 2, action: "note", note: "info" },
        manager,
      ).requestedBy,
    ).toBe(alice);
    const done = transition(
      request,
      { source, expectedTeamId, revision: 2, action: "complete", note: "resolved" },
      manager,
    );
    expect(actionsFor(done, manager)).toEqual(["start"]);
    expect(() =>
      transition(
        done,
        {
          source,
          expectedTeamId,
          revision: 2,
          action: "start",
          assigneeId: bob,
          note: "new",
          due: "2026-12-17",
        },
        manager,
      ),
    ).toThrow();
  });
});
