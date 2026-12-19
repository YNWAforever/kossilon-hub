import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { PersistedWorkItem } from "./repository";
import {
  assignWorkItemInputSchema,
  assertActorCanAssignWorkItem,
  listWorkQueueInputSchema,
  queueFiltersForActor,
} from "./server-fns";

const teamOne = "10000000-0000-0000-0000-000000000001";
const teamTwo = "10000000-0000-0000-0000-000000000002";
const userId = "20000000-0000-0000-0000-000000000001";

function actor(role: "Admin" | "Manager" | "Staff"): AuthenticatedActor {
  return { authUserId: `auth-${role}`, userId, role, teamId: teamOne, active: true };
}

const workItem = {
  id: "50000000-0000-0000-0000-000000000001",
  teamId: teamOne,
} as PersistedWorkItem;

describe("work queue server authorization", () => {
  it.each(["Admin", "Manager"] as const)(
    "keeps the default queue scoped to the current %s when input is omitted",
    (role) => {
      const parsed = listWorkQueueInputSchema.parse(undefined);
      expect(parsed).toEqual({ view: "mine" });
      expect(queueFiltersForActor(actor(role), parsed)).toMatchObject({ ownerId: userId });
    },
  );

  it("rejects an oversized case ID list before reading its entries", () => {
    const caseIds = new Array(201).fill(workItem.id);
    Object.defineProperty(caseIds, 0, {
      get() {
        throw new Error("An oversized collection must not be traversed");
      },
    });
    const result = listWorkQueueInputSchema.safeParse({ caseIds });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({ code: "too_big", path: ["caseIds"], maximum: 200 }),
      );
    }
  });

  it("loads request access only inside the server handler", () => {
    const source = readFileSync(new URL("./server-fns.ts", import.meta.url), "utf8");

    expect(source).not.toContain('import { getRequest } from "@tanstack/react-start/server"');
    expect(source).not.toContain(
      'import { requireStaffActor } from "@/features/auth/neon-auth-server"',
    );
    expect(source).not.toContain("import { createWorkItemRepository");
    expect(source).toContain("createServerOnlyFn");
    expect(source).toContain('import("@tanstack/react-start/server")');
  });

  it("accepts assignment IDs and version without accepting actor authority", () => {
    expect(
      assignWorkItemInputSchema.safeParse({
        workItemId: workItem.id,
        assigneeId: "20000000-0000-0000-0000-000000000003",
        expectedVersion: 3,
      }).success,
    ).toBe(true);
    expect(
      assignWorkItemInputSchema.safeParse({
        workItemId: workItem.id,
        assigneeId: "20000000-0000-0000-0000-000000000003",
        expectedVersion: 3,
        actorId: userId,
        role: "Admin",
      }).success,
    ).toBe(false);
    expect(listWorkQueueInputSchema.safeParse({ view: "team", teamId: teamTwo }).success).toBe(
      false,
    );
  });

  it("scopes staff to their work, managers to their team, and admins to requested filters", () => {
    expect(queueFiltersForActor(actor("Staff"), { view: "team" })).toMatchObject({
      ownerId: userId,
      teamId: teamOne,
    });
    expect(queueFiltersForActor(actor("Manager"), { view: "mine" })).toMatchObject({
      ownerId: userId,
      teamId: teamOne,
    });
    expect(queueFiltersForActor(actor("Manager"), { view: "team", ownerId: userId })).toMatchObject(
      {
        ownerId: userId,
        teamId: teamOne,
      },
    );
    expect(queueFiltersForActor(actor("Admin"), { view: "team" })).toEqual({
      escalationState: undefined,
      ownerId: undefined,
    });
  });

  it("denies Staff assignment, limits Manager assignment to their team, and allows Admin", () => {
    expect(() => assertActorCanAssignWorkItem(actor("Staff"), workItem)).toThrow(/manager|admin/i);
    expect(() =>
      assertActorCanAssignWorkItem(actor("Manager"), { ...workItem, teamId: teamTwo }),
    ).toThrow(/team/i);
    expect(assertActorCanAssignWorkItem(actor("Manager"), workItem)).toBeUndefined();
    expect(
      assertActorCanAssignWorkItem(actor("Admin"), { ...workItem, teamId: teamTwo }),
    ).toBeUndefined();
  });
});

describe("work queue route contract", () => {
  const routePath = new URL("../../routes/work-queue.tsx", import.meta.url);
  const routeSource = existsSync(routePath) ? readFileSync(routePath, "utf8") : "";
  // Destinations moved out of app-sidebar.tsx into the shared navigation config
  // that both the desktop sidebar and the mobile drawer render.
  const sidebarSource = readFileSync(
    new URL("../../components/navigation.ts", import.meta.url),
    "utf8",
  );
  const repositorySource = readFileSync(new URL("./repository.ts", import.meta.url), "utf8");
  const guidedQueueSource = readFileSync(
    new URL("./guided-work-queue.tsx", import.meta.url),
    "utf8",
  );

  it("registers the daily queue with its operational views", () => {
    expect(routeSource).toContain('createFileRoute("/work-queue")');
    expect(routeSource).toContain("我的工作");
    expect(routeSource).toContain("團隊隊列");
    expect(routeSource).toContain("已逾時");
    expect(sidebarSource).toContain("/work-queue");
    expect(routeSource).toContain('role="table"');
    expect(guidedQueueSource).toContain("按負責同事篩選");
    expect(guidedQueueSource).toContain("按工作類型篩選");
    expect(guidedQueueSource).toContain("按 SLA 狀態篩選");
    expect(routeSource).toContain("公司");
    expect(routeSource).toContain("阻礙事項");
    expect(repositorySource).toContain("getWorkItem(tx, id, true)");
    expect(repositorySource).toContain("recommendationOptions.expectedTeamId");
  });
});
