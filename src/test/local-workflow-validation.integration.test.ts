import { randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createAnnualReturnRepository } from "@/features/annual-return/repository";
import {
  addAnnualReturnCaseNoteForActor,
  createAnnualReturnCaseForActor,
  getAnnualReturnCaseForActor,
  listAnnualReturnCasesForActor,
  listAnnualReturnCaseNotesForActor,
  listAnnualReturnReminderEvidenceForActor,
  updateAnnualReturnStatusForActor,
} from "@/features/annual-return/server-fns";
import { createChecklistTemplateRepository } from "@/features/checklist-templates/repository";
import { listActiveAnnualReturnTemplatesForActor } from "@/features/checklist-templates/server-fns";
import { createClientRepository } from "@/features/clients/repository";
import { createClientForActor, listClientPageForActor } from "@/features/clients/server-fns";
import {
  requireActor,
  requireStaffActor,
  type NeonSessionAdapter,
} from "@/features/auth/neon-auth-server";
import type { AuthenticatedActor, AuthRole } from "@/features/auth/types";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import { createWorkItemRepository } from "@/features/work-items/repository";
import {
  assignWorkItemForActor,
  assignWorkItemInputSchema,
  listWorkQueueInputSchema,
  queueFiltersForActor,
  withAuthorizedWorkItemRepository,
} from "@/features/work-items/server-fns";
import { caseFiltersForActor } from "@/features/annual-return/permissions";
import { createSqlClient, type SqlClient } from "@/server/db/client";

const databaseUrl = process.env.TEST_DATABASE_URL;
const database = databaseUrl ? createSqlClient(databaseUrl, { max: 4, ssl: false }) : null;
const NO_UUID = "00000000-0000-0000-0000-000000000000";
const LOCAL_ORIGIN = "http://127.0.0.1/local-workflow-validation";

const PAUSED_ENVIRONMENT = {
  KOSSILON_OPERATING_PROFILE: "email-first-pilot",
  KOSSILON_EMAIL_STAGE: "",
  KOSSILON_PAUSE_AUTOMATIC_REMINDERS: "1",
  KOSSILON_PAUSE_CLIENT_MESSAGING: "1",
  KOSSILON_PAUSE_CLIENT_LINKS: "1",
  KOSSILON_PAUSE_STAFF_INVITATIONS: "1",
  KOSSILON_PAUSE_DOCUMENT_INTAKE: "1",
  KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE: "1",
} as const;

const originalEnvironment = new Map<string, string | undefined>();

beforeAll(() => {
  for (const key of Object.keys(PAUSED_ENVIRONMENT)) originalEnvironment.set(key, process.env[key]);
  Object.assign(process.env, PAUSED_ENVIRONMENT);
  if (!databaseUrl) return;
  const parsed = new URL(databaseUrl);
  expect(["127.0.0.1", "localhost", "::1", "[::1]"]).toContain(parsed.hostname);
  expect(["postgres:", "postgresql:"]).toContain(parsed.protocol);
});

afterAll(async () => {
  for (const [key, value] of originalEnvironment) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await database?.end();
});

type FixturePerson = {
  authUserId: string;
  email: string;
  userId: string;
  role: Exclude<AuthRole, "Client">;
  teamId: string;
};

type Fixture = {
  suffix: string;
  teamA: string;
  teamB: string;
  admin: FixturePerson;
  manager: FixturePerson;
  owner: FixturePerson;
  assignee: FixturePerson;
  outsider: FixturePerson;
  ownerProfileId: string;
  assigneeProfileId: string;
  unprovisioned: { authUserId: string; email: string };
};

type CreatedRows = {
  companyId?: string;
  caseId?: string;
};

function uuidList(ids: readonly string[]): string[] {
  return ids.length > 0 ? [...ids] : [NO_UUID];
}

function person(
  suffix: string,
  key: string,
  role: Exclude<AuthRole, "Client">,
  teamId: string,
): FixturePerson {
  return {
    authUserId: `local-workflow-${suffix}-auth-${key}`,
    email: `local-workflow-${suffix}-${key}@example.test`,
    userId: randomUUID(),
    role,
    teamId,
  };
}

function createFixture(suffix: string): Fixture {
  const teamA = randomUUID();
  const teamB = randomUUID();
  return {
    suffix,
    teamA,
    teamB,
    admin: person(suffix, "admin", "Admin", teamA),
    manager: person(suffix, "manager", "Manager", teamA),
    owner: person(suffix, "owner", "Staff", teamA),
    assignee: person(suffix, "assignee", "Staff", teamA),
    outsider: person(suffix, "outsider", "Staff", teamB),
    ownerProfileId: randomUUID(),
    assigneeProfileId: randomUUID(),
    unprovisioned: {
      authUserId: `local-workflow-${suffix}-auth-unprovisioned`,
      email: `local-workflow-${suffix}-unprovisioned@example.test`,
    },
  };
}

function staff(fixture: Fixture): FixturePerson[] {
  return [fixture.admin, fixture.manager, fixture["owner"], fixture.assignee, fixture.outsider];
}

async function seedStaff(pool: SqlClient, fixture: Fixture): Promise<void> {
  await pool.begin(async (tx) => {
    await tx`insert into teams (id, name) values
      (${fixture.teamA}, ${`Local workflow team A ${fixture.suffix}`}),
      (${fixture.teamB}, ${`Local workflow team B ${fixture.suffix}`})`;
    for (const member of staff(fixture)) {
      await tx`
        insert into users (id, name, email, role, team_id, active)
        values (
          ${member.userId},
          ${`Local workflow ${member.role} ${member.authUserId}`},
          ${member.email},
          ${member.role},
          ${member.teamId},
          true
        )`;
      const profileId =
        member.userId === fixture.owner.userId
          ? fixture.ownerProfileId
          : member.userId === fixture.assignee.userId
            ? fixture.assigneeProfileId
            : randomUUID();
      await tx`
        insert into staff_profiles (
          id, user_id, auth_user_id, role, team_id, capacity_points, active
        ) values (
          ${profileId},
          ${member.userId},
          ${member.authUserId},
          ${member.role},
          ${member.teamId},
          100,
          true
        )`;
    }
    await tx`update teams set manager_id=${fixture.manager.userId} where id=${fixture.teamA}`;
    await tx`insert into staff_skills (staff_profile_id, skill_key, proficiency, active) values
      (${fixture.ownerProfileId}, 'annual-return', 4, true),
      (${fixture.assigneeProfileId}, 'annual-return', 5, true)`;
  });
}

async function cleanupFixture(
  pool: SqlClient,
  fixture: Fixture,
  created: CreatedRows,
): Promise<void> {
  const companyId = created.companyId ?? NO_UUID;
  const caseIdsFromDatabase = created.companyId
    ? (
        await pool<{ id: string }[]>`
          select id from annual_return_cases where company_id=${created.companyId}`
      ).map((row) => row.id)
    : [];
  const caseIds = uuidList([
    ...new Set([...(created.caseId ? [created.caseId] : []), ...caseIdsFromDatabase]),
  ]);
  const workItemIds = uuidList(
    (
      await pool<{ id: string }[]>`
        select id from work_items
        where company_id=${companyId} or annual_return_case_id=any(${caseIds}::uuid[])`
    ).map((row) => row.id),
  );
  const userIds = uuidList(staff(fixture).map((member) => member.userId));
  const teamIds = uuidList([fixture.teamA, fixture.teamB]);

  await pool.begin(async (tx) => {
    await tx`
      delete from notification_outbox
      where company_id=${companyId} or work_item_id=any(${workItemIds}::uuid[])`;
    await tx`delete from assignment_events where work_item_id=any(${workItemIds}::uuid[])`;
    await tx`delete from escalation_events where work_item_id=any(${workItemIds}::uuid[])`;
    await tx`delete from case_notes where case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from annual_return_audit_events
      where case_id=any(${caseIds}::uuid[]) or actor_id=any(${userIds}::uuid[])`;
    await tx`
      delete from annual_return_reminder_events where case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from timeline_events
      where company_id=${companyId} or case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from payments
      where company_id=${companyId} or case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from annual_return_checklist_items where case_id=any(${caseIds}::uuid[])`;
    await tx`delete from work_items where id=any(${workItemIds}::uuid[])`;
    await tx`delete from annual_return_cases where id=any(${caseIds}::uuid[])`;
    await tx`delete from company_contacts where company_id=${companyId}`;
    await tx`delete from officers where company_id=${companyId}`;
    await tx`delete from companies where id=${companyId}`;
    await tx`
      delete from staff_skills
      where staff_profile_id in (${fixture.ownerProfileId}, ${fixture.assigneeProfileId})`;
    await tx`update teams set manager_id=null where id=any(${teamIds}::uuid[])`;
    await tx`delete from staff_profiles where user_id=any(${userIds}::uuid[])`;
    await tx`delete from users where id=any(${userIds}::uuid[])`;
    await tx`delete from teams where id=any(${teamIds}::uuid[])`;
  });

  const [remaining] = await pool<
    {
      companies: number;
      cases: number;
      work_items: number;
      assignments: number;
      notes: number;
      audit: number;
      timeline: number;
      payments: number;
      checklists: number;
      contacts: number;
      outbox: number;
      profiles: number;
      users: number;
      teams: number;
      skills: number;
    }[]
  >`
    select
      (select count(*)::int from companies where id=${companyId}) companies,
      (select count(*)::int from annual_return_cases where id=any(${caseIds}::uuid[])) cases,
      (select count(*)::int from work_items where id=any(${workItemIds}::uuid[])) work_items,
      (select count(*)::int from assignment_events where work_item_id=any(${workItemIds}::uuid[])) assignments,
      (select count(*)::int from case_notes where case_id=any(${caseIds}::uuid[])) notes,
      (select count(*)::int from annual_return_audit_events where case_id=any(${caseIds}::uuid[])) audit,
      (select count(*)::int from timeline_events where company_id=${companyId}) timeline,
      (select count(*)::int from payments where company_id=${companyId}) payments,
      (select count(*)::int from annual_return_checklist_items where case_id=any(${caseIds}::uuid[])) checklists,
      (select count(*)::int from company_contacts where company_id=${companyId}) contacts,
      (select count(*)::int from notification_outbox where company_id=${companyId}) outbox,
      (select count(*)::int from staff_profiles where user_id=any(${userIds}::uuid[])) profiles,
      (select count(*)::int from users where id=any(${userIds}::uuid[])) users,
      (select count(*)::int from teams where id=any(${teamIds}::uuid[])) teams,
      (select count(*)::int from staff_skills where staff_profile_id in (${fixture.ownerProfileId}, ${fixture.assigneeProfileId})) skills`;
  expect(remaining).toEqual({
    companies: 0,
    cases: 0,
    work_items: 0,
    assignments: 0,
    notes: 0,
    audit: 0,
    timeline: 0,
    payments: 0,
    checklists: 0,
    contacts: 0,
    outbox: 0,
    profiles: 0,
    users: 0,
    teams: 0,
    skills: 0,
  });
}

function requestFor(authUserId: string | null, method = "GET"): Request {
  const headers = new Headers();
  if (authUserId) headers.set("x-local-workflow-auth", authUserId);
  return new Request(LOCAL_ORIGIN, { method, headers });
}

describe.skipIf(!databaseUrl)("local full-stack annual-return workflow", () => {
  it("persists onboarding through authorization, work-queue assignment, notes, scope and paused-reminder checks", async () => {
    const pool = database!;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const fixture = createFixture(suffix);
    const created: CreatedRows = {};
    const emails = new Map<string, { authUserId: string; email: string }>([
      ...staff(fixture).map(
        (member) =>
          [member.authUserId, { authUserId: member.authUserId, email: member.email }] as const,
      ),
      [
        fixture.unprovisioned.authUserId,
        { authUserId: fixture.unprovisioned.authUserId, email: fixture.unprovisioned.email },
      ],
    ]);
    const session: NeonSessionAdapter = {
      async getSession(request) {
        const authUserId = request.headers.get("x-local-workflow-auth");
        const identity = authUserId ? emails.get(authUserId) : undefined;
        if (!identity) return null;
        return {
          user: { id: identity.authUserId, email: identity.email },
          session: {
            createdAt: "2030-01-01T00:00:00.000Z",
            userId: identity.authUserId,
          },
        };
      },
      async signOut() {
        return new Response(null, { status: 204 });
      },
    };
    const authenticate = (authUserId: string, method: "GET" | "POST" = "GET") =>
      requireStaffActor(requestFor(authUserId, method), { auth: session, sql: pool });
    const externalFetch = vi.fn(() => {
      throw new Error("External network access is forbidden during local workflow validation.");
    });
    vi.stubGlobal("fetch", externalFetch);

    await seedStaff(pool, fixture);
    try {
      expect(currentOperatingProfile()).toMatchObject({
        id: "email-first-pilot",
        valid: true,
        allows: {
          outboundClientChannels: [],
          automaticReminderSweeps: false,
          documentUploadIntake: "disabled",
          documentScanRelease: false,
        },
      });

      await expect(
        requireActor(requestFor(fixture.unprovisioned.authUserId), { auth: session, sql: pool }),
      ).rejects.toThrow(/not provisioned/i);

      const admin = await authenticate(fixture.admin.authUserId, "POST");
      const manager = await authenticate(fixture.manager.authUserId, "POST");
      const owner = await authenticate(fixture.owner.authUserId, "POST");
      const outsider = await authenticate(fixture.outsider.authUserId, "POST");

      const clientRepository = createClientRepository({ sql: pool });
      const templateRepository = createChecklistTemplateRepository({ sql: pool });
      const annualReturnRepository = createAnnualReturnRepository({ sql: pool });
      const workItemRepository = createWorkItemRepository({ sql: pool });

      const crNumber = String(randomInt(10_000_000, 89_000_000));
      const brNumber = `${crNumber}-000`;
      const companyName = `Local workflow client ${suffix} Limited`;
      const companyInput = {
        companyName,
        crNumber,
        brNumber,
        incorporationDate: "2020-01-01",
        annualReturnBasisDate: "2098-03-01",
        registeredOffice: "Loopback validation office, Hong Kong",
        companySecretary: "Local workflow secretary Limited",
        ownerId: fixture.owner.userId,
        teamId: fixture.teamA,
        contacts: [],
      };

      await expect(createClientForActor(outsider, companyInput, clientRepository)).rejects.toThrow(
        /^Forbidden:/,
      );

      const client = await createClientForActor(admin, companyInput, clientRepository);
      created.companyId = client.id;
      expect(client).toMatchObject({
        id: client.id,
        companyName,
        crNumber,
        brNumber,
        ownerId: fixture.owner.userId,
        teamId: fixture.teamA,
        remindersEnabled: false,
        reminderRevision: "0",
      });
      expect(client.contacts).toEqual([]);
      expect(client.officers).toHaveLength(1);
      expect(client.officers[0]).toMatchObject({
        officerType: "secretary",
        name: companyInput.companySecretary,
      });

      const page = await listClientPageForActor(
        owner,
        { q: crNumber },
        { listClientPage: clientRepository.listClientPage },
      );
      expect(page.clients.map((row) => row.id)).toContain(client.id);
      expect((await clientRepository.getClient(client.id))?.companyName).toBe(companyName);

      await expect(
        createClientForActor(
          admin,
          {
            ...companyInput,
            companyName: `Duplicate CR ${suffix}`,
            brNumber: `${randomInt(89_000_001, 99_000_000)}-000`,
          },
          clientRepository,
        ),
      ).rejects.toMatchObject({ name: "ClientWriteError", field: "crNumber" });
      const [clientCountBeforeCase] = await pool<{ count: number }[]>`
            select count(*)::int count from companies where cr_number=${crNumber}`;
      expect(clientCountBeforeCase?.count).toBe(1);

      const templates = await listActiveAnnualReturnTemplatesForActor(
        admin,
        {},
        { repository: templateRepository },
      );
      expect(templates.length).toBeGreaterThan(0);
      const template =
        templates.find((candidate) => candidate.serviceType === "Annual Return — Private Ltd") ??
        templates[0]!;
      const caseInput = {
        companyId: client.id,
        templateId: template.id,
        ownerId: fixture.owner.userId,
        invoiceNumber: `LW-${suffix}-2098`,
        feeAmount: 3800,
      };

      const annualReturnCase = await createAnnualReturnCaseForActor(admin, caseInput, {
        repository: annualReturnRepository,
      });
      created.caseId = annualReturnCase.id;
      expect(annualReturnCase).toMatchObject({
        id: annualReturnCase.id,
        companyId: client.id,
        companyTeamId: fixture.teamA,
        ownerId: fixture.owner.userId,
        returnYear: 2098,
        currentStatus: "Upcoming",
        remindersSent: 0,
      });
      expect(annualReturnCase.checklist.length).toBeGreaterThan(0);
      expect(annualReturnCase.checklist.every((item) => item.status === "Missing")).toBe(true);
      expect(annualReturnCase.payment).toMatchObject({
        invoiceNumber: caseInput.invoiceNumber,
        amount: 3800,
        currency: "HKD",
      });

      expect(
        (
          await getAnnualReturnCaseForActor(
            owner,
            { id: annualReturnCase.id },
            {
              repository: annualReturnRepository,
            },
          )
        )?.id,
      ).toBe(annualReturnCase.id);
      expect(
        await getAnnualReturnCaseForActor(
          outsider,
          { id: annualReturnCase.id },
          {
            repository: annualReturnRepository,
          },
        ),
      ).toBeNull();
      expect(
        await listAnnualReturnCasesForActor(
          manager,
          { q: crNumber },
          {
            repository: annualReturnRepository,
          },
        ),
      ).toEqual(expect.arrayContaining([expect.objectContaining({ id: annualReturnCase.id })]));
      expect(
        await listAnnualReturnCasesForActor(
          outsider,
          { q: crNumber },
          {
            repository: annualReturnRepository,
          },
        ),
      ).toEqual([]);

      await expect(
        createAnnualReturnCaseForActor(admin, caseInput, {
          repository: annualReturnRepository,
        }),
      ).rejects.toThrow(/already has a case for 2098/i);

      const queueFor = async (
        authUserId: string,
        filters: Parameters<typeof listWorkQueueInputSchema.parse>[0],
      ) =>
        withAuthorizedWorkItemRepository(
          async (repository, actor) =>
            (
              await repository.listQueuePage(
                queueFiltersForActor(actor, listWorkQueueInputSchema.parse(filters)),
                caseFiltersForActor({
                  id: actor.userId,
                  role: actor.role,
                  teamId: actor.teamId,
                  active: actor.active,
                }),
              )
            ).items,
          {
            request: requestFor(authUserId),
            requireActor: (request) => requireStaffActor(request, { auth: session, sql: pool }),
            createRepository: () => createWorkItemRepository({ sql: pool }),
          },
        );

      const managerQueue = await queueFor(fixture.manager.authUserId, {
        view: "team",
        workType: "annual_return_case",
        limit: 200,
      });
      const workItem = managerQueue.find((item) => item.annualReturnCaseId === annualReturnCase.id);
      expect(workItem).toBeDefined();
      expect(workItem).toMatchObject({
        ownerId: fixture.owner.userId,
        teamId: fixture.teamA,
        status: "open",
        version: 1,
        sourceEventType: "annual_return_case_created",
      });
      expect(
        (
          await queueFor(fixture.outsider.authUserId, {
            view: "team",
            workType: "annual_return_case",
            limit: 200,
          })
        ).some((item) => item.id === workItem!.id),
      ).toBe(false);

      const managerActor: AuthenticatedActor = manager;
      const assigned = await assignWorkItemForActor(
        workItemRepository,
        managerActor,
        assignWorkItemInputSchema.parse({
          workItemId: workItem!.id,
          assigneeId: fixture.assignee.userId,
          expectedVersion: workItem!.version,
          assignmentTarget: "owner",
        }),
      );
      expect(assigned).toMatchObject({
        id: workItem!.id,
        ownerId: fixture.assignee.userId,
        status: "in_progress",
        version: 2,
      });
      await expect(
        assignWorkItemForActor(
          workItemRepository,
          managerActor,
          assignWorkItemInputSchema.parse({
            workItemId: workItem!.id,
            assigneeId: fixture.owner.userId,
            expectedVersion: 1,
            assignmentTarget: "owner",
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 409, code: "WORK_ITEM_ASSIGNMENT_STALE" });

      expect(
        (
          await queueFor(fixture.assignee.authUserId, {
            view: "mine",
            workType: "annual_return_case",
            limit: 200,
          })
        ).find((item) => item.id === workItem!.id),
      ).toMatchObject({
        ownerId: fixture.assignee.userId,
        status: "in_progress",
        version: 2,
      });

      const noteBody = `Local workflow review note ${suffix}`;
      const note = await addAnnualReturnCaseNoteForActor(
        owner,
        { caseId: annualReturnCase.id, body: noteBody },
        { repository: annualReturnRepository },
      );
      expect(note).toMatchObject({
        caseId: annualReturnCase.id,
        authorId: fixture.owner.userId,
        body: noteBody,
      });
      expect(
        (
          await listAnnualReturnCaseNotesForActor(
            owner,
            { caseId: annualReturnCase.id },
            { repository: annualReturnRepository },
          )
        ).map((entry) => entry.body),
      ).toContain(noteBody);
      await expect(
        listAnnualReturnCaseNotesForActor(
          outsider,
          { caseId: annualReturnCase.id },
          { repository: annualReturnRepository },
        ),
      ).rejects.toThrow(/outside your scope/i);

      await expect(
        updateAnnualReturnStatusForActor(
          owner,
          { caseId: annualReturnCase.id, nextStatus: "Documents pending" },
          { repository: annualReturnRepository },
        ),
      ).rejects.toThrow(/Cannot move from Upcoming to Documents pending/);
      expect(
        (
          await getAnnualReturnCaseForActor(
            owner,
            { id: annualReturnCase.id },
            {
              repository: annualReturnRepository,
            },
          )
        )?.currentStatus,
      ).toBe("Upcoming");

      expect(
        await listAnnualReturnReminderEvidenceForActor(
          owner,
          { caseId: annualReturnCase.id },
          { repository: annualReturnRepository },
        ),
      ).toEqual({ remindersSent: 0, events: [] });

      const [safety] = await pool<
        {
          reminder_activation_id: string | null;
          reminder_revision: string;
          reminders_sent: number;
          contacts: number;
          outbox: number;
          reminder_events: number;
          whatsapp_messages: number;
          audit_actions: string[];
          work_item_owner_id: string | null;
          work_item_status: string;
          work_item_version: number;
          assignment_events: number;
        }[]
      >`
          select
            c.reminder_activation_id,
            c.reminder_revision::text,
            arc.reminders_sent,
            (select count(*)::int from company_contacts where company_id=c.id) contacts,
            (select count(*)::int from notification_outbox where company_id=c.id) outbox,
            (select count(*)::int from annual_return_reminder_events where case_id=arc.id) reminder_events,
            (select count(*)::int from whatsapp_messages where company_id=c.id) whatsapp_messages,
            (select array_agg(action order by action) from annual_return_audit_events where case_id=arc.id) audit_actions,
            wi.owner_id work_item_owner_id,
            wi.status work_item_status,
            wi.version work_item_version,
            (select count(*)::int from assignment_events where work_item_id=wi.id) assignment_events
          from companies c
          join annual_return_cases arc on arc.company_id=c.id
          join work_items wi on wi.annual_return_case_id=arc.id
          where c.id=${client.id} and arc.id=${annualReturnCase.id}`;
      expect(safety).toEqual({
        reminder_activation_id: null,
        reminder_revision: "0",
        reminders_sent: 0,
        contacts: 0,
        outbox: 0,
        reminder_events: 0,
        whatsapp_messages: 0,
        audit_actions: ["add_note", "create_case"],
        work_item_owner_id: fixture.assignee.userId,
        work_item_status: "in_progress",
        work_item_version: 2,
        assignment_events: 1,
      });
    } finally {
      await cleanupFixture(pool, fixture, created);
      vi.unstubAllGlobals();
    }
    expect(externalFetch).not.toHaveBeenCalled();
  }, 60_000);
});
