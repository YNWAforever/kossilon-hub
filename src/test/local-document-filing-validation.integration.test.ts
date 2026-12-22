import { hongKongBusinessDate } from "@/lib/hong-kong-time";
import { createHash, randomInt, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  confirmAnnualReturnCasePartyForActor,
  createAnnualReturnCaseForActor,
  getAnnualReturnCaseForActor,
  listAnnualReturnCasePartiesForActor,
  listAnnualReturnReminderEvidenceForActor,
  recordAnnualReturnPaymentEvidenceForActor,
  reviewAnnualReturnPaymentEvidenceForActor,
} from "@/features/annual-return/server-fns";
import { createAnnualReturnEvidenceService } from "@/features/annual-return/evidence-service";
import { createPaymentEvidenceService } from "@/features/annual-return/payment-evidence";
import { reviewAnnualReturnEvidenceForActor } from "@/features/annual-return/evidence-server-fns";
import { createAnnualReturnRepository } from "@/features/annual-return/repository";
import {
  requireActor,
  requireStaffActor,
  type NeonSessionAdapter,
} from "@/features/auth/neon-auth-server";
import type { AuthRole } from "@/features/auth/types";
import { createClientRepository } from "@/features/clients/repository";
import { createClientForActor } from "@/features/clients/server-fns";
import { createCorporateChangeRequestForActor } from "@/features/corporate-changes/create";
import { getCorporateChangeRequestForActor } from "@/features/corporate-changes/read";
import { createCorporateChangeRequestRepository } from "@/features/corporate-changes/repository";
import { assertStaffDocumentAccess } from "@/features/documents/authorization";
import { createMemoryR2Bucket } from "@/features/documents/local-r2";
import { createDocumentRepository } from "@/features/documents/repository";
import {
  createDocumentUploadIntentForActor,
  downloadDocumentForActor,
  finalizeDocumentUploadForActor,
  scanQuarantinedDocumentForActor,
  type DocumentOperationDependencies,
} from "@/features/documents/server-fns";
import { createDocumentStorage } from "@/features/documents/storage";
import type { IdentifiedDocumentScanner } from "@/features/documents/types";
import { getIncorporationCaseForActor } from "@/features/incorporation/read";
import { createIncorporationRepository } from "@/features/incorporation/repository";
import { updateIncorporationChecklistItemForActor } from "@/features/incorporation/server-fns";
import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import { createSqlClient, type SqlClient } from "@/server/db/client";

const databaseUrl = process.env.TEST_DATABASE_URL;
const database = databaseUrl ? createSqlClient(databaseUrl, { max: 4, ssl: false }) : null;
const NO_UUID = "00000000-0000-0000-0000-000000000000";
const LOCAL_ORIGIN = "http://127.0.0.1/local-document-filing-validation";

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

const DOCUMENT_VALIDATION_ENV = {
  KOSSILON_OPERATING_PROFILE: "standard",
  KOSSILON_EMAIL_STAGE: "",
  KOSSILON_PAUSE_AUTOMATIC_REMINDERS: "1",
  KOSSILON_PAUSE_CLIENT_MESSAGING: "1",
  KOSSILON_PAUSE_CLIENT_LINKS: "1",
  KOSSILON_PAUSE_STAFF_INVITATIONS: "1",
  KOSSILON_PAUSE_DOCUMENT_INTAKE: "0",
  KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE: "0",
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
  caseOwner: FixturePerson;
  outsider: FixturePerson;
  unprovisioned: { authUserId: string; email: string };
};

type CreatedRows = {
  templateId?: string;
  companyId?: string;
  caseId?: string;
  incorporationCaseId?: string;
  incorporationCompanyId?: string;
  corporateRequestId?: string;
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
    authUserId: `local-document-${suffix}-auth-${key}`,
    email: `local-document-${suffix}-${key}@example.test`,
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
    caseOwner: person(suffix, "owner", "Staff", teamA),
    outsider: person(suffix, "outsider", "Staff", teamB),
    unprovisioned: {
      authUserId: `local-document-${suffix}-auth-unprovisioned`,
      email: `local-document-${suffix}-unprovisioned@example.test`,
    },
  };
}

function staff(fixture: Fixture): FixturePerson[] {
  return [fixture.admin, fixture.caseOwner, fixture.outsider];
}

function sessionFor(fixture: Fixture): NeonSessionAdapter {
  const identities = new Map(
    [
      ...staff(fixture).map(
        (member) =>
          [member.authUserId, { authUserId: member.authUserId, email: member.email }] as const,
      ),
      [
        fixture.unprovisioned.authUserId,
        {
          authUserId: fixture.unprovisioned.authUserId,
          email: fixture.unprovisioned.email,
        },
      ] as const,
    ].map(([key, value]) => [key, value] as const),
  );
  return {
    async getSession(request) {
      const authUserId = request.headers.get("x-local-workflow-auth");
      const identity = authUserId ? identities.get(authUserId) : undefined;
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
}

function requestFor(authUserId: string | null, method = "GET"): Request {
  const headers = new Headers();
  if (authUserId) headers.set("x-local-workflow-auth", authUserId);
  return new Request(LOCAL_ORIGIN, { method, headers });
}

async function seedStaff(pool: SqlClient, fixture: Fixture): Promise<void> {
  await pool.begin(async (tx) => {
    await tx`insert into teams (id, name) values
      (${fixture.teamA}, ${`Local document team A ${fixture.suffix}`}),
      (${fixture.teamB}, ${`Local document team B ${fixture.suffix}`})`;
    for (const member of staff(fixture)) {
      await tx`
        insert into users (id, name, email, role, team_id, active)
        values (
          ${member.userId},
          ${`Local document ${member.role} ${fixture.suffix}`},
          ${member.email},
          ${member.role},
          ${member.teamId},
          true
        )`;
      await tx`
        insert into staff_profiles (
          user_id, auth_user_id, role, team_id, capacity_points, active
        ) values (
          ${member.userId},
          ${member.authUserId},
          ${member.role},
          ${member.teamId},
          100,
          true
        )`;
    }
    await tx`update teams set manager_id=${fixture.admin.userId} where id=${fixture.teamA}`;
  });
}

async function cleanupFixture(
  pool: SqlClient,
  fixture: Fixture,
  created: CreatedRows,
): Promise<void> {
  const seededCompanyIds = [created.companyId, created.incorporationCompanyId].filter(
    (value): value is string => Boolean(value),
  );
  const incorporationCompanyRows = created.incorporationCaseId
    ? await pool<{ company_id: string | null }[]>`
        select company_id from incorporation_cases where id=${created.incorporationCaseId}`
    : [];
  const companyIds = uuidList([
    ...new Set([
      ...seededCompanyIds,
      ...incorporationCompanyRows
        .map((row) => row.company_id)
        .filter((value): value is string => Boolean(value)),
    ]),
  ]);
  const caseIds = uuidList([
    ...new Set([
      ...(created.caseId ? [created.caseId] : []),
      ...(
        await pool<{ id: string }[]>`
          select id from annual_return_cases where company_id=any(${companyIds}::uuid[])`
      ).map((row) => row.id),
    ]),
  ]);
  const corporateRequestIds = uuidList([
    ...new Set([
      ...(created.corporateRequestId ? [created.corporateRequestId] : []),
      ...(
        await pool<{ id: string }[]>`
          select id from corporate_change_requests where company_id=any(${companyIds}::uuid[])`
      ).map((row) => row.id),
    ]),
  ]);
  const incorporationCaseIds = uuidList([
    ...new Set([
      ...(created.incorporationCaseId ? [created.incorporationCaseId] : []),
      ...(
        await pool<{ id: string }[]>`
          select id from incorporation_cases where company_id=any(${companyIds}::uuid[])`
      ).map((row) => row.id),
    ]),
  ]);
  const workItemIds = uuidList(
    (
      await pool<{ id: string }[]>`
        select id from work_items
        where company_id=any(${companyIds}::uuid[])
           or annual_return_case_id=any(${caseIds}::uuid[])
           or corporate_change_request_id=any(${corporateRequestIds}::uuid[])`
    ).map((row) => row.id),
  );
  const documentIds = uuidList(
    (
      await pool<{ id: string }[]>`
        select id from documents where company_id=any(${companyIds}::uuid[])`
    ).map((row) => row.id),
  );
  const userIds = uuidList(staff(fixture).map((member) => member.userId));
  const teamIds = uuidList([fixture.teamA, fixture.teamB]);

  await pool.begin(async (tx) => {
    await tx`
      delete from notification_outbox
      where company_id=any(${companyIds}::uuid[]) or work_item_id=any(${workItemIds}::uuid[])`;
    await tx`delete from assignment_events where work_item_id=any(${workItemIds}::uuid[])`;
    await tx`delete from escalation_events where work_item_id=any(${workItemIds}::uuid[])`;
    await tx`
      delete from requirement_evidence_links
      where document_id=any(${documentIds}::uuid[])
         or requirement_instance_id in (
           select id from case_requirement_instances where case_id=any(${caseIds}::uuid[])
         )`;
    await tx`
      delete from document_findings
      where document_version_id in (
          select id from document_versions where document_id=any(${documentIds}::uuid[])
        )
        or requirement_instance_id in (
          select id from case_requirement_instances where case_id=any(${caseIds}::uuid[])
        )`;
    await tx`
      delete from payment_evidence_entries
      where case_id=any(${caseIds}::uuid[]) or document_id=any(${documentIds}::uuid[])`;
    await tx`
      update annual_return_cases set confirmation_document_id=null
      where id=any(${caseIds}::uuid[])`;
    await tx`
      update payments set payment_proof_document_id=null
      where case_id=any(${caseIds}::uuid[])`;
    await tx`
      update annual_return_checklist_items set document_id=null
      where case_id=any(${caseIds}::uuid[])`;
    await tx`delete from document_versions where document_id=any(${documentIds}::uuid[])`;
    await tx`
      delete from document_scan_jobs
      where intent_id in (
        select id from document_upload_intents where company_id=any(${companyIds}::uuid[])
      )`;
    await tx`
      delete from document_upload_intents where company_id=any(${companyIds}::uuid[])`;
    await tx`delete from documents where id=any(${documentIds}::uuid[])`;
    await tx`delete from case_requirement_instances where case_id=any(${caseIds}::uuid[])`;
    await tx`delete from case_parties where case_id=any(${caseIds}::uuid[])`;
    await tx`delete from case_notes where case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from annual_return_audit_events
      where case_id=any(${caseIds}::uuid[]) or actor_id=any(${userIds}::uuid[])`;
    await tx`
      delete from annual_return_reminder_events where case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from timeline_events
      where company_id=any(${companyIds}::uuid[]) or case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from payments
      where company_id=any(${companyIds}::uuid[]) or case_id=any(${caseIds}::uuid[])`;
    await tx`
      delete from annual_return_checklist_items where case_id=any(${caseIds}::uuid[])`;
    await tx`delete from work_items where id=any(${workItemIds}::uuid[])`;
    await tx`delete from annual_return_cases where id=any(${caseIds}::uuid[])`;
    await tx`
      delete from corporate_change_checklist_items
      where request_id=any(${corporateRequestIds}::uuid[])`;
    await tx`
      delete from corporate_change_requests where id=any(${corporateRequestIds}::uuid[])`;
    await tx`
      delete from incorporation_checklist_items
      where case_id=any(${incorporationCaseIds}::uuid[])`;
    await tx`
      delete from incorporation_cases where id=any(${incorporationCaseIds}::uuid[])`;
    await tx`delete from officers where company_id=any(${companyIds}::uuid[])`;
    await tx`delete from company_contacts where company_id=any(${companyIds}::uuid[])`;
    await tx`delete from companies where id=any(${companyIds}::uuid[])`;
    if (created.templateId) {
      await tx`delete from checklist_templates where id=${created.templateId}`;
    }
    await tx`update teams set manager_id=null where id=any(${teamIds}::uuid[])`;
    await tx`delete from staff_profiles where user_id=any(${userIds}::uuid[])`;
    await tx`delete from users where id=any(${userIds}::uuid[])`;
    await tx`delete from teams where id=any(${teamIds}::uuid[])`;
  });

  const [remaining] = await pool<
    {
      templates: number;
      companies: number;
      cases: number;
      work_items: number;
      documents: number;
      intents: number;
      versions: number;
      payment_evidence: number;
      requirements: number;
      evidence_links: number;
      incorporation_cases: number;
      corporate_requests: number;
      parties: number;
      officers: number;
      profiles: number;
      users: number;
      teams: number;
    }[]
  >`
    select
      (select count(*)::int from checklist_templates where id=${created.templateId ?? NO_UUID}) templates,
      (select count(*)::int from companies where id=any(${companyIds}::uuid[])) companies,
      (select count(*)::int from annual_return_cases where id=any(${caseIds}::uuid[])) cases,
      (select count(*)::int from work_items where id=any(${workItemIds}::uuid[])) work_items,
      (select count(*)::int from documents where id=any(${documentIds}::uuid[])) documents,
      (select count(*)::int from document_upload_intents where company_id=any(${companyIds}::uuid[])) intents,
      (select count(*)::int from document_versions where document_id=any(${documentIds}::uuid[])) versions,
      (select count(*)::int from payment_evidence_entries where case_id=any(${caseIds}::uuid[]) or document_id=any(${documentIds}::uuid[])) payment_evidence,
      (select count(*)::int from case_requirement_instances where case_id=any(${caseIds}::uuid[])) requirements,
      (select count(*)::int from requirement_evidence_links where document_id=any(${documentIds}::uuid[])) evidence_links,
      (select count(*)::int from incorporation_cases where id=any(${incorporationCaseIds}::uuid[])) incorporation_cases,
      (select count(*)::int from corporate_change_requests where id=any(${corporateRequestIds}::uuid[])) corporate_requests,
      (select count(*)::int from case_parties where case_id=any(${caseIds}::uuid[])) parties,
      (select count(*)::int from officers where company_id=any(${companyIds}::uuid[])) officers,
      (select count(*)::int from staff_profiles where user_id=any(${userIds}::uuid[])) profiles,
      (select count(*)::int from users where id=any(${userIds}::uuid[])) users,
      (select count(*)::int from teams where id=any(${teamIds}::uuid[])) teams`;
  expect(remaining).toEqual({
    templates: 0,
    companies: 0,
    cases: 0,
    work_items: 0,
    documents: 0,
    intents: 0,
    versions: 0,
    payment_evidence: 0,
    requirements: 0,
    evidence_links: 0,
    incorporation_cases: 0,
    corporate_requests: 0,
    parties: 0,
    officers: 0,
    profiles: 0,
    users: 0,
    teams: 0,
  });
}

describe.skipIf(!databaseUrl)("local document, filing and corporate workflow validation", () => {
  it("enforces document pause, quarantine, scan release, human review, payment evidence and readiness", async () => {
    const pool = database!;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const fixture = createFixture(suffix);
    const created: CreatedRows = {};
    const storedObjectKeys: string[] = [];
    const previousDocumentEnvironment = new Map<string, string | undefined>();
    for (const key of Object.keys(DOCUMENT_VALIDATION_ENV)) {
      previousDocumentEnvironment.set(key, process.env[key]);
    }
    const session = sessionFor(fixture);
    const authenticate = (member: FixturePerson) =>
      requireStaffActor(requestFor(member.authUserId, "POST"), { auth: session, sql: pool });
    const externalFetch = vi.fn(() => {
      throw new Error("External network access is forbidden during document validation.");
    });
    vi.stubGlobal("fetch", externalFetch);
    const storage = createDocumentStorage(createMemoryR2Bucket());
    let scannerMode: "clean" | "misbound" | "reject" = "clean";

    await seedStaff(pool, fixture);
    try {
      const admin = await authenticate(fixture.admin);
      const owner = await authenticate(fixture.caseOwner);
      const outsider = await authenticate(fixture.outsider);
      const clientRepository = createClientRepository({ sql: pool });
      const annualReturnRepository = createAnnualReturnRepository({ sql: pool });
      const documentRepository = createDocumentRepository({ sql: pool });
      const evidenceService = createAnnualReturnEvidenceService({ sql: pool });
      const paymentService = createPaymentEvidenceService({ sql: pool });
      const scanner = (): IdentifiedDocumentScanner => ({
        verdictSource: "provider",
        async scan(input) {
          const stored = await storage.get(input.objectKey);
          if (!stored) throw new Error("Local document object was not found.");
          const storedBytes = Buffer.from(stored.body);
          const digest = createHash("sha256").update(storedBytes).digest("hex");
          const documentVersionId = input.documentVersionId ?? randomUUID();
          if (scannerMode === "misbound") {
            return {
              status: "clean",
              providerReference: "local-provider-misbound",
              verifiedChecksum: digest,
              verifiedByteSize: storedBytes.byteLength,
              documentVersionId: randomUUID(),
            };
          }
          if (scannerMode === "reject") {
            if (!storedBytes.toString("utf8").includes("LOCAL-SCANNER-REJECT")) {
              throw new Error("Reject fixture received unexpected bytes.");
            }
            return {
              status: "rejected",
              reason: "local-fixture-marker",
              providerReference: "local-provider-rejected",
            };
          }
          return {
            status: "clean",
            providerReference: "local-provider-clean",
            verifiedChecksum: digest,
            verifiedByteSize: storedBytes.byteLength,
            documentVersionId,
          };
        },
      });
      const documentDependencies: DocumentOperationDependencies = {
        repository: documentRepository,
        storage,
        createScanner: scanner,
        authorizeDocument: async (candidate, subject) => {
          const current = await requireStaffActor(requestFor(candidate.authUserId), {
            auth: session,
            sql: pool,
          });
          if (
            !current.active ||
            current.authUserId !== candidate.authUserId ||
            current.userId !== candidate.userId ||
            current.role !== candidate.role ||
            current.teamId !== candidate.teamId
          ) {
            throw new Error("Forbidden: document actor authority changed; reload your session.");
          }
          assertStaffDocumentAccess(current, subject);
        },
      };

      const crNumber = String(randomInt(10_000_000, 89_000_000));
      const client = await createClientForActor(
        admin,
        {
          companyName: `Local document client ${suffix} Limited`,
          crNumber,
          brNumber: `${crNumber}-000`,
          incorporationDate: "2020-01-01",
          annualReturnBasisDate: "2098-03-01",
          registeredOffice: "Loopback document office, Hong Kong",
          companySecretary: "Local validation secretary Limited",
          ownerId: fixture.caseOwner.userId,
          teamId: fixture.teamA,
          contacts: [],
        },
        clientRepository,
      );
      created.companyId = client.id;

      const templateId = randomUUID();
      created.templateId = templateId;
      await pool`
        insert into checklist_templates (
          id, name, service_type, description, active, documents, reminders, risk_rules
        ) values (
          ${templateId},
          ${`Local evidence template ${suffix}`},
          'Annual Return — Private Ltd',
          'One-requirement local evidence validation template',
          true,
          ${pool.json([
            {
              id: "local-nar1",
              label: "NAR1 form",
              required: true,
              daysBeforeDue: 7,
            },
          ])}::jsonb,
          '[]'::jsonb,
          '[]'::jsonb
        )`;
      const annualReturnCase = await createAnnualReturnCaseForActor(
        admin,
        {
          companyId: client.id,
          templateId,
          ownerId: fixture.caseOwner.userId,
          invoiceNumber: `DOC-${suffix}`,
          feeAmount: 3800,
        },
        { repository: annualReturnRepository },
      );
      created.caseId = annualReturnCase.id;
      const checklistItem = annualReturnCase.checklist[0];
      if (!checklistItem || !annualReturnCase.payment) {
        throw new Error("Annual return case fixture did not create evidence prerequisites.");
      }

      const initial = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      expect(initial?.readiness?.readyToPrepare).toBe(false);
      expect(initial?.readiness?.blockers.map((blocker) => blocker.code)).toEqual(
        expect.arrayContaining([
          "requirements_unknown",
          "required_document_missing",
          "payment_not_received",
        ]),
      );

      const parties = await listAnnualReturnCasePartiesForActor(
        owner,
        { caseId: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      expect(parties).toHaveLength(1);
      expect(parties[0]).toMatchObject({ partyType: "secretary", confirmedByUserId: null });
      expect(
        await confirmAnnualReturnCasePartyForActor(
          owner,
          { caseId: annualReturnCase.id, partyId: parties[0]!.id },
          { repository: annualReturnRepository },
        ),
      ).toEqual({ confirmed: true, requirementsCreated: 1 });
      const afterParty = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      const afterPartyBlockers =
        afterParty?.readiness?.blockers.map((blocker) => blocker.code) ?? [];
      expect(afterPartyBlockers).not.toContain("party_applicability_unknown");
      expect(afterPartyBlockers).not.toContain("requirements_unknown");
      expect(afterPartyBlockers).toEqual(
        expect.arrayContaining(["required_document_missing", "payment_not_received"]),
      );

      const evidenceBody = Buffer.from(`%PDF-1.4\nlocal evidence ${suffix}\n`);
      const evidenceChecksum = createHash("sha256").update(evidenceBody).digest("hex");
      const evidenceUploadInput = {
        companyId: client.id,
        caseId: annualReturnCase.id,
        checklistItemId: checklistItem.id,
        category: "registry" as const,
        fileName: "nar1-form.pdf",
        contentType: "application/pdf",
        sizeBytes: evidenceBody.byteLength,
        checksum: evidenceChecksum,
      };

      expect(currentOperatingProfile().allows.documentUploadIntake).toBe("disabled");
      await expect(
        createDocumentUploadIntentForActor(owner, evidenceUploadInput, documentDependencies),
      ).rejects.toThrow(/does not allow document uploads/i);
      const [blockedUpload] = await pool<{ count: number }[]>`
        select count(*)::int count from document_upload_intents where company_id=${client.id}`;
      expect(blockedUpload?.count).toBe(0);

      Object.assign(process.env, DOCUMENT_VALIDATION_ENV);
      expect(currentOperatingProfile()).toMatchObject({
        id: "standard",
        valid: true,
        allows: {
          outboundClientChannels: [],
          automaticReminderSweeps: false,
          documentUploadIntake: "allowed",
          documentScanRelease: true,
        },
      });

      await expect(
        createDocumentUploadIntentForActor(outsider, evidenceUploadInput, documentDependencies),
      ).rejects.toThrow(/outside your scope/i);

      const intent = await createDocumentUploadIntentForActor(
        owner,
        evidenceUploadInput,
        documentDependencies,
      );
      storedObjectKeys.push(intent.objectKey);
      const uploaded = await finalizeDocumentUploadForActor(
        owner,
        intent.id,
        new Uint8Array(evidenceBody),
        documentDependencies,
      );
      expect((await documentRepository.getDocument(uploaded.id))?.uploadStatus).toBe("quarantined");
      await expect(
        downloadDocumentForActor(owner, uploaded.id, documentDependencies),
      ).rejects.toThrow(/quarantined/i);

      const afterUpload = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      expect(afterUpload?.checklist[0]).toMatchObject({
        status: "Received",
        verifiedAt: null,
      });

      const previousScanPause = process.env.KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE;
      process.env.KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE = "1";
      try {
        await expect(
          scanQuarantinedDocumentForActor(owner, intent.id, documentDependencies),
        ).rejects.toThrow(/does not allow document scan release/i);
      } finally {
        process.env.KOSSILON_PAUSE_DOCUMENT_SCAN_RELEASE = previousScanPause;
      }

      scannerMode = "misbound";
      await expect(
        scanQuarantinedDocumentForActor(owner, intent.id, documentDependencies),
      ).rejects.toThrow(/version changed/i);
      expect((await documentRepository.getUploadIntent(intent.id))?.status).toBe("quarantined");

      scannerMode = "clean";
      const scanned = await scanQuarantinedDocumentForActor(owner, intent.id, documentDependencies);
      expect(scanned).toMatchObject({
        status: "available",
        scanVerdictSource: "provider",
        scannedVersionId: uploaded.currentVersionId,
      });
      const downloaded = await downloadDocumentForActor(owner, uploaded.id, documentDependencies);
      expect(Buffer.from(downloaded.body)).toEqual(evidenceBody);
      await expect(
        downloadDocumentForActor(outsider, uploaded.id, documentDependencies),
      ).rejects.toThrow(/outside your scope/i);

      const reviewedEvidence = await reviewAnnualReturnEvidenceForActor(
        owner,
        {
          caseId: annualReturnCase.id,
          documentId: uploaded.id,
          expectedDocumentVersionId: uploaded.currentVersionId!,
          checklistItemId: checklistItem.id,
          decision: "verified",
        },
        { service: evidenceService },
      );
      expect(reviewedEvidence.document.reviewStatus).toBe("verified");
      expect(reviewedEvidence.caseItem.checklist[0]?.status).toBe("Verified");
      const afterChecklist = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      const afterChecklistBlockers =
        afterChecklist?.readiness?.blockers.map((blocker) => blocker.code) ?? [];
      expect(afterChecklist?.readiness?.readyToPrepare).toBe(false);
      expect(afterChecklistBlockers).toContain("payment_not_received");
      expect(afterChecklistBlockers).not.toContain("required_document_missing");
      expect(afterChecklistBlockers).not.toContain("internal_review_pending");

      const proofBody = Buffer.from(`%PDF-1.4\nlocal payment proof ${suffix}\n`);
      const proofChecksum = createHash("sha256").update(proofBody).digest("hex");
      const proofIntent = await createDocumentUploadIntentForActor(
        owner,
        {
          companyId: client.id,
          caseId: annualReturnCase.id,
          category: "payment",
          fileName: "payment-proof.pdf",
          contentType: "application/pdf",
          sizeBytes: proofBody.byteLength,
          checksum: proofChecksum,
        },
        documentDependencies,
      );
      storedObjectKeys.push(proofIntent.objectKey);
      const proofDocument = await finalizeDocumentUploadForActor(
        owner,
        proofIntent.id,
        new Uint8Array(proofBody),
        documentDependencies,
      );
      await scanQuarantinedDocumentForActor(owner, proofIntent.id, documentDependencies);
      const availableProof = await documentRepository.getDocument(proofDocument.id);
      expect(availableProof).toMatchObject({
        uploadStatus: "available",
        scanVerdictSource: "provider",
      });
      const proofVersionId = availableProof!.currentVersionId!;
      const beforePayment = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      expect(beforePayment?.payment?.status).toBe("Payment pending");
      expect(beforePayment?.readiness?.readyToPrepare).toBe(false);

      const recorded = await recordAnnualReturnPaymentEvidenceForActor(
        owner,
        {
          caseId: annualReturnCase.id,
          paymentId: annualReturnCase.payment.id,
          documentId: proofDocument.id,
          proofVersionId,
          expectedVersion: beforePayment!.readiness!.sourceVersion!,
          amount: "3800",
          receivedOn: hongKongBusinessDate(),
          reference: `local-${suffix}`,
        },
        paymentService,
      );
      expect(recorded.payment?.status).toBe("Payment pending");
      expect(recorded.payment?.evidenceEntries).toEqual([
        expect.objectContaining({ status: "pending", amount: 3800 }),
      ]);
      const beforePaymentReview = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      const reviewedPayment = await reviewAnnualReturnPaymentEvidenceForActor(
        owner,
        {
          caseId: annualReturnCase.id,
          paymentId: annualReturnCase.payment.id,
          documentId: proofDocument.id,
          proofVersionId,
          expectedVersion: beforePaymentReview!.readiness!.sourceVersion!,
          decision: "verified",
        },
        paymentService,
      );
      expect(reviewedPayment.payment).toMatchObject({
        status: "Payment received",
        receivedAmount: 3800,
        balance: 0,
        paymentProofDocumentId: proofDocument.id,
      });

      const ready = await getAnnualReturnCaseForActor(
        owner,
        { id: annualReturnCase.id },
        { repository: annualReturnRepository },
      );
      expect(ready?.readiness).toMatchObject({
        readyToPrepare: true,
        readyForApproval: true,
        readyToTransmit: false,
      });
      expect(ready?.readiness?.manifestPayload).toEqual(expect.any(String));
      const readyBlockers = ready?.readiness?.blockers.map((blocker) => blocker.code) ?? [];
      expect(readyBlockers).toEqual(
        expect.arrayContaining(["package_not_approved", "destination_unavailable"]),
      );
      expect(readyBlockers).not.toContain("payment_not_received");
      expect(readyBlockers).not.toContain("required_evidence_unverified");

      const rejectedBody = Buffer.from(`%PDF-1.4\nLOCAL-SCANNER-REJECT ${suffix}\n`);
      const rejectedChecksum = createHash("sha256").update(rejectedBody).digest("hex");
      const rejectedIntent = await createDocumentUploadIntentForActor(
        owner,
        {
          companyId: client.id,
          caseId: annualReturnCase.id,
          category: "other",
          fileName: "local-rejected.pdf",
          contentType: "application/pdf",
          sizeBytes: rejectedBody.byteLength,
          checksum: rejectedChecksum,
        },
        documentDependencies,
      );
      storedObjectKeys.push(rejectedIntent.objectKey);
      const rejectedDocument = await finalizeDocumentUploadForActor(
        owner,
        rejectedIntent.id,
        new Uint8Array(rejectedBody),
        documentDependencies,
      );
      scannerMode = "reject";
      const rejected = await scanQuarantinedDocumentForActor(
        owner,
        rejectedIntent.id,
        documentDependencies,
      );
      expect(rejected).toMatchObject({ status: "rejected", scanVerdictSource: "provider" });
      expect((await documentRepository.getDocument(rejectedDocument.id))?.uploadStatus).toBe(
        "rejected",
      );
      expect(await storage.head(rejectedIntent.objectKey)).toMatchObject({
        checksum: rejectedChecksum,
        sizeBytes: rejectedBody.byteLength,
      });
      await expect(
        downloadDocumentForActor(owner, rejectedDocument.id, documentDependencies),
      ).rejects.toThrow(/rejected by malware scanning/i);

      const [reminderSafety] = await pool<
        {
          reminder_activation_id: string | null;
          reminder_revision: string;
          reminders_sent: number;
          contacts: number;
          outbox: number;
          reminder_events: number;
          whatsapp_messages: number;
        }[]
      >`
        select
          c.reminder_activation_id,
          c.reminder_revision::text,
          arc.reminders_sent,
          (select count(*)::int from company_contacts where company_id=c.id) contacts,
          (select count(*)::int from notification_outbox where company_id=c.id) outbox,
          (select count(*)::int from annual_return_reminder_events where case_id=arc.id) reminder_events,
          (select count(*)::int from whatsapp_messages where company_id=c.id) whatsapp_messages
        from companies c
        join annual_return_cases arc on arc.company_id=c.id
        where c.id=${client.id} and arc.id=${annualReturnCase.id}`;
      expect(reminderSafety).toEqual({
        reminder_activation_id: null,
        reminder_revision: "0",
        reminders_sent: 0,
        contacts: 0,
        outbox: 0,
        reminder_events: 0,
        whatsapp_messages: 0,
      });
      expect(
        await listAnnualReturnReminderEvidenceForActor(
          owner,
          { caseId: annualReturnCase.id },
          { repository: annualReturnRepository },
        ),
      ).toEqual({ remindersSent: 0, events: [] });
    } finally {
      for (const [key, value] of previousDocumentEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      for (const key of storedObjectKeys) await storage.delete(key).catch(() => undefined);
      try {
        await cleanupFixture(pool, fixture, created);
      } finally {
        vi.unstubAllGlobals();
      }
    }
    expect(externalFetch).not.toHaveBeenCalled();
  }, 90_000);

  it("completes an incorporation and follow-on address change through scoped staff transitions", async () => {
    const pool = database!;
    const suffix = randomUUID().replaceAll("-", "").slice(0, 8);
    const fixture = createFixture(suffix);
    const created: CreatedRows = {};
    const session = sessionFor(fixture);
    const authenticate = (member: FixturePerson) =>
      requireStaffActor(requestFor(member.authUserId, "POST"), { auth: session, sql: pool });
    const externalFetch = vi.fn(() => {
      throw new Error("External network access is forbidden during incorporation validation.");
    });
    vi.stubGlobal("fetch", externalFetch);

    await seedStaff(pool, fixture);
    try {
      const owner = await authenticate(fixture.caseOwner);
      const outsider = await authenticate(fixture.outsider);
      await expect(
        requireActor(requestFor(fixture.unprovisioned.authUserId), { auth: session, sql: pool }),
      ).rejects.toThrow(/not provisioned/i);
      const clientRepository = createClientRepository({ sql: pool });
      const incorporationRepository = createIncorporationRepository({ sql: pool });
      const corporateChangeRepository = createCorporateChangeRequestRepository(undefined, {
        sql: pool,
      });

      const incorporation = await incorporationRepository.createCase({
        proposedCompanyNameEn: `Local incorporated ${suffix} Limited`,
        proposedCompanyNameZh: null,
        proposedRegisteredOffice: "1 Local Incorporation Street, Hong Kong",
        proposedCompanySecretary: "Local Incorporation Secretary Limited",
        registeredCapital: 10000,
        businessNature: "Professional services",
        ownerId: fixture.caseOwner.userId,
        teamId: fixture.teamA,
        targetCompletionDate: "2098-09-01",
        actorId: fixture.caseOwner.userId,
      });
      created.incorporationCaseId = incorporation.id;
      expect(incorporation).toMatchObject({
        status: "Intake",
        ownerId: fixture.caseOwner.userId,
        teamId: fixture.teamA,
        companyId: null,
      });
      expect(incorporation.checklist.length).toBeGreaterThan(0);
      expect(incorporation.checklist.every((item) => item.status === "Missing")).toBe(true);

      const firstItem = incorporation.checklist[0]!;
      await expect(
        updateIncorporationChecklistItemForActor(
          outsider,
          {
            caseId: incorporation.id,
            itemId: firstItem.id,
            status: "Received",
            note: "Out-of-scope attempt",
          },
          incorporationRepository,
        ),
      ).rejects.toThrow(/^Forbidden:/);
      await expect(
        getIncorporationCaseForActor(outsider, incorporation.id, {
          repository: incorporationRepository,
        }),
      ).rejects.toThrow(/^Forbidden:/);

      const received = await updateIncorporationChecklistItemForActor(
        owner,
        {
          caseId: incorporation.id,
          itemId: firstItem.id,
          status: "Received",
          note: "Received locally",
        },
        incorporationRepository,
      );
      const receivedItem = received.checklist.find((item) => item.id === firstItem.id)!;
      expect(receivedItem.receivedAt).not.toBeNull();
      expect(receivedItem.verifiedAt).toBeNull();
      let verifiedCase = await updateIncorporationChecklistItemForActor(
        owner,
        {
          caseId: incorporation.id,
          itemId: firstItem.id,
          status: "Verified",
          note: "Verified locally",
        },
        incorporationRepository,
      );
      const verifiedItem = verifiedCase.checklist.find((item) => item.id === firstItem.id)!;
      expect(verifiedItem.receivedAt).toBe(receivedItem.receivedAt);
      expect(verifiedItem.verifiedAt).not.toBeNull();
      for (const item of incorporation.checklist.slice(1)) {
        verifiedCase = await updateIncorporationChecklistItemForActor(
          owner,
          {
            caseId: incorporation.id,
            itemId: item.id,
            status: "Verified",
            note: "Verified locally",
          },
          incorporationRepository,
        );
      }
      expect(verifiedCase.checklist.every((item) => item.status === "Verified")).toBe(true);

      await expect(
        incorporationRepository.updateCaseStatus({
          caseId: incorporation.id,
          status: "Ready to file",
          actorId: fixture.caseOwner.userId,
        }),
      ).rejects.toThrow(/Cannot move a case from Intake to Ready to file/);
      for (const status of [
        "Documents pending",
        "Ready to file",
        "Filed with Registrar",
      ] as const) {
        expect(
          (
            await incorporationRepository.updateCaseStatus({
              caseId: incorporation.id,
              status,
              actorId: fixture.caseOwner.userId,
            })
          ).status,
        ).toBe(status);
      }

      for (const item of incorporation.checklist) {
        await incorporationRepository.updateChecklistItem({
          caseId: incorporation.id,
          itemId: item.id,
          status: "Verified",
          note: null,
          actorId: fixture.caseOwner.userId,
        });
      }

      const incorporatedNumber = String(randomInt(10_000_000, 89_000_000));
      const completedIncorporation = await incorporationRepository.completeCase({
        caseId: incorporation.id,
        crNumber: incorporatedNumber,
        brNumber: `${incorporatedNumber}-000`,
        incorporationDate: "2098-08-01",
        actorId: fixture.caseOwner.userId,
      });
      if (!completedIncorporation.companyId) {
        throw new Error("Incorporation completion did not create a company.");
      }
      created.incorporationCompanyId = completedIncorporation.companyId;
      expect(completedIncorporation.status).toBe("Completed");
      const [incorporatedCompany] = await pool<
        {
          company_name: string;
          annual_return_basis_date: string;
          reminder_activation_id: string | null;
        }[]
      >`
        select company_name, annual_return_basis_date::text, reminder_activation_id
        from companies where id=${created.incorporationCompanyId}`;
      expect(incorporatedCompany).toEqual({
        company_name: `Local incorporated ${suffix} Limited`,
        annual_return_basis_date: "2099-08-01",
        reminder_activation_id: null,
      });
      const [secretary] = await pool<{ officer_type: string; name: string }[]>`
        select officer_type, name from officers where company_id=${created.incorporationCompanyId}`;
      expect(secretary).toEqual({
        officer_type: "secretary",
        name: "Local Incorporation Secretary Limited",
      });

      const newRegisteredOffice = "88 Local Validation Road, Hong Kong";
      const changeInput = {
        changeType: "address_change" as const,
        companyId: created.incorporationCompanyId,
        quotedFee: 2800,
        newRegisteredOffice,
      };
      await expect(
        createCorporateChangeRequestForActor(outsider, changeInput, {
          repository: corporateChangeRepository,
        }),
      ).rejects.toThrow(/^Forbidden:/);
      const changeRequest = await createCorporateChangeRequestForActor(owner, changeInput, {
        repository: corporateChangeRepository,
      });
      created.corporateRequestId = changeRequest.id;
      expect(changeRequest).toMatchObject({
        status: "Requested",
        changeType: "address_change",
        companyId: created.incorporationCompanyId,
        newRegisteredOffice,
      });
      expect(changeRequest.checklistItems).toHaveLength(3);
      await expect(
        getCorporateChangeRequestForActor(outsider, changeRequest.id, {
          repository: corporateChangeRepository,
        }),
      ).rejects.toThrow(/^Forbidden:/);
      await expect(
        corporateChangeRepository.transitionStatus({
          requestId: changeRequest.id,
          toStatus: "Filed with Registrar",
          actorId: fixture.caseOwner.userId,
        }),
      ).rejects.toThrow(/Cannot transition from Requested to Filed with Registrar/);

      for (const item of changeRequest.checklistItems) {
        const updated = await corporateChangeRepository.updateChecklistItemStatus({
          requestId: changeRequest.id,
          itemId: item.id,
          status: "Verified",
          note: "Verified locally",
          actorId: fixture.caseOwner.userId,
        });
        expect(updated.checklistItems.find((candidate) => candidate.id === item.id)?.status).toBe(
          "Verified",
        );
      }
      for (const toStatus of [
        "Documents pending",
        "Ready to file",
        "Filed with Registrar",
      ] as const) {
        expect(
          (
            await corporateChangeRepository.transitionStatus({
              requestId: changeRequest.id,
              toStatus,
              actorId: fixture.caseOwner.userId,
            })
          ).status,
        ).toBe(toStatus);
      }
      const completedChange = await corporateChangeRepository.completeRequest({
        requestId: changeRequest.id,
        actorId: fixture.caseOwner.userId,
      });
      expect(completedChange.status).toBe("Completed");
      expect(
        (await clientRepository.getClient(created.incorporationCompanyId))?.registeredOffice,
      ).toBe(newRegisteredOffice);
      const [workItem] = await pool<{ status: string }[]>`
        select status from work_items
        where corporate_change_request_id=${changeRequest.id}`;
      expect(workItem?.status).toBe("completed");

      const [safety] = await pool<
        {
          reminder_activation_id: string | null;
          reminder_revision: string;
          contacts: number;
          outbox: number;
          annual_cases: number;
        }[]
      >`
        select
          c.reminder_activation_id,
          c.reminder_revision::text,
          (select count(*)::int from company_contacts where company_id=c.id) contacts,
          (select count(*)::int from notification_outbox where company_id=c.id) outbox,
          (select count(*)::int from annual_return_cases where company_id=c.id) annual_cases
        from companies c where c.id=${created.incorporationCompanyId}`;
      expect(safety).toEqual({
        reminder_activation_id: null,
        reminder_revision: "0",
        contacts: 0,
        outbox: 0,
        annual_cases: 0,
      });
    } finally {
      try {
        await cleanupFixture(pool, fixture, created);
      } finally {
        vi.unstubAllGlobals();
      }
    }
    expect(externalFetch).not.toHaveBeenCalled();
  }, 60_000);
});
