import "dotenv/config";
import { createHash } from "node:crypto";
import { createNotificationDispatcher } from "@/features/notifications/dispatcher";
import { createDocumentRepository } from "@/features/documents/repository";
import { createDocumentScanJobRepository } from "@/features/documents/scan-jobs";
import { drainDocumentScanJobs } from "@/features/documents/scan-worker";
import { createLiveDocumentScanner } from "@/features/documents/live-scanner";
import { buildReminderPreview } from "@/features/operations/reminder-preview";
import { createReminderPreviewRepository } from "@/features/operations/reminder-preview-repository";
import { englishPdf } from "@/test/synthetic-pdf";
import { getClientPortalCaseForActor } from "./client-portal-server-fns";
import { createAnnualReturnEvidenceService } from "./evidence-service";

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWhatsAppRepository } from "@/features/whatsapp/repository";
import * as notificationOutbox from "@/features/notifications/outbox";
import { createSqlClient, type SqlClient } from "@/server/db/client";
import { ensureWorkItemForEvent } from "@/features/work-items/repository";
import { createAnnualReturnRepository, hongKongBusinessDate } from "./repository";
import { assertAnnualReturnStatusActionAllowed } from "./server-fns";
import type { AnnualReturnStatus, ChecklistStatus, PaymentStatus } from "./types";
import { queueAnnualReturnWhatsAppReminder } from "./whatsapp-reminders";

const databaseUrl = process.env.TEST_DATABASE_URL;

const USER_AMY_ID = "20000000-0000-0000-0000-000000000001";
const USER_KEN_ID = "20000000-0000-0000-0000-000000000002";
const USER_MEI_ID = "20000000-0000-0000-0000-000000000003";
const USER_PRIYA_ID = "20000000-0000-0000-0000-000000000004";
const USER_SAM_ID = "20000000-0000-0000-0000-000000000005";
const TEAM_ANNUAL_RETURN_ID = "10000000-0000-0000-0000-000000000001";
const TEAM_EVIDENCE_ID = "10000000-0000-0000-0000-000000000002";
const TEST_COMPANY_UUID_PREFIX = "90000000";
const TEST_CASE_UUID_PREFIX = "91000000";
const TEST_DOCUMENT_UUID_PREFIX = "92000000";
const TEST_CHECKLIST_UUID_PREFIX = "93000000";
const TEST_PAYMENT_UUID_PREFIX = "94000000";
/**
 * Teardown matches on these prefixes rather than on an enumerated sequence list.
 *
 * The list was silently short. It stopped at 32 while this file went on creating
 * fixtures at 41-46, so six companies and everything hanging off them survived
 * every teardown. Nothing failed at the time, because the leak only bites the
 * NEXT run: a second run against the same database re-inserts those ids and dies
 * on the primary key. CI builds an empty Postgres and runs once, so CI cannot
 * see this at all -- it cost three local container rebuilds instead.
 *
 * A prefix covers a fixture added tomorrow at any sequence, with nobody having
 * to remember to widen anything.
 */
const TEST_COMPANY_ID_LIKE = `${TEST_COMPANY_UUID_PREFIX}-%`;
const TEST_CASE_ID_LIKE = `${TEST_CASE_UUID_PREFIX}-%`;
const TEST_DOCUMENT_ID_LIKE = `${TEST_DOCUMENT_UUID_PREFIX}-%`;
const TEST_CHECKLIST_ID_LIKE = `${TEST_CHECKLIST_UUID_PREFIX}-%`;
const TEST_PAYMENT_ID_LIKE = `${TEST_PAYMENT_UUID_PREFIX}-%`;
/** Keeps every `= any(...)` parameter non-empty so the driver can type it. */
const NO_FIXTURE_MATCH_UUID = "00000000-0000-0000-0000-000000000000";
const INTEGRATION_TEST_TIMEOUT_MS = 20_000;
// Kept as a single literal so the raw-SQL insert and its expected-value
// assertion in "returns numeric recommendation_score as a string" can never
// drift apart.
const RECOMMENDATION_SCORE_TEXT = "0.8750";

type ClosableRepository = ReturnType<typeof createAnnualReturnRepository>;

const repositories: ClosableRepository[] = [];
let testSql: SqlClient | undefined;

type MutableAnnualReturnFixtureOptions = {
  sequence: number;
  currentStatus?: AnnualReturnStatus;
  locked?: boolean;
  remindersSent?: number;
  checklistStatus?: ChecklistStatus;
  checklistDocument?: boolean;
  paymentStatus?: PaymentStatus;
  paymentProof?: boolean;
  filingProof?: boolean;
  ownerId?: string;
  reviewerId?: string;
  teamId?: string;
};

type MutableAnnualReturnFixture = {
  companyId: string;
  caseId: string;
  checklistItemId: string;
  evidenceDocumentId: string;
  paymentProofDocumentId: string;
  confirmationDocumentId: string;
  paymentId: string;
};

function repositoryFor(
  today = "2026-07-05",
  reminderChannels = { whatsapp: true, email: true },
): ClosableRepository {
  const repository = createAnnualReturnRepository(databaseUrl!, { today, reminderChannels });
  repositories.push(repository);
  return repository;
}

function testUuid(prefix: string, sequence: number): string {
  return `${prefix}-0000-0000-0000-${String(sequence).padStart(12, "0")}`;
}

/** Isolated fixture metadata for receipt gates, never a live scanner/receipt claim. */
async function seedReviewedPaymentEvidence(fixture: MutableAnnualReturnFixture) {
  const sql = sqlForTests();
  const hash = Array.from(
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fixture.paymentId)),
    ),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  await sql.begin(async (tx) => {
    const [intent] = await tx<
      { id: string }[]
    >`insert into document_upload_intents(company_id,case_id,document_id,requested_by_auth_user_id,category,file_name,content_type,expected_size_bytes,checksum_sha256,object_key,status,scan_verdict_source,expires_at) select d.company_id,d.case_id,d.id,'synthetic-local','payment',d.file_name,'application/pdf',4,${hash},d.storage_url,'available','provider','2099-01-01' from documents d where d.id=${fixture.paymentProofDocumentId} returning id`;
    const [version] = await tx<
      { id: string }[]
    >`insert into document_versions(document_id,version_number,declared_checksum_sha256,declared_byte_size,verified_checksum_sha256,verified_byte_size,verified_at,content_type,file_name,storage_url,intent_id,created_at) select id,1,${hash},4,${hash},4,'2026-07-05T09:00:00Z','application/pdf',file_name,storage_url,${intent.id},'2026-07-05T09:00:00Z' from documents where id=${fixture.paymentProofDocumentId} returning id`;
    // Injected local contract facts only; this is not provider/byte-reading UAT.
    await tx`update document_upload_intents set scan_document_version_id=${version.id} where id=${intent.id}`;
    await tx`update documents set verified_at='2026-07-05T10:00:00Z',reviewed_document_version_id=${version.id} where id=${fixture.paymentProofDocumentId}`;
    await tx`insert into payment_evidence_entries(payment_id,case_id,document_id,proof_version_id,proof_sha256,amount,received_on,status,recorded_by,reviewed_by,reviewed_at) values(${fixture.paymentId},${fixture.caseId},${fixture.paymentProofDocumentId},${version.id},${hash},3800,'2026-07-05','verified',${USER_AMY_ID},${USER_KEN_ID},'2026-07-05T10:00:00Z')`;
  });
}

function sqlForTests(): SqlClient {
  if (!databaseUrl) {
    throw new Error("TEST_DATABASE_URL is required for annual return integration tests.");
  }

  testSql ??= createSqlClient(databaseUrl, { max: 1 });
  return testSql;
}

function timestampForChecklistStatus(status: ChecklistStatus, kind: "received" | "verified") {
  if (status === "Missing") return null;
  if (kind === "verified" && status !== "Verified") return null;
  return kind === "received" ? "2026-07-02T09:00:00.000Z" : "2026-07-03T10:00:00.000Z";
}

async function cleanupAnnualReturnTestFixtures() {
  if (!databaseUrl) return;

  const sql = sqlForTests();

  await sql.begin(async (tx) => {
    const idsOf = (rows: readonly { id: string }[]): string[] =>
      rows.length > 0 ? rows.map((row) => row.id) : [NO_FIXTURE_MATCH_UUID];

    const companyIds = idsOf(
      await tx<{ id: string }[]>`
        select id from companies where id::text like ${TEST_COMPANY_ID_LIKE}
      `,
    );
    const caseIds = idsOf(
      await tx<{ id: string }[]>`
        select id
        from annual_return_cases
        where id::text like ${TEST_CASE_ID_LIKE}
          or company_id = any(${companyIds}::uuid[])
      `,
    );
    const checklistItemIds = idsOf(
      await tx<{ id: string }[]>`
        select id
        from annual_return_checklist_items
        where id::text like ${TEST_CHECKLIST_ID_LIKE}
          or case_id = any(${caseIds}::uuid[])
      `,
    );
    const paymentIds = idsOf(
      await tx<{ id: string }[]>`
        select id
        from payments
        where id::text like ${TEST_PAYMENT_ID_LIKE}
          or case_id = any(${caseIds}::uuid[])
      `,
    );
    const documentIds = idsOf(
      await tx<{ id: string }[]>`
        select id
        from documents
        where id::text like ${TEST_DOCUMENT_ID_LIKE}
          or case_id = any(${caseIds}::uuid[])
          or company_id = any(${companyIds}::uuid[])
      `,
    );

    await tx`
      update annual_return_cases
      set confirmation_document_id = null
      where id = any(${caseIds}::uuid[])
    `;
    await tx`
      update annual_return_checklist_items
      set document_id = null
      where id = any(${checklistItemIds}::uuid[])
        or case_id = any(${caseIds}::uuid[])
    `;
    await tx`
      update payments
      set payment_proof_document_id = null
      where id = any(${paymentIds}::uuid[])
        or case_id = any(${caseIds}::uuid[])
    `;
    await tx`delete from payment_evidence_entries where case_id=any(${caseIds}::uuid[]) or payment_id=any(${paymentIds}::uuid[])`;
    await tx`
      delete from whatsapp_webhook_events
      where normalized_message_id in (
        select id
        from whatsapp_messages
        where case_id = any(${caseIds}::uuid[])
          or company_id = any(${companyIds}::uuid[])
      )
    `;
    await tx`
      delete from whatsapp_messages
      where case_id = any(${caseIds}::uuid[])
        or company_id = any(${companyIds}::uuid[])
    `;
    await tx`
      delete from whatsapp_templates
      where template_name = 'annual_return_manual_reminder'
        and created_by in (${USER_AMY_ID}, ${USER_KEN_ID}, ${USER_MEI_ID}, ${USER_PRIYA_ID})
    `;
    await tx`
      delete from whatsapp_contacts
      where company_id = any(${companyIds}::uuid[])
        or phone_e164 in ('+85261234567', '+85255550123')
    `;
    // Before companies: notification_outbox references companies with ON DELETE
    // RESTRICT, so any test that queues a reminder leaves a row that blocks the
    // company delete below — and one failed teardown fails every later test.
    await tx`
      delete from notification_outbox
      where company_id = any(${companyIds}::uuid[])
        or work_item_id in (
          select id from work_items where annual_return_case_id = any(${caseIds}::uuid[])
        )
    `;
    await tx`delete from reminder_logs where case_id = any(${caseIds}::uuid[])`;
    await tx`delete from annual_return_audit_events where case_id = any(${caseIds}::uuid[])`;
    // annual_return_reminder_events.case_id deliberately has no ON DELETE CASCADE
    // (durability intent, matching annual_return_audit_events above), so it must
    // be cleared before the annual_return_cases delete below or that delete fails
    // with a foreign-key violation for any test that wrote a reminder event.
    await tx`delete from annual_return_reminder_events where case_id = any(${caseIds}::uuid[])`;
    await tx`
      delete from assignment_events where work_item_id in (
        select id from work_items where annual_return_case_id = any(${caseIds}::uuid[])
      )`;
    await tx`
      delete from escalation_events where work_item_id in (
        select id from work_items where annual_return_case_id = any(${caseIds}::uuid[])
      )`;
    await tx`delete from work_items where annual_return_case_id = any(${caseIds}::uuid[])`;
    await tx`delete from timeline_events where case_id = any(${caseIds}::uuid[])`;
    await tx`
      delete from payments
      where id = any(${paymentIds}::uuid[])
        or case_id = any(${caseIds}::uuid[])
    `;
    await tx`
      delete from annual_return_checklist_items
      where id = any(${checklistItemIds}::uuid[])
        or case_id = any(${caseIds}::uuid[])
    `;
    await tx`delete from document_versions where document_id in (select id from documents where id=any(${documentIds}::uuid[]) or case_id=any(${caseIds}::uuid[]) or company_id=any(${companyIds}::uuid[]))`;
    await tx`delete from document_scan_jobs where intent_id in (select id from document_upload_intents where document_id=any(${documentIds}::uuid[]) or case_id=any(${caseIds}::uuid[]) or company_id=any(${companyIds}::uuid[]))`;
    await tx`delete from document_upload_intents where document_id=any(${documentIds}::uuid[]) or case_id=any(${caseIds}::uuid[]) or company_id=any(${companyIds}::uuid[])`;
    await tx`
      delete from documents
      where id = any(${documentIds}::uuid[])
        or case_id = any(${caseIds}::uuid[])
        or company_id = any(${companyIds}::uuid[])
    `;
    await tx`
      delete from annual_return_cases
      where id = any(${caseIds}::uuid[])
        or company_id = any(${companyIds}::uuid[])
    `;
    // After the cases, before the companies. case_parties cascades from the case
    // and references officers with ON DELETE RESTRICT, so the parties have to be
    // gone before an officer can be; officers reference companies the same way,
    // so an officer has to be gone before its company. One failed teardown fails
    // every later test, so the order is not free.
    await tx`delete from officers where company_id = any(${companyIds}::uuid[])`;
    await tx`delete from companies where id = any(${companyIds}::uuid[])`;
    await tx`delete from users where id = ${USER_SAM_ID}`;
  });
}

async function ensurePolicyTestUsers() {
  const sql = sqlForTests();

  await sql`
    insert into users (
      id,
      name,
      email,
      role,
      team_id,
      active
    )
    values (
      ${USER_SAM_ID},
      'Sam Tse',
      'sam.tse.policy-test@kossilon.hk',
      'Staff',
      ${TEAM_EVIDENCE_ID},
      true
    )
    on conflict (id) do update
    set name = excluded.name,
        email = excluded.email,
        role = excluded.role,
        team_id = excluded.team_id,
        active = excluded.active,
        updated_at = now()
  `;
}

async function createMutableAnnualReturnFixture({
  sequence,
  currentStatus = "Upcoming",
  locked = false,
  remindersSent = 0,
  checklistStatus = "Missing",
  checklistDocument = false,
  paymentStatus = "Payment pending",
  paymentProof = false,
  filingProof = false,
  ownerId = USER_AMY_ID,
  reviewerId = USER_KEN_ID,
  teamId = TEAM_ANNUAL_RETURN_ID,
}: MutableAnnualReturnFixtureOptions): Promise<MutableAnnualReturnFixture> {
  const sql = sqlForTests();
  const companyId = testUuid(TEST_COMPANY_UUID_PREFIX, sequence);
  const caseId = testUuid(TEST_CASE_UUID_PREFIX, sequence);
  const checklistItemId = testUuid(TEST_CHECKLIST_UUID_PREFIX, sequence);
  const paymentId = testUuid(TEST_PAYMENT_UUID_PREFIX, sequence);
  const evidenceDocumentId = testUuid(TEST_DOCUMENT_UUID_PREFIX, sequence * 10 + 1);
  const paymentProofDocumentId = testUuid(TEST_DOCUMENT_UUID_PREFIX, sequence * 10 + 2);
  const confirmationDocumentId = testUuid(TEST_DOCUMENT_UUID_PREFIX, sequence * 10 + 3);
  const checklistDocumentId = checklistDocument ? evidenceDocumentId : null;
  const paymentProofDocumentIdForRow = paymentProof ? paymentProofDocumentId : null;
  const filingReference = filingProof ? `CR-NAR1-TEST-${sequence}` : null;
  const confirmationDocumentIdForRow = filingProof ? confirmationDocumentId : null;
  const paidAt = paymentStatus === "Payment received" ? "2026-07-04T09:00:00.000Z" : null;
  const lockedAt = locked ? "2026-07-05T09:00:00.000Z" : null;
  const completedAt = locked ? "2026-07-05T09:05:00.000Z" : null;

  await sql.begin(async (tx) => {
    await tx`
      insert into companies (
        id,
        company_name,
        cr_number,
        br_number,
        incorporation_date,
        annual_return_basis_date,
        registered_office,
        company_secretary,
        status,
        assigned_owner_id,
        assigned_team_id
      )
      values (
        ${companyId},
        ${`Task 5 Test Company ${sequence} Ltd`},
        ${`T5CR${String(sequence).padStart(5, "0")}`},
        ${`T5BR${String(sequence).padStart(5, "0")}`},
        '2021-07-01',
        '2026-07-01',
        'Unit 5, Test Tower, Hong Kong',
        'Kossilon Corporate Services Limited',
        'active',
        ${ownerId},
        ${teamId}
      )
    `;

    await tx`
      insert into annual_return_cases (
        id,
        company_id,
        return_year,
        made_up_date,
        filing_due_date,
        current_status,
        risk_level,
        owner_id,
        reviewer_id,
        reminders_sent,
        filing_reference,
        locked_at,
        completed_at
      )
      values (
        ${caseId},
        ${companyId},
        2090,
        '2026-07-01',
        '2026-08-12',
        ${currentStatus},
        'green',
        ${ownerId},
        ${reviewerId},
        ${remindersSent},
        ${filingReference},
        ${lockedAt},
        ${completedAt}
      )
    `;

    await tx`
      insert into documents (
        id,
        company_id,
        case_id,
        file_type,
        file_name,
        storage_url,
        upload_source,
        verification_status,
        uploaded_by,
        uploaded_at,
        verified_by,
        verified_at
      )
      values
        (
          ${evidenceDocumentId},
          ${companyId},
          ${caseId},
          'annual-return-evidence',
          ${`task-5-evidence-${sequence}.pdf`},
          ${`kossilon://task-5/${sequence}/evidence.pdf`},
          'staff',
          'verified',
          ${USER_AMY_ID},
          '2026-07-02T09:00:00.000Z',
          ${USER_KEN_ID},
          '2026-07-03T10:00:00.000Z'
        ),
        (
          ${paymentProofDocumentId},
          ${companyId},
          ${caseId},
          'payment-proof',
          ${`task-5-payment-${sequence}.pdf`},
          ${`kossilon://task-5/${sequence}/payment.pdf`},
          'staff',
          'verified',
          ${USER_AMY_ID},
          '2026-07-04T09:00:00.000Z',
          ${USER_KEN_ID},
          '2026-07-04T10:00:00.000Z'
        ),
        (
          ${confirmationDocumentId},
          ${companyId},
          ${caseId},
          'filing-confirmation',
          ${`task-5-confirmation-${sequence}.pdf`},
          ${`kossilon://task-5/${sequence}/confirmation.pdf`},
          'staff',
          'verified',
          ${USER_AMY_ID},
          '2026-07-05T09:00:00.000Z',
          ${USER_KEN_ID},
          '2026-07-05T10:00:00.000Z'
        )
    `;

    if (confirmationDocumentIdForRow) {
      await tx`
        update annual_return_cases
        set confirmation_document_id = ${confirmationDocumentIdForRow}
        where id = ${caseId}
      `;
    }

    await tx`
      insert into annual_return_checklist_items (
        id,
        case_id,
        item_label,
        required,
        status,
        due_date,
        received_at,
        verified_at,
        document_id
      )
      values (
        ${checklistItemId},
        ${caseId},
        'Signed NAR1 form',
        true,
        ${checklistStatus},
        '2026-08-05',
        ${timestampForChecklistStatus(checklistStatus, "received")},
        ${timestampForChecklistStatus(checklistStatus, "verified")},
        ${checklistDocumentId}
      )
    `;

    await tx`
      insert into payments (
        id,
        company_id,
        case_id,
        invoice_number,
        amount,
        currency,
        status,
        due_date,
        paid_at,
        payment_proof_document_id
      )
      values (
        ${paymentId},
        ${companyId},
        ${caseId},
        ${`KOS-T5-${String(sequence).padStart(4, "0")}`},
        3800,
        'HKD',
        ${paymentStatus},
        '2026-08-05',
        ${paidAt},
        ${paymentProofDocumentIdForRow}
      )
    `;
  });

  return {
    companyId,
    caseId,
    checklistItemId,
    evidenceDocumentId,
    paymentProofDocumentId,
    confirmationDocumentId,
    paymentId,
  };
}

afterEach(async () => {
  await Promise.all(repositories.splice(0).map((repository) => repository.close()));
  vi.unstubAllEnvs();
});

afterAll(async () => {
  await testSql?.end();
});

describe("annual return repository configuration", () => {
  it("uses Hong Kong business dates by default", () => {
    expect(hongKongBusinessDate(new Date("2026-07-04T15:59:59.000Z"))).toBe("2026-07-04");
    expect(hongKongBusinessDate(new Date("2026-07-04T16:00:00.000Z"))).toBe("2026-07-05");
  });

  it("exposes owner assignment and case note commands", async () => {
    const unusedSql = (() => {
      throw new Error("SQL client should not be called by this test.");
    }) as unknown as SqlClient;
    const repository = createAnnualReturnRepository({ sql: unusedSql });
    repositories.push(repository);

    expect(repository.assignOwner).toBeTypeOf("function");
    expect(repository.listNotes).toBeTypeOf("function");
    expect(repository.addNote).toBeTypeOf("function");
    expect(repository.listAuditEventsForCase).toBeTypeOf("function");
    expect(repository.listAssignmentEventsForCase).toBeTypeOf("function");
  });
  it("honors options when the database URL argument is explicitly undefined", async () => {
    vi.stubEnv("DATABASE_URL", "");

    const unusedSql = (() => {
      throw new Error("SQL client should not be called by this test.");
    }) as unknown as SqlClient;

    const repository = createAnnualReturnRepository(undefined, {
      sql: unusedSql,
      today: "2026-07-05",
    });
    repositories.push(repository);

    await expect(repository.close()).resolves.toBeUndefined();
  });
});

describe.skipIf(!databaseUrl)("annual return repository", () => {
  it(
    "keeps fixture diagnostics distinct from default list/metric scope and preserves origin",
    async () => {
      const client = await createMutableAnnualReturnFixture({ sequence: 53 });
      const fixture = await createMutableAnnualReturnFixture({ sequence: 54 });
      const historical = await createMutableAnnualReturnFixture({ sequence: 55 });
      const sql = sqlForTests();
      await sql`update companies set company_name='Harbour Trading Ltd' where id=${client.companyId}`;
      await sql`update companies set data_origin='fixture' where id=${fixture.companyId}`;
      await sql`update companies set data_origin='historical' where id=${historical.companyId}`;
      const repository = repositoryFor("2026-10-01");
      const companyIds = [client.companyId, fixture.companyId, historical.companyId];
      const normal = await repository.listCasePage({ companyIds });
      expect(normal.cases.map((case_) => case_.dataOrigin).sort()).toEqual([
        "client",
        "historical",
      ]);
      expect((await repository.getCase(client.caseId))?.dataOrigin).toBe("client");
      expect(
        (await repository.listCasePage({ companyIds, includeFixtures: true })).cases,
      ).toHaveLength(3);
      expect((await repository.boardTotals({ companyIds })).total).toBe(2);
      expect((await repository.boardTotals({ companyIds, includeFixtures: true })).total).toBe(3);
      expect(
        (await repository.dashboardMetrics("2026-10-01", USER_AMY_ID, { companyIds })).overdue,
      ).toBe(2);
      const origins = await sql`select data_origin from companies where id=${client.companyId}`;
      expect(origins[0].data_origin).toBe("client");
      // Each company's only case must be Completed before its next return is offered.
      await sql`update annual_return_cases set current_status='Completed', locked_at=now(), completed_at=now() where company_id=any(${companyIds}::uuid[])`;
      const eligible = (await repository.listCompaniesEligibleForCase()).filter((company) =>
        companyIds.includes(company.id),
      );
      expect(eligible.map((company) => company.id).sort()).toEqual(
        [client.companyId, historical.companyId].sort(),
      );
      const diagnosticEligible = (
        await repository.listCompaniesEligibleForCase({ includeFixtures: true })
      ).filter((company) => companyIds.includes(company.id));
      expect(diagnosticEligible.map((company) => company.dataOrigin).sort()).toEqual([
        "client",
        "fixture",
        "historical",
      ]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
  beforeEach(async () => {
    await cleanupAnnualReturnTestFixtures();
  });

  afterEach(async () => {
    await cleanupAnnualReturnTestFixtures();
  });

  it(
    "updates the case and active work items in one owner assignment",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 22 });
      const repository = repositoryFor("2026-07-05");
      await repository.updateStatus(fixture.caseId, "Client reminder sent", USER_AMY_ID);

      const updated = await repository.assignOwner({
        caseId: fixture.caseId,
        ownerId: USER_MEI_ID,
        actorId: USER_KEN_ID,
      });

      expect(updated.ownerId).toBe(USER_MEI_ID);

      const sql = sqlForTests();
      const workItems = await sql<{ owner_id: string | null; status: string }[]>`
        select owner_id, status
        from work_items
        where annual_return_case_id = ${fixture.caseId}
          and status in ('open', 'in_progress', 'blocked')
      `;
      expect(workItems.length).toBeGreaterThan(0);
      expect(workItems.every((item) => item.owner_id === USER_MEI_ID)).toBe(true);

      const assignmentEvents = await sql<{ assigned_to_id: string; assigned_by_id: string }[]>`
        select assigned_to_id, assigned_by_id
        from assignment_events
        where work_item_id in (
          select id from work_items where annual_return_case_id = ${fixture.caseId}
        )
      `;
      expect(assignmentEvents).toContainEqual({
        assigned_to_id: USER_MEI_ID,
        assigned_by_id: USER_KEN_ID,
      });

      const timelineEvents = await sql<{ event_type: string }[]>`
        select event_type
        from timeline_events
        where case_id = ${fixture.caseId}
      `;
      expect(timelineEvents).toContainEqual({
        event_type: "annual_return_owner_assigned",
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "reads audit and assignment history for a case",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 23 });
      const repository = repositoryFor("2026-07-05");

      // assignOwner only writes an assignment_events row for work items that
      // are already open/in_progress/blocked (see its candidates CTE), and a
      // freshly created fixture has none. Give it one the same way the
      // "updates the case and active work items" test above does, otherwise
      // assignOwner's insert...select matches zero rows and
      // listAssignmentEventsForCase comes back empty.
      await repository.updateStatus(fixture.caseId, "Client reminder sent", USER_AMY_ID);

      await repository.addNote({
        caseId: fixture.caseId,
        body: "Checked with the client.",
        actorId: USER_AMY_ID,
      });
      await repository.assignOwner({
        caseId: fixture.caseId,
        ownerId: USER_MEI_ID,
        actorId: USER_KEN_ID,
      });

      const auditEvents = await repository.listAuditEventsForCase(fixture.caseId);
      const assignmentEvents = await repository.listAssignmentEventsForCase(fixture.caseId);

      // updateStatus, addNote, and assignOwner above each run in their own
      // transaction, in that chronological order, so their created_at values
      // are strictly increasing. listAuditEventsForCase orders "created_at
      // desc, id desc", so newest-first here must be assign_owner, add_note,
      // then change_status (from updateStatus) -- this exact array would
      // catch the query's `order by` being dropped or reversed.
      expect(auditEvents.map((row) => row.action)).toEqual([
        "assign_owner",
        "add_note",
        "change_status",
      ]);
      expect(auditEvents.find((row) => row.action === "add_note")).toMatchObject({
        actor_name: "Amy Chan",
      });
      expect(auditEvents.find((row) => row.action === "assign_owner")).toMatchObject({
        actor_name: "Ken Wong",
      });

      expect(assignmentEvents.length).toBeGreaterThanOrEqual(1);
      expect(assignmentEvents[0]).toMatchObject({
        assigned_to_id: USER_MEI_ID,
        assigned_by_id: USER_KEN_ID,
        assigned_to_name: "Mei Lam",
        assigned_by_name: "Ken Wong",
        decision: "manual",
      });

      // assignOwner's insert never sets recommendation_score (it always
      // writes decision: "manual"), so the field observed via this path is
      // null. Confirmed empirically here rather than assumed.
      expect(assignmentEvents[0].recommendation_score).toBeNull();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "returns numeric recommendation_score as a string",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 23 });
      const repository = repositoryFor("2026-07-05");

      // listAssignmentEventsForCase joins assignment_events to work_items, so
      // a work item must exist for this case before the directly-inserted row
      // below can be read back through it. updateStatus is the simplest path
      // that creates one (see the sibling test above).
      await repository.updateStatus(fixture.caseId, "Client reminder sent", USER_AMY_ID);

      // Separately confirm the *non-null* case, since case-history.ts
      // declares recommendation_score as `string | null` on the theory that
      // postgres.js has no default parser for numeric(10,4) (OID 1700) and
      // returns it as a string rather than a number. Insert a row that
      // satisfies assignment_events' non-manual recommendation-evidence
      // check constraint directly, then read it back through the repository
      // query under test.
      const sql = sqlForTests();
      const [workItem] = await sql<{ id: string; version: number }[]>`
        select id, version
        from work_items
        where annual_return_case_id = ${fixture.caseId}
        order by created_at asc
        limit 1
      `;
      if (!workItem) {
        throw new Error("Expected updateStatus to have created a work item for this case.");
      }

      await sql`
        insert into assignment_events (
          work_item_id, assigned_to_id, assigned_by_id,
          recommendation_rank, recommendation_score, recommendation_factors,
          decision, expected_version
        )
        values (
          ${workItem.id}, ${USER_MEI_ID}, ${USER_KEN_ID},
          1, ${RECOMMENDATION_SCORE_TEXT},
          ${sql.json({ selected: { rank: 1, score: 0.875 }, recommendations: [] })},
          'accepted_recommendation', ${workItem.version}
        )
      `;

      const assignmentEvents = await repository.listAssignmentEventsForCase(fixture.caseId);
      expect(assignmentEvents).toHaveLength(1);

      const [latestAssignmentEvent] = assignmentEvents;
      expect(latestAssignmentEvent.decision).toBe("accepted_recommendation");
      // Observed: postgres.js returns numeric(10,4) as a string, e.g. "0.8750",
      // not a number -- confirming the `string | null` type in case-history.ts.
      expect(typeof latestAssignmentEvent.recommendation_score).toBe("string");
      expect(latestAssignmentEvent.recommendation_score).toBe(RECOMMENDATION_SCORE_TEXT);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "persists and lists case notes in chronological order",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 23 });
      const repository = repositoryFor("2026-07-05");

      await repository.addNote({
        caseId: fixture.caseId,
        body: "Client confirmed the address.",
        actorId: USER_AMY_ID,
      });
      await repository.addNote({
        caseId: fixture.caseId,
        body: "Ready for reviewer follow-up.",
        actorId: USER_KEN_ID,
      });

      expect(await repository.listNotes(fixture.caseId)).toEqual([
        expect.objectContaining({
          body: "Client confirmed the address.",
          authorId: USER_AMY_ID,
        }),
        expect.objectContaining({
          body: "Ready for reviewer follow-up.",
          authorId: USER_KEN_ID,
        }),
      ]);

      const sql = sqlForTests();
      const events = await sql<{ event_type: string }[]>`
        select event_type
        from timeline_events
        where case_id = ${fixture.caseId}
      `;
      expect(events.filter((event) => event.event_type === "case_note_added")).toHaveLength(2);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
  it("lists annual return cases with company, owner, reviewer, checklist, payment, and recalculated risk", async () => {
    const repository = repositoryFor("2026-07-05");

    const cases = await repository.listCases({ includeFixtures: true });

    expect(cases.map((case_) => case_.companyName)).toEqual([
      "Victoria Peak Holdings Ltd",
      "Kowloon Textiles Ltd",
      "Harbour Trading Ltd",
    ]);

    const harbour = cases.find((case_) => case_.companyName === "Harbour Trading Ltd");
    expect(harbour).toMatchObject({
      currentStatus: "Documents pending",
      ownerId: USER_MEI_ID,
      ownerName: "Mei Lam",
      reviewerId: USER_KEN_ID,
      reviewerName: "Ken Wong",
      filingDueDate: "2026-08-12",
      riskLevel: "green",
    });
    expect(harbour?.checklist).toHaveLength(5);
    expect(harbour?.payment).toMatchObject({
      invoiceNumber: "KOS-AR-2026-1200001",
      amount: 3800,
      currency: "HKD",
      status: "Payment pending",
      dueDate: "2026-08-05",
    });

    const kowloon = cases.find((case_) => case_.companyName === "Kowloon Textiles Ltd");
    expect(kowloon?.riskLevel).toBe("yellow");

    const victoria = cases.find((case_) => case_.companyName === "Victoria Peak Holdings Ltd");
    expect(victoria?.riskLevel).toBe("green");
  });

  it("returns one hydrated case by id and null for an unknown case", async () => {
    const repository = repositoryFor("2026-07-05");
    const [firstCase] = await repository.listCases({
      includeFixtures: true,
      status: "Documents pending",
    });

    const case_ = await repository.getCase(firstCase.id);

    expect(case_).toMatchObject({
      id: firstCase.id,
      companyName: "Harbour Trading Ltd",
      currentStatus: "Documents pending",
    });
    expect(case_?.checklist).toHaveLength(5);
    expect(case_?.payment?.invoiceNumber).toBe("KOS-AR-2026-1200001");
    await expect(repository.getCase("00000000-0000-0000-0000-000000000000")).resolves.toBeNull();
  });

  it("filters cases by owner, team, reviewer, status, payment, risk, and missing documents", async () => {
    const repository = repositoryFor("2026-07-05");

    await expect(
      repository.listCases({ includeFixtures: true, ownerId: USER_MEI_ID }),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listCases({ includeFixtures: true, teamId: TEAM_ANNUAL_RETURN_ID }),
    ).resolves.toHaveLength(2);
    await expect(
      repository.listCases({ includeFixtures: true, teamId: TEAM_EVIDENCE_ID }),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listCases({ includeFixtures: true, reviewerId: USER_KEN_ID }),
    ).resolves.toHaveLength(3);
    await expect(
      repository.listCases({ includeFixtures: true, status: "Filed" }),
    ).resolves.toHaveLength(1);
    await expect(
      repository.listCases({ includeFixtures: true, paymentStatus: "Payment pending" }),
    ).resolves.toHaveLength(2);

    const riskyCases = await repository.listCases({ includeFixtures: true, risk: "yellow" });
    expect(riskyCases.map((case_) => case_.companyName)).toEqual(["Kowloon Textiles Ltd"]);

    const casesMissingDocuments = await repository.listCases({
      includeFixtures: true,
      missingDocuments: true,
    });
    expect(casesMissingDocuments.map((case_) => case_.companyName)).toEqual([
      "Harbour Trading Ltd",
    ]);

    const casesWithoutMissingDocuments = await repository.listCases({
      includeFixtures: true,
      missingDocuments: false,
    });
    expect(casesWithoutMissingDocuments.map((case_) => case_.companyName)).toEqual([
      "Victoria Peak Holdings Ltd",
      "Kowloon Textiles Ltd",
    ]);
  });

  it("returns cases a user owns or reviews under one filter", async () => {
    const repository = repositoryFor("2026-07-05");

    // ownerId and reviewerId are separate AND-ed clauses, so owner-OR-reviewer
    // cannot be asked for with them. Ken reviews all three; Mei owns one of them.
    await expect(
      repository.listCases({ includeFixtures: true, visibleToUserId: USER_KEN_ID }),
    ).resolves.toHaveLength(3);

    const meiCases = await repository.listCases({
      includeFixtures: true,
      visibleToUserId: USER_MEI_ID,
    });
    const meiOwned = await repository.listCases({ includeFixtures: true, ownerId: USER_MEI_ID });

    expect(meiCases.length).toBeGreaterThanOrEqual(meiOwned.length);
    for (const case_ of meiCases) {
      expect(case_.ownerId === USER_MEI_ID || case_.reviewerId === USER_MEI_ID).toBe(true);
    }
  });

  it("caps how many cases a single read returns", async () => {
    const repository = repositoryFor("2026-07-05");

    await expect(repository.listCases({ includeFixtures: true })).resolves.toHaveLength(3);
    await expect(repository.listCases({ includeFixtures: true, limit: 2 })).resolves.toHaveLength(
      2,
    );
    await expect(repository.listCases({ includeFixtures: true, limit: 1 })).resolves.toHaveLength(
      1,
    );
  });

  it("uses the repository date source for overdue-only reads", async () => {
    const julyFiveRepository = repositoryFor("2026-07-05");
    const julyTwentyEightRepository = repositoryFor("2026-07-28");

    await expect(
      julyFiveRepository.listCases({ includeFixtures: true, overdueOnly: true }),
    ).resolves.toHaveLength(0);

    const overdueCases = await julyTwentyEightRepository.listCases({
      includeFixtures: true,
      overdueOnly: true,
    });
    expect(overdueCases.map((case_) => case_.companyName)).toEqual(["Kowloon Textiles Ltd"]);
  });

  it(
    "returns dashboard metrics for active operational work",
    async () => {
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.dashboardMetrics("2026-07-05", USER_AMY_ID, { includeFixtures: true }),
      ).resolves.toMatchObject({
        dueIn7: 0,
        dueIn30: 1,
        overdue: 0,
        highRisk: 0,
        missingDocuments: 4,
        paymentPending: 2,
        assignedToMe: 1,
      });

      await expect(
        repository.dashboardMetrics("2026-07-05", USER_PRIYA_ID, { includeFixtures: true }),
      ).resolves.toMatchObject({
        assignedToMe: 0,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "records reminders, increments the case counter, moves upcoming cases, and writes timeline",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 1 });
      const repository = repositoryFor("2026-07-05");

      const updated = await repository.recordReminder({
        caseId: fixture.caseId,
        actorId: USER_AMY_ID,
        templateLabel: "First statutory reminder",
        recipientName: "Chris Client",
        recipientPhone: "+85255550123",
        draftBody: "Please send the signed NAR1 form.",
        note: "Called before sending WhatsApp copy.",
      });

      expect(updated).toMatchObject({
        id: fixture.caseId,
        currentStatus: "Client reminder sent",
        remindersSent: 1,
      });

      const sql = sqlForTests();
      const reminderLogs = await sql<
        {
          template_label: string;
          recipient_name: string;
          recipient_phone: string;
          draft_body: string;
          note: string | null;
        }[]
      >`
      select template_label, recipient_name, recipient_phone, draft_body, note
      from reminder_logs
      where case_id = ${fixture.caseId}
    `;
      expect(reminderLogs).toEqual([
        {
          template_label: "First statutory reminder",
          recipient_name: "Chris Client",
          recipient_phone: "+85255550123",
          draft_body: "Please send the signed NAR1 form.",
          note: "Called before sending WhatsApp copy.",
        },
      ]);

      const timelineEvents = await sql<{ event_type: string; actor_id: string | null }[]>`
      select event_type, actor_id
      from timeline_events
      where case_id = ${fixture.caseId}
    `;
      expect(timelineEvents).toContainEqual({
        event_type: "client_reminder_logged",
        actor_id: USER_AMY_ID,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "queues annual return WhatsApp reminders while preserving compliance records",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 21 });
      const sql = sqlForTests();

      await sql.begin(async (tx) => {
        const annualReturnRepository = createAnnualReturnRepository({
          sql: tx,
          today: "2026-07-05",
        });
        const whatsAppRepository = createWhatsAppRepository({ sql: tx });
        const reminderCommandUuid = "96000000-0000-4000-8000-000000000021";
        const result = await queueAnnualReturnWhatsAppReminder({
          annualReturnRepository,
          whatsAppRepository,
          case_: (await annualReturnRepository.getCase(fixture.caseId))!,
          actorId: USER_AMY_ID,
          recipientName: "Ada Director",
          recipientPhone: "+852 6123 4567",
          commandUuid: reminderCommandUuid,
          today: "2026-07-05",
        });

        expect(result.case).toMatchObject({
          id: fixture.caseId,
          currentStatus: "Client reminder sent",
          remindersSent: 1,
        });
        expect(result.message).toMatchObject({
          direction: "outbound",
          status: "queued",
          companyId: fixture.companyId,
          caseId: fixture.caseId,
          phoneE164: "+85261234567",
          body: expect.stringContaining("Task 5 Test Company 21 Ltd"),
        });

        const reminderLogs = await tx<
          {
            template_label: string;
            recipient_name: string;
            recipient_phone: string;
            note: string | null;
          }[]
        >`
          select template_label, recipient_name, recipient_phone, note
          from reminder_logs
          where case_id = ${fixture.caseId}
        `;
        expect(reminderLogs).toEqual([
          {
            template_label: "Annual return WhatsApp reminder",
            recipient_name: "Ada Director",
            recipient_phone: "+852 6123 4567",
            note: "Queued as WhatsApp template message.",
          },
        ]);

        const auditEvents = await tx<
          {
            action: string;
            actor_id: string | null;
            summary: string;
          }[]
        >`
          select action, actor_id, summary
          from annual_return_audit_events
          where case_id = ${fixture.caseId}
        `;
        expect(auditEvents).toContainEqual({
          action: "record_reminder",
          actor_id: USER_AMY_ID,
          summary: "Manual WhatsApp reminder logged for Ada Director.",
        });

        const whatsAppMessages = await tx<
          {
            id: string;
            direction: string;
            status: string;
            template_name: string;
            phone_e164: string | null;
            sent_by: string | null;
          }[]
        >`
          select
            wm.id,
            wm.direction,
            wm.status,
            wt.template_name,
            wm.phone_e164,
            wm.sent_by
          from whatsapp_messages wm
          join whatsapp_templates wt on wt.id = wm.template_id
          where wm.case_id = ${fixture.caseId}
        `;
        expect(whatsAppMessages).toEqual([
          {
            id: result.message.id,
            direction: "outbound",
            status: "queued",
            template_name: "annual_return_manual_reminder",
            phone_e164: "+85261234567",
            sent_by: USER_AMY_ID,
          },
        ]);

        const timelineEvents = await tx<
          {
            event_type: string;
            actor_id: string | null;
          }[]
        >`
          select event_type, actor_id
          from timeline_events
          where case_id = ${fixture.caseId}
          -- event_type breaks the tie: both rows are written in one transaction,
          -- so now() gives them the same created_at and created_at alone leaves
          -- the order up to the planner.
          order by created_at asc, event_type asc
        `;
        expect(timelineEvents).toEqual([
          {
            event_type: "client_reminder_logged",
            actor_id: USER_AMY_ID,
          },
          {
            event_type: "whatsapp_message_queued",
            actor_id: USER_AMY_ID,
          },
        ]);

        const replay = await queueAnnualReturnWhatsAppReminder({
          annualReturnRepository,
          whatsAppRepository,
          case_: (await annualReturnRepository.getCase(fixture.caseId))!,
          actorId: USER_AMY_ID,
          recipientName: "Ada Director",
          recipientPhone: "+85261234567",
          commandUuid: reminderCommandUuid,
          today: "2026-07-05",
        });
        expect(replay.message.id).toBe(result.message.id);
        expect(replay.message.idempotentReplay).toBe(true);
        expect(replay.case.remindersSent).toBe(1);
        const logsAfterReplay = await tx<{ count: number }[]>`
          select count(*)::int as count from reminder_logs where case_id = ${fixture.caseId}
        `;
        expect(logsAfterReplay[0]?.count).toBe(1);
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "updates checklist, payment, and filing proof data and records timeline events",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 2,
        currentStatus: "Documents pending",
      });
      const repository = repositoryFor("2026-07-05");

      const afterChecklist = await repository.updateChecklistItem({
        caseId: fixture.caseId,
        itemId: fixture.checklistItemId,
        status: "Verified",
        documentId: fixture.evidenceDocumentId,
        actorId: USER_AMY_ID,
      });
      const checklistItem = afterChecklist.checklist.find(
        (item) => item.id === fixture.checklistItemId,
      );
      expect(checklistItem).toMatchObject({
        status: "Verified",
        documentId: fixture.evidenceDocumentId,
      });
      expect(checklistItem?.receivedAt).toEqual(expect.any(String));
      expect(checklistItem?.verifiedAt).toEqual(expect.any(String));

      await seedReviewedPaymentEvidence(fixture);
      const afterPayment = await repository.updatePayment({
        caseId: fixture.caseId,
        status: "Payment received",
        paymentProofDocumentId: fixture.paymentProofDocumentId,
        actorId: USER_AMY_ID,
      });
      expect(afterPayment.payment).toMatchObject({
        id: fixture.paymentId,
        status: "Payment received",
        paymentProofDocumentId: fixture.paymentProofDocumentId,
      });
      expect(afterPayment.payment?.paidAt).toEqual(expect.any(String));

      const afterFiling = await repository.updateFilingProof({
        caseId: fixture.caseId,
        filingReference: "CR-NAR1-TEST-2",
        confirmationDocumentId: fixture.confirmationDocumentId,
        actorId: USER_AMY_ID,
      });
      expect(afterFiling).toMatchObject({
        filingReference: "CR-NAR1-TEST-2",
        confirmationDocumentId: fixture.confirmationDocumentId,
      });
      await expect(
        repository.updateFilingProof({
          caseId: fixture.caseId,
          filingReference: "CR-NAR1-TEST-2",
          confirmationDocumentId: fixture.confirmationDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).resolves.toMatchObject({
        filingReference: "CR-NAR1-TEST-2",
        confirmationDocumentId: fixture.confirmationDocumentId,
      });
      await expect(
        repository.updateFilingProof({
          caseId: fixture.caseId,
          filingReference: "CR-NAR1-REPLACEMENT",
          confirmationDocumentId: fixture.confirmationDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/already been accepted/i);

      await repository.updateChecklistItem({
        caseId: fixture.caseId,
        itemId: fixture.checklistItemId,
        status: "Verified",
        documentId: fixture.evidenceDocumentId,
        actorId: USER_AMY_ID,
      });
      await repository.updateChecklistItem({
        caseId: fixture.caseId,
        itemId: fixture.checklistItemId,
        status: "Missing",
        documentId: null,
        actorId: USER_AMY_ID,
      });
      await repository.updateChecklistItem({
        caseId: fixture.caseId,
        itemId: fixture.checklistItemId,
        status: "Verified",
        documentId: fixture.evidenceDocumentId,
        actorId: USER_AMY_ID,
      });

      const workItems = await sqlForTests()<
        {
          source_event_type: string;
        }[]
      >`
        select source_event_type from work_items
        where annual_return_case_id = ${fixture.caseId}
        order by source_event_type
      `;
      expect(workItems.map((item) => item.source_event_type)).toEqual([
        "annual_return_document_updated",
        "annual_return_document_updated",
        "annual_return_document_updated",
        "annual_return_filing_proof_updated",
        "annual_return_payment_updated",
      ]);

      const timelineEvents = await sqlForTests()<
        {
          event_type: string;
        }[]
      >`
        select event_type
        from timeline_events
        where case_id = ${fixture.caseId}
        order by created_at asc
      `;
      expect(timelineEvents.map((event) => event.event_type)).toEqual([
        "checklist_item_updated",
        "payment_updated",
        "filing_proof_updated",
        "checklist_item_updated",
        "checklist_item_updated",
        "checklist_item_updated",
      ]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "writes structured audit events for successful mutations",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 20,
        currentStatus: "Payment pending",
      });
      await seedReviewedPaymentEvidence(fixture);
      const repository = repositoryFor("2026-07-05");

      await repository.updatePayment({
        caseId: fixture.caseId,
        status: "Payment received",
        paymentProofDocumentId: fixture.paymentProofDocumentId,
        actorId: USER_AMY_ID,
      });

      const auditEvents = await sqlForTests()<
        {
          case_id: string;
          company_id: string;
          actor_id: string | null;
          actor_role: string;
          action: string;
          result: string;
          summary: string;
          metadata: Record<string, unknown>;
        }[]
      >`
        select case_id, company_id, actor_id, actor_role, action, result, summary, metadata
        from annual_return_audit_events
        where case_id = ${fixture.caseId}
        order by created_at asc
      `;

      expect(auditEvents).toEqual([
        {
          case_id: fixture.caseId,
          company_id: fixture.companyId,
          actor_id: USER_AMY_ID,
          actor_role: "Admin",
          action: "update_payment",
          result: "succeeded",
          summary: "Payment status changed to Payment received.",
          metadata: {
            invoiceNumber: "KOS-T5-0020",
            paymentId: fixture.paymentId,
            paymentProofDocumentId: fixture.paymentProofDocumentId,
            status: "Payment received",
          },
        },
      ]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "blocks incomplete completion and locks fully evidenced completed cases",
    async () => {
      const incompleteFixture = await createMutableAnnualReturnFixture({
        sequence: 3,
        currentStatus: "Filed",
      });
      const readyFixture = await createMutableAnnualReturnFixture({
        sequence: 4,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updateStatus(incompleteFixture.caseId, "Completed", USER_AMY_ID),
      ).rejects.toThrow(/Cannot complete annual return case/i);

      await expect(repository.getCase(incompleteFixture.caseId)).resolves.toMatchObject({
        currentStatus: "Filed",
        lockedAt: null,
        completedAt: null,
      });

      const completed = await repository.updateStatus(
        readyFixture.caseId,
        "Completed",
        USER_AMY_ID,
      );

      expect(completed).toMatchObject({
        currentStatus: "Completed",
      });
      expect(completed.lockedAt).toEqual(expect.any(String));
      expect(completed.completedAt).toEqual(expect.any(String));

      const timelineEvents = await sqlForTests()<
        {
          event_type: string;
        }[]
      >`
      select event_type
      from timeline_events
      where case_id = ${readyFixture.caseId}
    `;
      expect(timelineEvents).toContainEqual({ event_type: "status_changed" });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects stale non-completion transitions against the locked current status",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 13,
        currentStatus: "Documents pending",
      });
      const repository = repositoryFor("2026-07-05");

      await sqlForTests()`
        update annual_return_cases
        set current_status = 'Payment pending',
            updated_at = now()
        where id = ${fixture.caseId}
      `;

      await expect(
        repository.updateStatus(fixture.caseId, "Documents received", USER_AMY_ID),
      ).rejects.toThrow(/Cannot move from Payment pending to Documents received/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        currentStatus: "Payment pending",
      });

      const timelineEvents = await sqlForTests()<
        {
          event_type: string;
        }[]
      >`
        select event_type
        from timeline_events
        where case_id = ${fixture.caseId}
      `;
      expect(timelineEvents).toEqual([]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "steps a case back with a reason, unless a package is outstanding",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 77,
        currentStatus: "Ready to file",
        ownerId: USER_MEI_ID,
        reviewerId: USER_KEN_ID,
      });
      const repository = repositoryFor("2026-07-05");
      const sql = sqlForTests();
      const input = {
        caseId: fixture.caseId,
        expectedStatus: "Ready to file" as const,
        reason: "NAR1 signature page rejected",
        actorId: USER_AMY_ID,
      };

      await expect(repository.stepBackStatus({ ...input, actorId: USER_MEI_ID })).rejects.toThrow(
        "只有管理員、所屬團隊經理或覆核人可以退回案件。",
      );
      await expect(
        repository.stepBackStatus({ ...input, expectedStatus: "Signature pending" }),
      ).rejects.toThrow("案件狀態已更改，請重新載入後再試。");

      const [handoff] = await sql<{ id: string }[]>`
        insert into package_handoffs
          (case_id, manifest_sha256, manifest_payload, approved_by, released_by, delivery_fact)
        values (${fixture.caseId}, ${"a".repeat(64)}, '{}', ${USER_AMY_ID}, ${USER_AMY_ID}, 'prepared')
        returning id
      `;
      try {
        await expect(repository.stepBackStatus(input)).rejects.toThrow(
          "已有批准或已提交的套件。請先撤回未提交的套件，再退回案件。",
        );
        await sql`update package_handoffs set status = 'cancelled' where id = ${handoff.id}`;

        const stepped = await repository.stepBackStatus(input);
        expect(stepped.currentStatus).toBe("Signature pending");
        const [event] = await sql<{ metadata: Record<string, unknown> }[]>`
          select metadata from timeline_events
          where case_id = ${fixture.caseId} and event_type = 'status_changed'
          order by created_at desc limit 1
        `;
        expect(event.metadata).toEqual({
          from: "Ready to file",
          to: "Signature pending",
          reason: input.reason,
        });
        await repository.stepBackStatus({ ...input, expectedStatus: "Signature pending" });
        await expect(
          repository.stepBackStatus({ ...input, expectedStatus: "NAR1 prepared" }),
        ).rejects.toThrow("此狀態不能退回上一步。");
      } finally {
        await sql`delete from package_handoffs where id = ${handoff.id}`;
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects case mutations after a case is locked",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 5,
        currentStatus: "Completed",
        locked: true,
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
      });
      const repository = repositoryFor("2026-07-05");

      await expect(repository.updateStatus(fixture.caseId, "Filed", USER_AMY_ID)).rejects.toThrow(
        /locked|completed/i,
      );
      await expect(
        repository.recordReminder({
          caseId: fixture.caseId,
          actorId: USER_AMY_ID,
          templateLabel: "Locked reminder",
          recipientName: "Chris Client",
          recipientPhone: "+85255550123",
          draftBody: "Please ignore.",
          note: "",
        }),
      ).rejects.toThrow(/locked|completed/i);

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Received",
          documentId: fixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/locked|completed/i);
      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment pending",
          paymentProofDocumentId: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/locked|completed/i);
      await expect(
        repository.assertCanMutateCase(fixture.caseId, USER_AMY_ID, "update_filing_proof"),
      ).rejects.toThrow(/locked|completed/i);
      await expect(
        repository.updateFilingProof({
          caseId: fixture.caseId,
          filingReference: "CR-NAR1-LOCKED",
          confirmationDocumentId: fixture.confirmationDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/locked|completed/i);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects missing checklist items and missing payments without writing timeline events",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 6,
        currentStatus: "Documents pending",
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: "93000000-0000-0000-0000-000000999999",
          status: "Received",
          documentId: fixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/Checklist item not found/i);

      await sqlForTests()`delete from payments where case_id = ${fixture.caseId}`;

      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment received",
          paymentProofDocumentId: fixture.paymentProofDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/payment not found/i);

      const timelineEvents = await sqlForTests()<
        {
          event_type: string;
        }[]
      >`
      select event_type
      from timeline_events
      where case_id = ${fixture.caseId}
    `;
      expect(timelineEvents).toEqual([]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects verified checklist updates without a same-case verified annual return evidence document",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 7,
        currentStatus: "Documents pending",
      });
      const foreignFixture = await createMutableAnnualReturnFixture({
        sequence: 8,
        currentStatus: "Documents pending",
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Verified",
          documentId: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/document/i);

      await sqlForTests()`
      update documents
      set verification_status = 'pending',
          verified_by = null,
          verified_at = null
      where id = ${fixture.evidenceDocumentId}
    `;

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Verified",
          documentId: fixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified annual return evidence/i);

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Verified",
          documentId: foreignFixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified annual return evidence/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        checklist: [
          expect.objectContaining({
            id: fixture.checklistItemId,
            status: "Missing",
            documentId: null,
          }),
        ],
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects payment received updates without a same-case verified payment proof document",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 9,
        currentStatus: "Payment pending",
      });
      const foreignFixture = await createMutableAnnualReturnFixture({
        sequence: 10,
        currentStatus: "Payment pending",
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment received",
          paymentProofDocumentId: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/payment proof/i);

      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment received",
          paymentProofDocumentId: fixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified payment proof/i);

      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment received",
          paymentProofDocumentId: foreignFixture.paymentProofDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified payment proof/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        payment: expect.objectContaining({
          status: "Payment pending",
          paidAt: null,
          paymentProofDocumentId: null,
        }),
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects filing proof updates without a same-case verified filing confirmation document",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 11,
        currentStatus: "Filed",
      });
      const foreignFixture = await createMutableAnnualReturnFixture({
        sequence: 12,
        currentStatus: "Filed",
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updateFilingProof({
          caseId: fixture.caseId,
          filingReference: "CR-NAR1-TEST-11",
          confirmationDocumentId: fixture.paymentProofDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified filing confirmation/i);

      await expect(
        repository.updateFilingProof({
          caseId: fixture.caseId,
          filingReference: "CR-NAR1-TEST-11",
          confirmationDocumentId: foreignFixture.confirmationDocumentId,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/verified filing confirmation/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        filingReference: null,
        confirmationDocumentId: null,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rechecks current evidence, payment, and filing proof validity before completion",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 11,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
      });
      const repository = repositoryFor("2026-07-05");

      await sqlForTests()`
      update documents
      set verification_status = 'pending',
          verified_by = null,
          verified_at = null
      where id = ${fixture.paymentProofDocumentId}
    `;

      await expect(
        repository.updateStatus(fixture.caseId, "Completed", USER_AMY_ID),
      ).rejects.toThrow(/payment proof/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        currentStatus: "Filed",
        lockedAt: null,
        completedAt: null,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "validates completion payment proof against the locked case company",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 14,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
      });
      const foreignFixture = await createMutableAnnualReturnFixture({
        sequence: 15,
        currentStatus: "Filed",
      });
      const repository = repositoryFor("2026-07-05");

      await sqlForTests()`
        update documents
        set company_id = ${foreignFixture.companyId}
        where id = ${fixture.paymentProofDocumentId}
      `;
      await sqlForTests()`
        update payments
        set company_id = ${foreignFixture.companyId}
        where case_id = ${fixture.caseId}
      `;

      await expect(
        repository.updateStatus(fixture.caseId, "Completed", USER_AMY_ID),
      ).rejects.toThrow(/payment proof/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        currentStatus: "Filed",
        lockedAt: null,
        completedAt: null,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects operational annual return mutations from staff who are not assigned to the case",
    async () => {
      await ensurePolicyTestUsers();
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 16,
        currentStatus: "Documents pending",
        ownerId: USER_MEI_ID,
        reviewerId: USER_KEN_ID,
        teamId: TEAM_ANNUAL_RETURN_ID,
      });
      const repository = repositoryFor("2026-07-05");
      await expect(
        repository.assertCanMutateCase(fixture.caseId, USER_SAM_ID, "update_checklist"),
      ).rejects.toThrow(/assigned staff|reviewers|team managers|admins/i);

      await expect(
        repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Received",
          documentId: fixture.evidenceDocumentId,
          actorId: USER_SAM_ID,
        }),
      ).rejects.toThrow(/assigned staff|reviewers|team managers|admins/i);

      const timelineEvents = await sqlForTests()<{ event_type: string }[]>`
        select event_type
        from timeline_events
        where case_id = ${fixture.caseId}
      `;
      expect(timelineEvents).toEqual([]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects operational annual return mutations from managers outside the assigned team",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 17,
        currentStatus: "Payment pending",
        ownerId: USER_MEI_ID,
        reviewerId: USER_KEN_ID,
        teamId: TEAM_ANNUAL_RETURN_ID,
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.assertCanMutateCase(fixture.caseId, USER_PRIYA_ID, "update_payment"),
      ).rejects.toThrow(/assigned staff|reviewers|team managers|admins/i);

      await expect(
        repository.updatePayment({
          caseId: fixture.caseId,
          status: "Payment received",
          paymentProofDocumentId: fixture.paymentProofDocumentId,
          actorId: USER_PRIYA_ID,
        }),
      ).rejects.toThrow(/assigned staff|reviewers|team managers|admins/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        payment: expect.objectContaining({
          status: "Payment pending",
          paymentProofDocumentId: null,
        }),
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects completion by an owner staff member who is not the reviewer",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 18,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
        ownerId: USER_MEI_ID,
        reviewerId: USER_KEN_ID,
        teamId: TEAM_ANNUAL_RETURN_ID,
      });
      const repository = repositoryFor("2026-07-05");

      await expect(
        repository.updateStatus(fixture.caseId, "Completed", USER_MEI_ID),
      ).rejects.toThrow(/admins|team managers|assigned reviewers/i);

      await expect(repository.getCase(fixture.caseId)).resolves.toMatchObject({
        currentStatus: "Filed",
        lockedAt: null,
        completedAt: null,
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "allows an assigned staff reviewer to complete a ready case",
    async () => {
      await ensurePolicyTestUsers();
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 19,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
        ownerId: USER_MEI_ID,
        reviewerId: USER_SAM_ID,
        teamId: TEAM_ANNUAL_RETURN_ID,
      });
      const repository = repositoryFor("2026-07-05");

      const completed = await repository.updateStatus(fixture.caseId, "Completed", USER_SAM_ID);

      expect(completed).toMatchObject({
        currentStatus: "Completed",
      });
      expect(completed.lockedAt).toEqual(expect.any(String));
      expect(completed.completedAt).toEqual(expect.any(String));
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  async function workItemStatesForCase(caseId: string) {
    return sqlForTests()<
      { id: string; status: string; completed_at: Date | null; source_event_type: string }[]
    >`
      select id, status, completed_at, source_event_type from work_items
      where annual_return_case_id = ${caseId}
      order by created_at, id
    `;
  }

  const ACTIVE_WORK_ITEM_STATUSES = ["open", "in_progress", "blocked"];

  it(
    "keeps at most one active work item per case, completing the one each new event supersedes",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 70,
        currentStatus: "Documents pending",
      });
      const repository = repositoryFor("2026-07-05");

      for (const status of ["Verified", "Missing", "Verified"] as const) {
        await repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status,
          documentId: status === "Verified" ? fixture.evidenceDocumentId : null,
          actorId: USER_AMY_ID,
        });
      }

      const items = await workItemStatesForCase(fixture.caseId);
      // Every event is still on record...
      expect(items).toHaveLength(3);
      // ...but only the newest still asks for attention.
      const active = items.filter((item) => ACTIVE_WORK_ITEM_STATUSES.includes(item.status));
      expect(active.map((item) => item.id)).toEqual([items[2].id]);
      for (const superseded of items.slice(0, 2)) {
        expect(superseded.status).toBe("completed");
        expect(superseded.completed_at).not.toBeNull();
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completes every active work item of a case in the transaction that completes the case",
    async () => {
      await ensurePolicyTestUsers();
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 71,
        currentStatus: "Filed",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
        ownerId: USER_MEI_ID,
        reviewerId: USER_SAM_ID,
        teamId: TEAM_ANNUAL_RETURN_ID,
      });
      // Two open items, as the per-event random keys used to pile them up.
      await sqlForTests().begin(async (tx) => {
        for (const key of ["a", "b"]) {
          await ensureWorkItemForEvent(tx, {
            companyId: fixture.companyId,
            caseType: "annual_return",
            annualReturnCaseId: fixture.caseId,
            sourceEventKey: `annual-return:${fixture.caseId}:legacy:${key}`,
            sourceEventType: "annual_return_status_changed",
            workType: "annual_return_case",
            requiredSkillKey: "annual-return",
            title: `Legacy item ${key}`,
            ownerId: USER_MEI_ID,
            reviewerId: USER_SAM_ID,
            teamId: TEAM_ANNUAL_RETURN_ID,
          });
        }
      });
      const repository = repositoryFor("2026-07-05");

      await repository.updateStatus(fixture.caseId, "Completed", USER_SAM_ID);

      const items = await workItemStatesForCase(fixture.caseId);
      expect(items.length).toBeGreaterThanOrEqual(2);
      expect(items.filter((item) => ACTIVE_WORK_ITEM_STATUSES.includes(item.status))).toEqual([]);
      for (const item of items) {
        expect(item.status).toBe("completed");
        expect(item.completed_at).not.toBeNull();
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses completion from a non-adjacent status even when every evidence blocker is satisfied",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 12,
        currentStatus: "Documents pending",
        checklistStatus: "Verified",
        checklistDocument: true,
        paymentStatus: "Payment received",
        paymentProof: true,
        filingProof: true,
      });
      const repository = repositoryFor("2026-07-05");
      const current = await repository.getCase(fixture.caseId);

      expect(current).not.toBeNull();
      expect(() => assertAnnualReturnStatusActionAllowed(current!, "Completed")).toThrow(
        "Cannot move from Documents pending to Completed.",
      );
      await expect(
        repository.updateStatus(fixture.caseId, "Completed", USER_AMY_ID),
      ).rejects.toThrow("Cannot move from Documents pending to Completed.");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});

describe.skipIf(!databaseUrl)("evaluateReminders", () => {
  beforeEach(async () => {
    vi.stubEnv("APP_BASE_URL", "https://filings.example.test");
    await cleanupAnnualReturnTestFixtures();
  });

  afterEach(async () => {
    await cleanupAnnualReturnTestFixtures();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it.each(["verified", "rejected"] as const)(
    "carries the review decision '%s' from a scheduled email through two ticks",
    async (decision) => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 55 });
      const rollback = new Error("isolated pilot rehearsal");
      await expect(
        sqlForTests().begin(async (tx) => {
          const annual = createAnnualReturnRepository({
            sql: tx,
            reminderChannels: { email: true, whatsapp: false },
          });
          await tx`insert into company_contacts(company_id,name,role,email,is_primary) values(${fixture.companyId},'Test client','Director','pilot@example.test',true)`;
          await tx`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
          // Dispatch and scan claims are database-wide. Isolate this row inside the rollback.
          await tx`update notification_outbox set next_attempt_at=now()+interval '1 day' where status in ('pending','failed')`;
          await tx`update document_scan_jobs set next_attempt_at=now()+interval '1 day' where status='pending'`;
          await annual.evaluateReminders("2026-07-13");
          const [queued] = await tx<
            { id: string; body: string }[]
          >`select id,payload->>'body' as body from notification_outbox where company_id=${fixture.companyId}`;
          const protectedUrl = new URL(queued.body.match(/https:\/\/[^\s]+/)![0]);
          const caseId = protectedUrl.searchParams.get("caseId")!;
          expect(caseId).toBe(fixture.caseId);
          const clock = new Date(Date.now() + 60_000).toISOString();
          const dispatcher = createNotificationDispatcher(
            notificationOutbox.createNotificationOutboxRepository({ sql: tx }),
            {
              dispatch: async (message) => {
                expect(message.id).toBe(queued.id);
                return { delivery: "provider", providerMessageId: "test-provider-reference" };
              },
            },
            { recheckChase: ({ id }) => annual.recheckAnnualReturnReminderForDispatch(id) },
          );
          expect(await dispatcher.dispatchDue(clock, 1)).toMatchObject({ sent: 1 });
          const [accepted] = await tx<
            { provider_id: string }[]
          >`select metadata->>'providerMessageId' as provider_id from timeline_events where case_id=${caseId} and event_type='annual_return_reminder_sent' and metadata->>'outboxId'=${queued.id}`;
          expect(accepted.provider_id).toBe("test-provider-reference");
          const portal = (companyId: string) =>
            getClientPortalCaseForActor(
              { caseId },
              { repository: annual, listCompanyIds: async () => [companyId] },
            );
          expect(await portal(crypto.randomUUID())).toBeNull();
          const filing = await portal(fixture.companyId);
          expect(filing?.checklist).toHaveLength(1);
          const documentBytes = new Uint8Array(englishPdf());
          const checksum = createHash("sha256").update(documentBytes).digest("hex");
          const docs = createDocumentRepository({ sql: tx });
          const metadata = {
            objectKey: `documents/${crypto.randomUUID()}`,
            checksum,
            sizeBytes: documentBytes.length,
            contentType: "application/pdf",
          };
          const intent = await docs.createUploadIntent({
            ...metadata,
            companyId: fixture.companyId,
            caseId,
            checklistItemId: filing!.checklist[0].id,
            requestedByAuthUserId: "test-pilot",
            category: "registry",
            fileName: "sample.pdf",
            expectedSizeBytes: documentBytes.length,
            expiresAt: new Date(Date.now() + 900_000).toISOString(),
          });
          const doc = await docs.finalizeUploadIntent({
            intentId: intent.id,
            uploadedBy: null,
            source: "client",
          });
          expect((await portal(fixture.companyId))?.checklist[0].status).toBe("Received");
          const storage = {
            head: async () => metadata,
            get: async () => ({ ...metadata, body: documentBytes.slice().buffer }),
            put: vi.fn(),
            delete: vi.fn(),
          };
          const scanner = createLiveDocumentScanner({
            storage,
            config: { endpoint: "https://scanner.example.test/scan", apiKey: "fixture" },
            fetchImpl: async (_url, request) => {
              expect(new Uint8Array(request!.body as ArrayBuffer)).toEqual(documentBytes);
              return Response.json({ verdict: "clean", reference: "test-scan-reference" });
            },
          });
          expect(
            await drainDocumentScanJobs(
              { now: clock, limit: 1 },
              {
                jobs: createDocumentScanJobRepository({ sql: tx }),
                documents: docs,
                storage,
                scanner,
              },
            ),
          ).toMatchObject({ claimed: 1, clean: 1 });
          const reviewed = await createAnnualReturnEvidenceService({ sql: tx }).reviewEvidence({
            caseId,
            checklistItemId: fixture.checklistItemId,
            documentId: doc.id,
            expectedDocumentVersionId: doc.currentVersionId!,
            actorId: USER_AMY_ID,
            decision,
            reason: decision === "rejected" ? "Please upload the signed copy." : undefined,
          });
          expect(reviewed.document.reviewedVersionId).toBe(doc.currentVersionId);
          const status = decision === "verified" ? "Verified" : "Rejected";
          expect(
            await tx`select status,document_id from annual_return_checklist_items where id=${fixture.checklistItemId}`,
          ).toEqual([{ status, document_id: doc.id }]);
          expect((await portal(fixture.companyId))?.checklist[0].status).toBe(status);
          const businessDate = "2026-08-05";
          const { annual: candidates } = await createReminderPreviewRepository({
            sql: tx,
          }).loadCandidates({
            businessDate,
            scope: { annualFilters: { companyIds: [fixture.companyId] }, companyTeamId: null },
          });
          const preview = buildReminderPreview({
            businessDate,
            candidates,
            channels: { email: true, whatsapp: false },
            portalOriginAvailable: true,
          });
          const eligible = preview.rows.some(
            (row) => row.referenceId === caseId && row.status === "eligible",
          );
          expect(eligible).toBe(decision === "rejected");
          await annual.evaluateReminders(businessDate);
          const next =
            await tx`select payload->'outstandingItemIds' as items from notification_outbox where company_id=${fixture.companyId} and id <> ${queued.id}`;
          expect(next).toEqual(
            decision === "rejected" ? [{ items: [fixture.checklistItemId] }] : [],
          );
          expect((await annual.getCase(caseId))?.remindersSent).toBe(1);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "enqueues the milestone on the Hong Kong day of an overnight cron instant",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 47 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor();

      // Midnight in Hong Kong: exactly 30 days before the fixture's due date.
      await repository.evaluateReminders("2026-07-12T16:00:00.000Z");

      const milestones = await sql<{ milestone: string; occurred_on: string }[]>`
        select milestone, occurred_at::date::text as occurred_on
        from annual_return_reminder_events where case_id = ${fixture.caseId}
      `;
      expect(milestones).toEqual([{ milestone: "1_month", occurred_on: "2026-07-13" }]);
      const outbox = await sql<{ recipient: string }[]>`
        select recipient from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outbox).toEqual([{ recipient: "+85291234567" }]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "reconciles a terminal reminder on the Hong Kong cron day without requeueing it",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 48 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");
      await repository.evaluateReminders();
      await sql`
        update notification_outbox
        set status = 'failed', attempt_count = max_attempts, last_error_code = 'woztell_err_100'
        where company_id = ${fixture.companyId}
      `;

      await repository.evaluateReminders("2026-07-12T16:00:00.000Z");

      const failures = await sql<{ reconciled_on: string }[]>`
        select metadata->>'reconciledAt' as reconciled_on from timeline_events
        where case_id = ${fixture.caseId} and event_type = 'annual_return_reminder_failed'
      `;
      expect(failures).toEqual([{ reconciled_on: "2026-07-13" }]);
      expect((await repository.getCase(fixture.caseId))?.remindersSent).toBe(0);
      const outbox = await sql<{ status: string }[]>`
        select status from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outbox).toEqual([{ status: "failed" }]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The Phase B rule, on the path that actually sends.
   *
   * outstanding.ts was written so a document the client has already sent is
   * never chased for again -- Received sits unreviewed and `Received !==
   * "Verified"`, which is what made the old checks wrong. But it was only wired
   * into the paths that COMPOSE drafts: the portal, the work views, the
   * follow-up screen. This sweep is the one that sends, on the five-minute cron,
   * and it consulted nothing but the case status.
   */
  it(
    "does not chase a client whose required documents have all arrived",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 41,
        checklistStatus: "Received",
        checklistDocument: true,
      });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      await repository.evaluateReminders();

      const outboxRows = await sql<{ id: string }[]>`
        select o.id from notification_outbox o
        where o.company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(0);

      // Visible, not silent. A skipped chase that left no trace would be
      // indistinguishable from a sweep that never looked at the case.
      const skipped = await sql<{ description: string }[]>`
        select description from timeline_events
        where case_id = ${fixture.caseId} and event_type = 'annual_return_reminder_skipped'
      `;
      expect(skipped).toHaveLength(1);
      expect(skipped[0].description).toContain("nothing is outstanding");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "still chases when a required document is genuinely missing",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 42,
        checklistStatus: "Missing",
      });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      await repository.evaluateReminders();

      const outboxRows = await sql<{ id: string }[]>`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * `unknown` must not suppress. A case whose requirements nobody has recorded
   * is not evidence that nothing is owed, and staying silent before a statutory
   * deadline is the worse error.
   */
  it(
    "chases a case with no checklist rows rather than staying silent",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 43 });
      const sql = sqlForTests();
      await sql`delete from annual_return_checklist_items where case_id = ${fixture.caseId}`;
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      await repository.evaluateReminders();

      const outboxRows = await sql<{ id: string }[]>`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "sends a milestone reminder to the primary contact and enqueues a WhatsApp notification",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 24 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13"); // 30 days before the fixture's 2026-08-12 due date

      const result = await repository.evaluateReminders();

      // evaluateReminders sweeps the whole active book by design (see
      // DASHBOARD_METRICS_SCAN_LIMIT above `listCasesForToday` in the
      // repository), so the seeded reference companies (e.g. Kowloon Textiles,
      // Harbour Trading — both due within 30 days of "2026-07-13" and without a
      // company_contacts row) are also evaluated and contribute their own
      // "skipped" outcomes here. Assert this fixture's own contribution rather
      // than a whole-book total that isn't this test's to own.
      expect(result.sent).toBeGreaterThanOrEqual(1);

      const eventRows = await sql<{ milestone: string }[]>`
        select milestone from annual_return_reminder_events where case_id = ${fixture.caseId}
      `;
      expect(eventRows).toEqual([{ milestone: "1_month" }]);

      const outboxRows = await sql<
        { channel: string; notification_type: string; recipient: string }[]
      >`
        select channel, notification_type, recipient from notification_outbox
        where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toEqual([
        {
          channel: "whatsapp",
          notification_type: "annual_return_reminder_1_month",
          recipient: "+85291234567",
        },
      ]);

      const updatedCase = await repository.getCase(fixture.caseId);
      expect(updatedCase?.remindersSent).toBe(0);
      expect(updatedCase?.currentStatus).toBe("Upcoming");

      const timelineRows = await sql<{ event_type: string; actor_type: string }[]>`
        select event_type, actor_type from timeline_events where case_id = ${fixture.caseId}
      `;
      expect(timelineRows).toEqual([
        { event_type: "annual_return_reminder_queued", actor_type: "system" },
      ]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "does not send a duplicate reminder for a milestone that already fired",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 25 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");
      const secondConnection = repositoryFor("2026-07-13");
      const overlapping = await Promise.all([
        repository.evaluateReminders(),
        secondConnection.evaluateReminders(),
      ]);
      expect(overlapping.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
      const secondResult = await repository.evaluateReminders();

      // Nothing anywhere in the book is sent a second time. This is the
      // property the test exists for, and it is still a whole-book assertion:
      // a duplicate reminder for ANY case would break it.
      expect(secondResult.sent).toBe(0);
      // `skipped` is deliberately not asserted as a whole-book total. Skips no
      // longer consume the milestone, so a case that can never be reminded (the
      // seeded reference companies have no primary contact / nothing
      // outstanding) is re-examined and re-reported as skipped on every tick.
      // That is the fix for a client silently losing their milestone, not a
      // regression -- but it makes the book-wide total a number this test does
      // not own. This fixture's own contribution is asserted exactly below.
      const skipRows = await sql`
        select id from timeline_events
        where case_id = ${fixture.caseId} and event_type = 'annual_return_reminder_skipped'
      `;
      expect(skipRows).toHaveLength(0);
      const eventRows = await sql<{ milestone: string }[]>`
        select milestone from annual_return_reminder_events where case_id = ${fixture.caseId}
      `;
      expect(eventRows).toEqual([{ milestone: "1_month" }]);
      const outboxRows = await sql`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(1);
      expect((await repository.getCase(fixture.caseId))?.remindersSent).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "retries the same email milestone after the portal origin is corrected",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 56 });
      const sql = sqlForTests();
      await sql`insert into company_contacts(company_id,name,role,email,is_primary) values(${fixture.companyId},'Portal contact','Director','origin@example.test',true)`;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");
      vi.stubEnv("APP_BASE_URL", "http://example.test");
      vi.stubEnv("VERCEL_ENV", "preview");
      await repository.evaluateReminders();
      expect(
        await sql`select milestone from annual_return_reminder_events where case_id=${fixture.caseId}`,
      ).toHaveLength(0);
      expect(
        await sql`select id from timeline_events where case_id=${fixture.caseId} and metadata->>'reason'='no_portal_origin'`,
      ).toHaveLength(1);
      vi.stubEnv("APP_BASE_URL", "https://filings.example.test");
      await repository.evaluateReminders();
      expect(
        await sql`select id from notification_outbox where company_id=${fixture.companyId}`,
      ).toHaveLength(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "chooses email when the primary contact has no phone",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 26 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', null, true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      await repository.evaluateReminders();

      const outboxRows = await sql<{ channel: string; recipient: string }[]>`
        select channel, recipient from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toEqual([{ channel: "email", recipient: "ada@example.test" }]);
      const [queued] = await sql<
        { id: string; body: string }[]
      >`select id,payload->>'body' as body from notification_outbox where company_id=${fixture.companyId}`;
      expect(queued.body).toContain(`https://filings.example.test/portal?caseId=${fixture.caseId}`);
      expect(await repository.recheckAnnualReturnReminderForDispatch(queued.id)).toEqual({
        applies: true,
      });
      await sql`update company_contacts set email='corrected@example.test' where company_id=${fixture.companyId} and is_primary`;
      expect(await repository.recheckAnnualReturnReminderForDispatch(queued.id)).toMatchObject({
        applies: false,
      });
      await sql`update company_contacts set email='ada@example.test' where company_id=${fixture.companyId} and is_primary`;
      await sql`update annual_return_checklist_items set status='Received' where id=${fixture.checklistItemId}`;
      expect(await repository.recheckAnnualReturnReminderForDispatch(queued.id)).toMatchObject({
        applies: false,
      });
      await sql`update notification_outbox set status='cancelled', last_error_code='chase_no_longer_applies' where id=${queued.id}`;
      await repository.reconcileFailedReminders("2026-07-13");
      await repository.reconcileFailedReminders("2026-07-13");
      const settled = await sql<{ event_type: string }[]>`
        select event_type from timeline_events where case_id=${fixture.caseId} and metadata->>'outboxId'=${queued.id}
        order by event_type`;
      expect(settled.map((event) => event.event_type)).toEqual([
        "annual_return_reminder_queued",
        "annual_return_reminder_superseded",
      ]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "skips and logs a timeline event when no primary contact exists",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 27 });
      const sql = sqlForTests();
      const repository = repositoryFor("2026-07-13");

      const result = await repository.evaluateReminders();

      // Same whole-book caveat as the first test in this block: the seeded
      // reference companies also contribute "skipped" outcomes of their own, so
      // only the lower bound (this fixture's own contribution) is guaranteed.
      expect(result.sent).toBe(0);
      expect(result.skipped).toBeGreaterThanOrEqual(1);
      const outboxRows = await sql`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(0);
      const timelineRows = await sql<{ event_type: string }[]>`
        select event_type from timeline_events where case_id = ${fixture.caseId}
      `;
      expect(timelineRows).toEqual([{ event_type: "annual_return_reminder_skipped" }]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "never evaluates a Filed or Completed case",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({
        sequence: 28,
        currentStatus: "Filed",
      });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      const result = await repository.evaluateReminders();

      // The whole-book scan may also evaluate unrelated cases (e.g. seeded
      // reference companies due within the same window), so the aggregate
      // result alone can't prove THIS Filed case was excluded — assert its own
      // non-effect directly instead.
      expect(result.sent).toBe(0);
      const eventRows = await sql`
        select id from annual_return_reminder_events where case_id = ${fixture.caseId}
      `;
      expect(eventRows).toHaveLength(0);
      const outboxRows = await sql`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The case asserted the client had been reminded from the moment the
   * notification was QUEUED. Nothing reconciled a terminal outbox failure, so a
   * reminder that never left the building left behind reminders_sent + 1, a
   * 'Client reminder sent' status and an "Automated reminder sent." timeline
   * event — and a spent milestone, so it never fired again.
   */
  it(
    "retracts the reminder claim when the notification can never be delivered",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 34 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const repository = repositoryFor("2026-07-13");

      await repository.evaluateReminders();
      const claimed = await sql<{ reminders_sent: number; current_status: string }[]>`
        select reminders_sent, current_status from annual_return_cases where id = ${fixture.caseId}
      `;
      expect(claimed[0].reminders_sent).toBe(0);

      // The dispatcher exhausts the attempt budget; the client has nothing.
      await sql`
        update notification_outbox
        set status = 'failed', attempt_count = max_attempts, last_error_code = 'woztell_err_100'
        where company_id = ${fixture.companyId}
      `;

      expect(await repository.reconcileFailedReminders("2026-07-13")).toEqual({ retracted: 1 });

      const after = await sql<{ reminders_sent: number; current_status: string }[]>`
        select reminders_sent, current_status from annual_return_cases where id = ${fixture.caseId}
      `;
      expect(after[0].reminders_sent).toBe(claimed[0].reminders_sent);
      expect(after[0].current_status).toBe("Upcoming");

      const failures = await sql<{ id: string }[]>`
        select id from timeline_events
        where case_id = ${fixture.caseId} and event_type = 'annual_return_reminder_failed'
      `;
      expect(failures).toHaveLength(1);

      // Every five minutes, forever: a second pass must not decrement again.
      expect(await repository.reconcileFailedReminders("2026-07-13")).toEqual({ retracted: 0 });
      const settled = await sql<{ reminders_sent: number }[]>`
        select reminders_sent from annual_return_cases where id = ${fixture.caseId}
      `;
      expect(settled[0].reminders_sent).toBe(after[0].reminders_sent);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The milestone row was inserted BEFORE the skip checks, and those checks
   * commit. A case skipped for having no primary contact therefore spent its
   * milestone on a reminder that was never sent: dueMilestone never fired again,
   * and adding the contact the next day changed nothing.
   */
  it(
    "does not spend the milestone on a case it skipped, so a later sweep still sends",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 33 });
      const sql = sqlForTests();
      const repository = repositoryFor("2026-07-13", { whatsapp: false, email: true });

      // No contact on file yet.
      await repository.evaluateReminders();
      expect(
        await sql`select id from annual_return_reminder_events where case_id = ${fixture.caseId}`,
      ).toHaveLength(0);

      // ...and the contact arrives.
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      await repository.evaluateReminders();

      expect(
        await sql`select channel, recipient from notification_outbox where company_id = ${fixture.companyId}`,
      ).toEqual([{ channel: "email", recipient: "ada@example.test" }]);

      // The skip was recorded once, not on every one of those sweeps.
      const skips = await sql<{ id: string }[]>`
        select id from timeline_events
        where case_id = ${fixture.caseId}
          and event_type = 'annual_return_reminder_skipped'
          and metadata->>'reason' = 'no_primary_contact'
      `;
      expect(skips).toHaveLength(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "skips rather than throws when the primary contact has neither a usable phone nor email",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 32 });
      const sql = sqlForTests();
      // company_contacts' check constraint only guarantees email IS NOT NULL OR
      // phone IS NOT NULL — not that either is a non-empty string. An empty-string
      // phone with no email satisfies the constraint but leaves nobody reachable.
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', null, '', true)
      `;
      const repository = repositoryFor("2026-07-13");

      const result = await repository.evaluateReminders();

      expect(result.sent).toBe(0);
      expect(result.skipped).toBeGreaterThanOrEqual(1);
      const outboxRows = await sql`
        select id from notification_outbox where company_id = ${fixture.companyId}
      `;
      expect(outboxRows).toHaveLength(0);
      const timelineRows = await sql<{ event_type: string }[]>`
        select event_type from timeline_events where case_id = ${fixture.caseId}
      `;
      expect(timelineRows).toEqual([{ event_type: "annual_return_reminder_skipped" }]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "does not send a reminder for a case that transitions to Filed mid-sweep",
    async () => {
      const gate = await createMutableAnnualReturnFixture({ sequence: 29 });
      const target = await createMutableAnnualReturnFixture({ sequence: 30 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${gate.companyId}, 'Gate Contact', 'Director', 'gate@example.test', '+85291111111', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${gate.companyId}`;
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${target.companyId}, 'Target Contact', 'Director', 'target@example.test', '+85292222222', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${target.companyId}`;

      // Both fixtures share the same 2026-08-12 due date, and "Task 5 Test
      // Company 29 Ltd" sorts before "...30 Ltd", so evaluateReminders reaches
      // `gate` before `target`. Hooking gate's own enqueueNotification call
      // gives a deterministic control-flow checkpoint — it only runs once
      // gate's per-case lock, milestone check, and contact lookup have all
      // already succeeded, which is necessarily strictly after the upfront
      // candidate snapshot (which already captured `target` as "Upcoming") and
      // strictly before `target`'s own turn in the sequential loop. Flipping
      // `target` to Filed from a second connection right there reproduces
      // exactly what a concurrent staff action would do, with no timing or
      // manual-locking guesswork required.
      const originalEnqueue = notificationOutbox.enqueueNotification;
      const enqueueSpy = vi
        .spyOn(notificationOutbox, "enqueueNotification")
        .mockImplementationOnce(async (client, input) => {
          await sql`update annual_return_cases set current_status = 'Filed' where id = ${target.caseId}`;
          return originalEnqueue(client, input);
        });

      const repository = repositoryFor("2026-07-13");
      await repository.evaluateReminders();

      expect(enqueueSpy).toHaveBeenCalledOnce();

      const eventRows = await sql`
        select id from annual_return_reminder_events where case_id = ${target.caseId}
      `;
      expect(eventRows).toHaveLength(0);
      const outboxRows = await sql`
        select id from notification_outbox where company_id = ${target.companyId}
      `;
      expect(outboxRows).toHaveLength(0);
      const updatedTarget = await repository.getCase(target.caseId);
      expect(updatedTarget?.remindersSent).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rolls back the reminder event when enqueueNotification fails",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 31 });
      const sql = sqlForTests();
      await sql`
        insert into company_contacts (company_id, name, role, email, phone, is_primary)
        values (${fixture.companyId}, 'Ada Contact', 'Director', 'ada@example.test', '+85291234567', true)
      `;
      await sql`update companies set reminder_activation_id=gen_random_uuid() where id=${fixture.companyId}`;
      const enqueueSpy = vi
        .spyOn(notificationOutbox, "enqueueNotification")
        .mockRejectedValueOnce(new Error("simulated outbox failure"));
      const repository = repositoryFor("2026-07-13");

      // No try/catch wraps withTransaction inside evaluateReminders' loop (that
      // gap mirrors evaluateEscalations and is unchanged here), so a genuine
      // infrastructure failure still surfaces as a rejection — what this test
      // pins down is that the per-case transaction itself rolls back atomically
      // rather than leaving a "reminder already sent" record with nothing
      // actually sent.
      await expect(repository.evaluateReminders()).rejects.toThrow(/simulated outbox failure/);
      expect(enqueueSpy).toHaveBeenCalledOnce();

      const eventRows = await sql`
        select id from annual_return_reminder_events where case_id = ${fixture.caseId}
      `;
      expect(eventRows).toHaveLength(0);
      const updatedCase = await repository.getCase(fixture.caseId);
      expect(updatedCase?.remindersSent).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});

describe.skipIf(!databaseUrl)("createCase", () => {
  const TEST_TEMPLATE_ID = "95000000-0000-0000-0000-000000000001";
  const TEST_COMPANY_ID = "96000000-0000-0000-0000-000000000001";

  /**
   * Three tests here build fixtures through `createMutableAnnualReturnFixture`,
   * which names its rows with the module-wide 90000000-prefixed ids rather than
   * `TEST_COMPANY_ID`. The teardown below only ever named `TEST_COMPANY_ID`, so
   * those three companies -- and their cases, documents, payments and officers
   * -- survived every run of this file.
   *
   * Running it before each test as well as after is what makes a second run
   * against the same database possible at all: the fixture insert has no
   * `on conflict`, so a leftover row from a previous run is a primary-key
   * collision rather than a stale read.
   */
  beforeEach(cleanupAnnualReturnTestFixtures);

  afterEach(async () => {
    await cleanupAnnualReturnTestFixtures();

    const sql = sqlForTests();
    // Deleted in dependency order rather than relying on cascade behavior for
    // every table — explicit and correct regardless of each FK's own ON DELETE rule.
    await sql`delete from work_items where company_id = ${TEST_COMPANY_ID}`;
    await sql`delete from timeline_events where company_id = ${TEST_COMPANY_ID}`;
    await sql`delete from annual_return_audit_events where company_id = ${TEST_COMPANY_ID}`;
    await sql`delete from payments where company_id = ${TEST_COMPANY_ID}`;
    await sql`delete from annual_return_checklist_items where case_id in (
      select id from annual_return_cases where company_id = ${TEST_COMPANY_ID}
    )`;
    await sql`delete from annual_return_cases where company_id = ${TEST_COMPANY_ID}`;
    await sql`delete from companies where id = ${TEST_COMPANY_ID}`;
    await sql`delete from checklist_templates where id = ${TEST_TEMPLATE_ID}`;
  });

  async function seedCompanyAndTemplate(basisDate: string) {
    const sql = sqlForTests();
    await sql`
      insert into companies (
        id, company_name, cr_number, br_number, incorporation_date,
        annual_return_basis_date, registered_office, company_secretary,
        status, assigned_owner_id, assigned_team_id
      ) values (
        ${TEST_COMPANY_ID}, 'Test Harbour Ltd', 'CR-CREATE-TEST', 'BR-CREATE-TEST',
        '2020-01-01', ${basisDate}, 'Test office', 'Test Secretary Ltd',
        'active', ${USER_AMY_ID}, ${TEAM_ANNUAL_RETURN_ID}
      )
      on conflict (id) do nothing
    `;
    await sql`
      insert into checklist_templates (id, name, service_type, description, active, documents, reminders, risk_rules)
      values (
        ${TEST_TEMPLATE_ID}, 'Test template', 'Annual Return — Private Ltd', '', true,
        ${sql.json([
          { id: "doc-1", label: "Signed NAR1", required: true, daysBeforeDue: 14 },
          { id: "doc-2", label: "Register extract", required: false, daysBeforeDue: 7 },
        ])},
        '[]'::jsonb, '[]'::jsonb
      )
      on conflict (id) do nothing
    `;
  }

  it(
    "creates a case with checklist items derived from the template, a payment row, and a work item",
    async () => {
      await seedCompanyAndTemplate("2026-07-01");
      const repository = repositoryFor();

      const created = await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0001",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });

      expect(created.companyId).toBe(TEST_COMPANY_ID);
      expect(created.returnYear).toBe(2026);
      expect(created.filingDueDate).toBe("2026-08-12");
      expect(created.currentStatus).toBe("Upcoming");
      expect(created.ownerId).toBe(USER_AMY_ID);
      expect(created.checklist).toHaveLength(2);
      expect(created.checklist.find((item) => item.itemLabel === "Signed NAR1")?.dueDate).toBe(
        "2026-07-29",
      );
      expect(created.checklist.find((item) => item.itemLabel === "Register extract")?.dueDate).toBe(
        "2026-08-05",
      );
      expect(created.payment).not.toBeNull();
      expect(created.payment?.invoiceNumber).toBe("INV-TEST-0001");
      expect(created.payment?.amount).toBe(2800);
      expect(created.payment?.status).toBe("Payment pending");

      const sql = sqlForTests();
      const workItemRows = await sql`
        select work_type, owner_id, team_id from work_items where annual_return_case_id = ${created.id}
      `;
      expect(workItemRows).toHaveLength(1);
      expect(workItemRows[0]?.work_type).toBe("annual_return_case");
      expect(workItemRows[0]?.owner_id).toBe(USER_AMY_ID);
      expect(workItemRows[0]?.team_id).toBe(TEAM_ANNUAL_RETURN_ID);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects a second case for a company that already has one for its return year",
    async () => {
      await seedCompanyAndTemplate("2026-07-01");
      const repository = repositoryFor();
      await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0002",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });

      await expect(
        repository.createCase({
          companyId: TEST_COMPANY_ID,
          templateId: TEST_TEMPLATE_ID,
          ownerId: USER_AMY_ID,
          invoiceNumber: "INV-TEST-0003",
          feeAmount: 2800,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow("This company already has a case for 2026.");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects an inactive checklist template",
    async () => {
      await seedCompanyAndTemplate("2026-07-01");
      const sql = sqlForTests();
      await sql`update checklist_templates set active = false where id = ${TEST_TEMPLATE_ID}`;
      const repository = repositoryFor();

      await expect(
        repository.createCase({
          companyId: TEST_COMPANY_ID,
          templateId: TEST_TEMPLATE_ID,
          ownerId: USER_AMY_ID,
          invoiceNumber: "INV-TEST-0004",
          feeAmount: 2800,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow("Checklist template not found or inactive.");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "lists the new company as eligible before creating a case, and not after",
    async () => {
      await seedCompanyAndTemplate("2026-09-15");
      const repository = repositoryFor();

      const beforeCreate = await repository.listCompaniesEligibleForCase();
      expect(beforeCreate.some((company) => company.id === TEST_COMPANY_ID)).toBe(true);

      await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0005",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });

      const afterCreate = await repository.listCompaniesEligibleForCase();
      expect(afterCreate.some((company) => company.id === TEST_COMPANY_ID)).toBe(false);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  async function markCompanyCasesCompleted() {
    await sqlForTests()`
      update annual_return_cases
      set current_status = 'Completed', locked_at = now(), completed_at = now()
      where company_id = ${TEST_COMPANY_ID}
    `;
  }

  it(
    "offers and creates the next year's return once the previous case is completed",
    async () => {
      await seedCompanyAndTemplate("2026-07-01");
      const repository = repositoryFor();
      await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0006",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });
      await markCompanyCasesCompleted();

      const eligible = (await repository.listCompaniesEligibleForCase()).find(
        (company) => company.id === TEST_COMPANY_ID,
      );
      expect(eligible?.annualReturnBasisDate).toBe("2027-07-01");

      const next = await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0007",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });
      expect(next.returnYear).toBe(2027);
      expect(next.madeUpDate).toBe("2027-07-01");
      expect(next.filingDueDate).toBe("2027-08-12");

      // The 2027 case is now the open one, so the company leaves the picker again.
      const afterNext = await repository.listCompaniesEligibleForCase();
      expect(afterNext.some((company) => company.id === TEST_COMPANY_ID)).toBe(false);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rolls a 29 February basis date to 1 March in a non-leap year",
    async () => {
      await seedCompanyAndTemplate("2028-02-29");
      const repository = repositoryFor();
      await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0008",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });
      await markCompanyCasesCompleted();

      const next = await repository.createCase({
        companyId: TEST_COMPANY_ID,
        templateId: TEST_TEMPLATE_ID,
        ownerId: USER_AMY_ID,
        invoiceNumber: "INV-TEST-0009",
        feeAmount: 2800,
        actorId: USER_AMY_ID,
      });
      expect(next.returnYear).toBe(2029);
      expect(next.madeUpDate).toBe("2029-03-01");
      expect(next.filingDueDate).toBe("2029-04-12");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The gap that made the whole per-party model unreachable.
   *
   * Nothing wrote case_parties at all -- the only production reference was a
   * read -- so no party ever existed and only company-level requirements could
   * be produced, however carefully the template described the per-person ones.
   */
  it(
    "seeds candidates from the officer register, unconfirmed, and only once",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 44 });
      const sql = sqlForTests();
      await sql`
        insert into officers (company_id, officer_type, name, appointment_date)
        values
          (${fixture.companyId}, 'director', '陳大文', '2021-07-01'),
          (${fixture.companyId}, 'secretary', '李小明', '2021-07-01'),
          -- Ceased, so not a party to this filing.
          (${fixture.companyId}, 'director', '王已離任', '2020-01-01')
      `;
      await sql`
        update officers set cessation_date = '2025-01-01'
        where company_id = ${fixture.companyId} and name = '王已離任'
      `;
      const repository = repositoryFor("2026-07-13");

      const first = await repository.syncCasePartiesFromOfficers(fixture.caseId);
      expect(first.created).toBe(2);

      // Insert-only: a second run adds nothing rather than duplicating.
      expect((await repository.syncCasePartiesFromOfficers(fixture.caseId)).created).toBe(0);

      const parties = await repository.listCaseParties(fixture.caseId);
      expect(parties.map((party) => party.displayName).sort()).toEqual(["李小明", "陳大文"]);
      // Candidates, not parties. The register is evidence about who the officers
      // are; it is not a person confirming they are the parties to this filing.
      expect(parties.every((party) => party.confirmedByUserId === null)).toBe(true);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "drops an unconfirmed candidate who has since left, but keeps a confirmed one",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 78 });
      const sql = sqlForTests();
      await sql`
        insert into officers (company_id, officer_type, name, appointment_date)
        values
          (${fixture.companyId}, 'director', 'Confirmed Then Left', '2021-07-01'),
          (${fixture.companyId}, 'director', 'Left Unconfirmed', '2021-07-01'),
          (${fixture.companyId}, 'secretary', 'Still Serving', '2021-07-01')
      `;
      const repository = repositoryFor("2026-07-13");
      await repository.syncCasePartiesFromOfficers(fixture.caseId);
      const confirmed = (await repository.listCaseParties(fixture.caseId)).find(
        (party) => party.displayName === "Confirmed Then Left",
      )!;
      await repository.confirmCaseParty({
        caseId: fixture.caseId,
        partyId: confirmed.id,
        confirmedByUserId: USER_AMY_ID,
      });
      await sql`
        update officers set cessation_date = '2026-07-10'
        where company_id = ${fixture.companyId} and name like '%Left%'
      `;

      await repository.syncCasePartiesFromOfficers(fixture.caseId);
      const names = (await repository.listCaseParties(fixture.caseId)).map((p) => p.displayName);
      expect(names.sort()).toEqual(["Confirmed Then Left", "Still Serving"]);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "creates a confirmed party's requirements in the same transaction as the confirmation",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 45 });
      const sql = sqlForTests();
      await sql`
        insert into officers (company_id, officer_type, name, appointment_date)
        values (${fixture.companyId}, 'director', '陳大文', '2021-07-01')
      `;
      const repository = repositoryFor("2026-07-13");
      await repository.syncCasePartiesFromOfficers(fixture.caseId);
      const [party] = await repository.listCaseParties(fixture.caseId);

      // Before: an unconfirmed party owes nothing.
      const before = await sql<{ count: string }[]>`
        select count(*) from case_requirement_instances
        where case_id = ${fixture.caseId} and party_id = ${party.id}
      `;
      expect(Number(before[0].count)).toBe(0);

      const result = await repository.confirmCaseParty({
        caseId: fixture.caseId,
        partyId: party.id,
        confirmedByUserId: USER_AMY_ID,
      });
      expect(result.confirmed).toBe(true);

      const after = await sql<{ requirement_key: string }[]>`
        select requirement_key from case_requirement_instances
        where case_id = ${fixture.caseId} and party_id = ${party.id}
      `;
      // The fixture's one checklist row is "Signed NAR1 form", which the matcher
      // maps to nar1 -- a company-level requirement. So this director gets none:
      // identity and address-proof have no checklist row to attach to, and the
      // template refuses to invent one.
      expect(after).toHaveLength(0);
      expect(result.requirementsCreated).toBeGreaterThanOrEqual(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  // The app's own checklist: only "Signed NAR1 form" is a named requirement. The
  // other rows had no instance, and a required row without one can never be
  // prepared for filing.
  describe("requirements for the rest of the checklist", () => {
    async function standardCase(sequence: number, checklistVerified = false) {
      const fixture = await createMutableAnnualReturnFixture({
        sequence,
        ...(checklistVerified ? { checklistStatus: "Verified", checklistDocument: true } : {}),
      });
      const sql = sqlForTests();
      await sql`
        insert into officers (company_id, officer_type, name, appointment_date)
        values (${fixture.companyId}, 'director', '陳大文', '2021-07-01')
      `;
      await sql`
        insert into annual_return_checklist_items (case_id, item_label, required, status, due_date)
        values
          (${fixture.caseId}, 'Register of directors', true, 'Missing', '2026-08-01'),
          (${fixture.caseId}, '身分證明文件', true, 'Missing', '2026-08-01'),
          (${fixture.caseId}, 'Optional cover letter', false, 'Missing', '2026-08-01')
      `;
      const repository = repositoryFor("2026-07-13");
      await repository.syncCasePartiesFromOfficers(fixture.caseId);
      const [party] = await repository.listCaseParties(fixture.caseId);
      const requirements = () => sql<{ key: string; person: boolean; linked: number }[]>`
        select r.requirement_key key, r.party_id is not null person,
          (select count(*)::int from requirement_evidence_links l
           where l.requirement_instance_id = r.id) linked
        from case_requirement_instances r where r.case_id = ${fixture.caseId}
        order by r.requirement_key
      `;
      const confirm = () =>
        repository.confirmCaseParty({
          caseId: fixture.caseId,
          partyId: party.id,
          confirmedByUserId: USER_AMY_ID,
        });
      return { fixture, sql, repository, confirm, requirements };
    }

    it(
      "gives every required checklist item a requirement when a party is confirmed",
      async () => {
        const { confirm, requirements, repository, fixture } = await standardCase(47);
        await confirm();
        expect((await requirements()).map(({ key, person }) => [key, person])).toEqual(
          expect.arrayContaining([
            ["nar1", false],
            ["Register of directors", false],
            ["identity", true],
          ]),
        );
        expect(await requirements()).toHaveLength(3);
        const blockers = (await repository.getCase(fixture.caseId))?.readiness?.blockers ?? [];
        expect(blockers.map((blocker) => blocker.code)).not.toContain("requirements_unknown");
        expect(blockers.map((blocker) => blocker.code)).not.toContain(
          "party_applicability_unknown",
        );
      },
      INTEGRATION_TEST_TIMEOUT_MS,
    );

    it(
      "keeps the evidence of an item verified before the party was confirmed",
      async () => {
        const { confirm, requirements } = await standardCase(48, true);
        await confirm();
        const rows = await requirements();
        expect(rows.find((row) => row.key === "nar1")?.linked).toBe(1);
        expect(rows.find((row) => row.key === "identity")?.linked).toBe(0);
      },
      INTEGRATION_TEST_TIMEOUT_MS,
    );

    it(
      "completes a case whose parties were confirmed before this existed",
      async () => {
        const { confirm, requirements, repository, sql, fixture } = await standardCase(49);
        await confirm();
        await sql`
          delete from case_requirement_instances
          where case_id = ${fixture.caseId} and requirement_key = 'Register of directors'
        `;
        await repository.syncCasePartiesFromOfficers(fixture.caseId);
        expect(await requirements()).toHaveLength(3);
      },
      INTEGRATION_TEST_TIMEOUT_MS,
    );

    it(
      "accepts the requirement an older case already has for the same item",
      async () => {
        const { confirm, repository, sql, fixture } = await standardCase(50);
        await sql`
          insert into case_requirement_instances
            (case_id, checklist_item_id, requirement_key, template_version)
          values (${fixture.caseId}, ${fixture.checklistItemId}, 'Signed NAR1 form', 'legacy')
        `;
        await confirm();
        const case_ = await repository.getCase(fixture.caseId);
        expect(case_?.readiness?.blockers.map((blocker) => blocker.code)).not.toContain(
          "party_applicability_unknown",
        );
      },
      INTEGRATION_TEST_TIMEOUT_MS,
    );

    it(
      "links the document when the item is verified from the case page",
      async () => {
        const { confirm, requirements, repository, fixture } = await standardCase(51, true);
        await confirm();
        const sql = sqlForTests();
        await sql`
          delete from requirement_evidence_links l using case_requirement_instances r
          where r.id = l.requirement_instance_id and r.case_id = ${fixture.caseId}
        `;
        await repository.updateChecklistItem({
          caseId: fixture.caseId,
          itemId: fixture.checklistItemId,
          status: "Verified",
          documentId: fixture.evidenceDocumentId,
          actorId: USER_AMY_ID,
        });
        expect((await requirements()).find((row) => row.key === "nar1")?.linked).toBe(1);
      },
      INTEGRATION_TEST_TIMEOUT_MS,
    );
  });

  // First-writer-wins, and scoped to the case in the UPDATE so a party id from
  // another case cannot be confirmed by pairing it with a visible one.
  it(
    "does not re-confirm a party somebody else already confirmed",
    async () => {
      const fixture = await createMutableAnnualReturnFixture({ sequence: 46 });
      const sql = sqlForTests();
      await sql`
        insert into officers (company_id, officer_type, name, appointment_date)
        values (${fixture.companyId}, 'director', '陳大文', '2021-07-01')
      `;
      const repository = repositoryFor("2026-07-13");
      await repository.syncCasePartiesFromOfficers(fixture.caseId);
      const [party] = await repository.listCaseParties(fixture.caseId);

      await repository.confirmCaseParty({
        caseId: fixture.caseId,
        partyId: party.id,
        confirmedByUserId: USER_AMY_ID,
      });
      const second = await repository.confirmCaseParty({
        caseId: fixture.caseId,
        partyId: party.id,
        confirmedByUserId: USER_KEN_ID,
      });

      expect(second.confirmed).toBe(false);
      const rows = await sql<{ confirmed_by: string }[]>`
        select confirmed_by from case_parties where id = ${party.id}
      `;
      expect(rows[0].confirmed_by).toBe(USER_AMY_ID);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
