import { describe, expect, it } from "vitest";

import type { IncorporationCase } from "./types";
import { buildIncorporationGuidance } from "./presentation";

function caseWith(overrides: Partial<IncorporationCase> = {}): IncorporationCase {
  return {
    id: "case-1",
    proposedCompanyNameEn: "Example Limited",
    proposedCompanyNameZh: null,
    proposedRegisteredOffice: "1 Example Road",
    proposedCompanySecretary: "Example Secretaries",
    registeredCapital: 10000,
    businessNature: "Consulting",
    status: "Documents pending",
    ownerId: "owner-1",
    ownerName: "Mei Lam",
    teamId: "team-1",
    teamName: "Team A",
    targetCompletionDate: "2026-12-20",
    companyId: null,
    completedAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    checklist: [
      {
        id: "item-1",
        caseId: "case-1",
        itemLabel: "NNC1 incorporation form",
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

describe("incorporation guidance", () => {
  it("guides missing documents first", () => {
    const guidance = buildIncorporationGuidance(caseWith());
    expect(guidance.kind).toBe("checklist");
    expect(guidance.pendingRequired).toHaveLength(1);
    expect(guidance.description).toContain("1 項");
  });

  it("offers the next status only once documents are verified", () => {
    const base = caseWith();
    const verified = buildIncorporationGuidance(
      caseWith({ checklist: [{ ...base.checklist[0]!, status: "Verified" }] }),
    );
    expect(verified.kind).toBe("advance");
    expect(verified.upcoming).toBe("Ready to file");
  });

  it("offers completion after filing when required items are verified", () => {
    const base = caseWith({ status: "Filed with Registrar" });
    const verified = buildIncorporationGuidance(
      caseWith({
        status: "Filed with Registrar",
        checklist: [{ ...base.checklist[0]!, status: "Verified" }],
      }),
    );
    expect(verified.kind).toBe("complete");
    expect(verified.steps.at(-1)?.state).toBe("current");
  });

  it("never treats an empty checklist as complete", () => {
    const guidance = buildIncorporationGuidance(caseWith({ checklist: [] }));
    expect(guidance.kind).toBe("none");
    expect(guidance.title).toBe("確認文件需求");
    expect(guidance.steps[0]?.state).toBe("current");
  });

  it("marks a completed case as read-only", () => {
    const base = caseWith({ status: "Completed" });
    const guidance = buildIncorporationGuidance(
      caseWith({
        status: "Completed",
        checklist: [{ ...base.checklist[0]!, status: "Verified" }],
      }),
    );
    expect(guidance.kind).toBe("none");
    expect(guidance.steps.every((step) => step.state === "done")).toBe(true);
  });
});
