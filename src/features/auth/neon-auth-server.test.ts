import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { buildAnnualReturnSeedFixtures } from "../../../scripts/db-seed-annual-return";
import {
  createNeonSessionAdapter,
  requireActor,
  type NeonSessionAdapter,
} from "./neon-auth-server";
import type { SqlClient } from "@/server/db/client";

const seedFixtures = buildAnnualReturnSeedFixtures({ adminAuthUserId: randomUUID() });
const seededAdminProfile =
  seedFixtures.staffProfiles.find((profile) => profile.role === "Admin") ??
  (() => {
    throw new Error("Annual return fixtures must include an Admin profile.");
  })();

function fakeSession(authUserId: string): NeonSessionAdapter {
  return {
    getSession: async () => ({
      user: { id: authUserId, email: "admin@example.test" },
    }),
    signOut: async () => new Response(null, { status: 204 }),
  };
}

function fakeSql(staffRows: unknown[]): SqlClient {
  return (async (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.join("").includes("staff_profiles") &&
    values.length === 1 &&
    values[0] === seededAdminProfile.authUserId
      ? staffRows
      : []) as unknown as SqlClient;
}

describe("Neon Auth server mapping", () => {
  it("rejects conflicting provider identities and preserves only the session fields needed by the staff checks", async () => {
    const user = { id: "fixture", email: "staff@example.invalid", emailVerified: true };
    const request = new Request("https://example.invalid");
    const load = (userId: string) =>
      createNeonSessionAdapter("https://auth.example.invalid", async () =>
        Response.json({
          user,
          session: { userId, createdAt: "2026-12-16T00:00:00Z", token: "do-not-return" },
        }),
      ).getSession(request);
    expect(await load("other")).toBeNull();
    expect(await load("fixture")).toEqual({
      user,
      session: { userId: "fixture", createdAt: "2026-12-16T00:00:00Z" },
    });
  });
  it("requires a fresh provider session after a staff account is re-enabled", async () => {
    const sql = fakeSql([
      {
        user_id: seededAdminProfile.userId,
        role: "Staff",
        team_id: seededAdminProfile.teamId,
        active: true,
        session_after: new Date("2026-12-16T10:00:00Z"),
      },
    ]);
    const admit = (createdAt?: string) =>
      requireActor(new Request("https://example.test/staff"), {
        sql,
        auth: createNeonSessionAdapter("https://auth.example.invalid", async () =>
          Response.json({
            user: {
              id: seededAdminProfile.authUserId,
              email: "staff@example.invalid",
              emailVerified: true,
            },
            session: { createdAt, userId: seededAdminProfile.authUserId },
          }),
        ),
      });
    for (const time of [undefined, "bad", "2026-12-16T09:00:00Z", "2026-12-16T10:00:00Z"]) {
      await expect(admit(time)).rejects.toThrow(/fresh|sign in/i);
    }
    await expect(admit("2026-12-16T10:00:01Z")).resolves.toMatchObject({ role: "Staff" });
  });
  it("maps the seeded Neon Auth admin identity to an active Admin actor", async () => {
    const actor = await requireActor(new Request("https://example.test/protected"), {
      auth: fakeSession(seededAdminProfile.authUserId),
      sql: fakeSql([
        {
          user_id: seededAdminProfile.userId,
          role: seededAdminProfile.role,
          team_id: seededAdminProfile.teamId,
          active: true,
        },
      ]),
    });

    expect(actor).toEqual({
      authUserId: seededAdminProfile.authUserId,
      userId: seededAdminProfile.userId,
      role: "Admin",
      teamId: seededAdminProfile.teamId,
      active: true,
    });
  });

  it("forbids an unknown identity when only the seeded Admin has a staff profile", async () => {
    const unknownAuthUserId = randomUUID();

    await expect(
      requireActor(new Request("https://example.test/protected"), {
        auth: fakeSession(unknownAuthUserId),
        sql: fakeSql([
          {
            user_id: seededAdminProfile.userId,
            role: seededAdminProfile.role,
            team_id: seededAdminProfile.teamId,
            active: true,
          },
        ]),
      }),
    ).rejects.toThrow(/forbidden/i);
  });
});
