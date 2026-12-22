import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { IncorporationCase } from "./types";
import {
  completeIncorporationCaseSchema,
  createIncorporationCaseForActor,
  createIncorporationCaseSchema,
} from "./server-fns";

const teamId = "10000000-0000-4000-8000-000000000001";
const otherTeamId = "10000000-0000-4000-8000-000000000002";
const ownerId = "20000000-0000-4000-8000-000000000009";
const actor: AuthenticatedActor = {
  authUserId: "synthetic-incorporation-manager",
  userId: "20000000-0000-4000-8000-000000000001",
  role: "Manager",
  teamId,
  active: true,
};
const input = {
  proposedCompanyNameEn: "New Venture Limited",
  proposedCompanyNameZh: null,
  proposedRegisteredOffice: "1 Test Street, Hong Kong",
  proposedCompanySecretary: "Kossilon Secretaries Ltd",
  registeredCapital: 10000,
  businessNature: "Trading",
  ownerId,
  teamId,
  targetCompletionDate: "2026-09-01",
};

function repository(owner: { role: string; teamId: string | null } | null) {
  return {
    getOwnerAssignment: vi.fn(async () => owner),
    createCase: vi.fn(async () => ({ id: "case" }) as unknown as IncorporationCase),
  };
}
const fields = (schema: typeof createIncorporationCaseSchema, value: unknown) => {
  const result = schema.safeParse(value);
  return result.success ? [] : result.error.issues.map((issue) => issue.path[0]);
};

describe("M12: incorporation intake validation", () => {
  it("trims names and turns a blank Chinese name into null", () => {
    expect(
      createIncorporationCaseSchema.parse({
        ...input,
        proposedCompanyNameEn: "  New Venture Limited ",
        proposedCompanyNameZh: "  ",
      }),
    ).toMatchObject({ proposedCompanyNameEn: "New Venture Limited", proposedCompanyNameZh: null });
  });
  it.each([
    "proposedCompanyNameEn",
    "proposedRegisteredOffice",
    "proposedCompanySecretary",
    "businessNature",
  ])("rejects a whitespace-only %s", (field) =>
    expect(fields(createIncorporationCaseSchema, { ...input, [field]: "   " })).toContain(field),
  );
  it.each(["2025-02-31", "2026-02-29", "2026-04-31"])(
    "rejects the impossible target date %s as a validation error",
    (targetCompletionDate) =>
      expect(fields(createIncorporationCaseSchema, { ...input, targetCompletionDate })).toContain(
        "targetCompletionDate",
      ),
  );
  it("rejects an impossible incorporation date on completion", () => {
    const result = completeIncorporationCaseSchema.safeParse({
      caseId: "30000000-0000-4000-8000-000000000001",
      crNumber: "1234567",
      brNumber: "12345678",
      incorporationDate: "2025-02-31",
    });
    expect(result.success).toBe(false);
  });

  it("creates the case when the owner belongs to the chosen team", async () => {
    const repo = repository({ role: "Staff", teamId });
    await createIncorporationCaseForActor(actor, input, repo);
    expect(repo.createCase).toHaveBeenCalledWith({ ...input, actorId: actor.userId });
  });
  it("refuses an owner from another team before writing", async () => {
    const repo = repository({ role: "Staff", teamId: otherTeamId });
    await expect(createIncorporationCaseForActor(actor, input, repo)).rejects.toThrow(/團隊/);
    expect(repo.createCase).not.toHaveBeenCalled();
  });
  it("refuses an unknown or inactive owner", async () => {
    const repo = repository(null);
    await expect(createIncorporationCaseForActor(actor, input, repo)).rejects.toThrow(/負責人/);
    expect(repo.createCase).not.toHaveBeenCalled();
  });
  it("allows an Admin owner, who is not team-scoped", async () => {
    const repo = repository({ role: "Admin", teamId: null });
    await createIncorporationCaseForActor(actor, input, repo);
    expect(repo.createCase).toHaveBeenCalled();
  });
  it("keeps the existing team write check ahead of the owner lookup", async () => {
    const repo = repository({ role: "Staff", teamId: otherTeamId });
    await expect(
      createIncorporationCaseForActor(actor, { ...input, teamId: otherTeamId }, repo),
    ).rejects.toThrow(/Forbidden/);
    expect(repo.getOwnerAssignment).not.toHaveBeenCalled();
  });
});
