import "dotenv/config";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createClientRepository } from "@/features/clients/repository";
import { createCorporateChangeRequestRepository } from "./repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const USER_AMY_ID = "20000000-0000-0000-0000-000000000001";
const TEST_COMPANY_UUID_PREFIX = "98000000";
const INTEGRATION_TEST_TIMEOUT_MS = 30_000;

function testUuid(prefix: string, sequence: number): string {
  return `${prefix}-0000-0000-0000-${String(sequence).padStart(12, "0")}`;
}

let testSql: SqlClient | undefined;
function sqlForTests(): SqlClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required.");
  testSql ??= createSqlClient(databaseUrl, { max: 1 });
  return testSql;
}

async function cleanupCorporateChangeFixtures() {
  if (!databaseUrl) return;
  const sql = sqlForTests();
  for (const sequence of [1, 2]) {
    const companyId = testUuid(TEST_COMPANY_UUID_PREFIX, sequence);
    await sql`delete from work_items where company_id = ${companyId}`;
    await sql`delete from corporate_change_requests where company_id = ${companyId}`;
    await sql`delete from officers where company_id = ${companyId}`;
    await sql`delete from shareholdings where company_id = ${companyId}`;
    await sql`delete from companies where id = ${companyId}`;
  }
}

async function seedTestCompany(sequence = 1): Promise<string> {
  const sql = sqlForTests();
  const companyId = testUuid(TEST_COMPANY_UUID_PREFIX, sequence);
  const crNumber = `TEST-CCR-9800000${sequence}`;
  const brNumber = `TEST-CBR-9800000${sequence}`;
  await sql`
    insert into companies (
      id, company_name, cr_number, br_number, incorporation_date,
      annual_return_basis_date, registered_office, company_secretary,
      status, assigned_owner_id, assigned_team_id
    ) values (
      ${companyId}, ${`Test Corporate Change Co ${sequence} Ltd`}, ${crNumber}, ${brNumber},
      '2020-01-01', '2027-01-01', '1 Test Street, Hong Kong', 'Original Secretary',
      'active', ${USER_AMY_ID}, '10000000-0000-0000-0000-000000000001'
    )
    on conflict (id) do nothing
  `;
  return companyId;
}

async function seedHolding(
  companyId: string,
  shareholderName: string,
  numberOfShares: number,
  shareClass = "Ordinary",
) {
  const clients = createClientRepository(databaseUrl!);
  try {
    const detail = await clients.recordShareholding({
      companyId,
      shareholderName,
      shareholderAddress: null,
      shareClass,
      numberOfShares,
      allotmentDate: "2020-01-01",
      actorId: USER_AMY_ID,
    });
    return detail.shareholdings.find((s) => s.shareholderName === shareholderName)!;
  } finally {
    await clients.close();
  }
}

async function advanceToFiled(
  repository: ReturnType<typeof createCorporateChangeRequestRepository>,
  requestId: string,
) {
  for (const toStatus of ["Documents pending", "Ready to file", "Filed with Registrar"] as const) {
    await repository.transitionStatus({ requestId, toStatus, actorId: USER_AMY_ID });
  }
}

/** Most tests are about what completion does, not the document check that guards it. */
async function completeVerified(
  repository: ReturnType<typeof createCorporateChangeRequestRepository>,
  input: { requestId: string; actorId: string },
) {
  await sqlForTests()`
    update corporate_change_checklist_items set status = 'Verified'
    where request_id = ${input.requestId}
  `;
  return repository.completeRequest(input);
}

describe.skipIf(!databaseUrl)("corporate change request repository", () => {
  beforeEach(cleanupCorporateChangeFixtures);
  afterEach(cleanupCorporateChangeFixtures);
  afterAll(async () => {
    await cleanupCorporateChangeFixtures();
    await testSql?.end();
  });

  it(
    "creates an address_change request, seeds its checklist, and lists it",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);

      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });

      expect(created.status).toBe("Requested");
      expect(created.checklistItems).toHaveLength(3);
      expect(created.checklistItems.map((item) => item.itemLabel)).toContain("NR1 form");

      const fetched = await repository.getRequest(created.id);
      expect(fetched.newRegisteredOffice).toBe("88 New Road, Central, Hong Kong");

      const list = await repository.listRequests({ companyId } as never);
      expect(list.some((row) => row.id === created.id)).toBe(true);

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "creates a share_transfer request against a real shareholding and requires exactly one transferee",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      const detail = await clients.recordShareholding({
        companyId,
        shareholderName: "Original Holder",
        shareholderAddress: null,
        shareClass: "Ordinary",
        numberOfShares: 1000,
        allotmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const shareholding = detail.shareholdings.find(
        (s) => s.shareholderName === "Original Holder",
      )!;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "share_transfer",
        companyId,
        quotedFee: 2500,
        transferorShareholdingId: shareholding.id,
        sharesTransferred: 400,
        consideration: 400000,
        stampDutyAmount: 800,
        transfereeShareholdingId: null,
        transfereeNewShareholderName: "New Holder",
        transfereeNewShareholderAddress: "9 Test Ave, Hong Kong",
        actorId: USER_AMY_ID,
      });

      expect(created.sharesTransferred).toBe(400);
      expect(created.checklistItems.map((i) => i.itemLabel)).toContain("Bought & Sold Note");

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "creates one work_items row per request, idempotently keyed by source event",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);

      const created = await repository.createRequest({
        changeType: "name_change",
        companyId,
        quotedFee: 3000,
        newNameEn: "Renamed Test Co Ltd",
        newNameZh: null,
        actorId: USER_AMY_ID,
      });

      const sql = sqlForTests();
      const workItems = await sql`
        select case_type, corporate_change_request_id from work_items
        where corporate_change_request_id = ${created.id}
      `;
      expect(workItems).toHaveLength(1);
      expect(workItems[0].case_type).toBe("corporate_change_request");

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "marks a checklist item Verified and rejects an invalid status transition",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });
      const item = created.checklistItems[0];

      const updated = await repository.updateChecklistItemStatus({
        requestId: created.id,
        itemId: item.id,
        status: "Verified",
        note: null,
        actorId: USER_AMY_ID,
      });
      expect(updated.checklistItems.find((i) => i.id === item.id)!.status).toBe("Verified");

      await expect(
        repository.transitionStatus({
          requestId: created.id,
          toStatus: "Filed with Registrar",
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/Cannot transition/);

      const progressed = await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      expect(progressed.status).toBe("Documents pending");

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects updateChecklistItemStatus when the item does not belong to the request",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });

      await expect(
        repository.updateChecklistItemStatus({
          requestId: created.id,
          itemId: "00000000-0000-0000-0000-000000000000",
          status: "Verified",
          note: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/Checklist item not found/);

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "M11: cancelling through transitionStatus also cancels the SLA work item",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });
      const cancelled = await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Cancelled",
        actorId: USER_AMY_ID,
      });
      expect(cancelled.status).toBe("Cancelled");
      const workItems = await sqlForTests()`
        select status from work_items where corporate_change_request_id = ${created.id}
      `;
      expect(workItems.map((row) => row.status)).toEqual(["cancelled"]);
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "M11: refuses Completed through transitionStatus with a clear error, leaving the request Filed",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await advanceToFiled(repository, created.id);
      await expect(
        repository.transitionStatus({
          requestId: created.id,
          toStatus: "Completed",
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/completeRequest/);
      const [row] = await sqlForTests()`
        select status from corporate_change_requests where id = ${created.id}
      `;
      expect(row.status).toBe("Filed with Registrar");
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses to complete while a required document is unverified",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "77 Unverified Road, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await advanceToFiled(repository, created.id);
      await expect(
        repository.completeRequest({ requestId: created.id, actorId: USER_AMY_ID }),
      ).rejects.toThrow("尚有 3 項所需文件未核對，未能完成申請。");
      const [company] = await sqlForTests()`
        select registered_office from companies where id = ${companyId}
      `;
      expect(company.registered_office).not.toBe("77 Unverified Road, Hong Kong");
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses checklist edits once the request is Completed or Cancelled",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const cancelled = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await repository.cancelRequest({ requestId: cancelled.id, actorId: USER_AMY_ID });
      await expect(
        repository.updateChecklistItemStatus({
          requestId: cancelled.id,
          itemId: cancelled.checklistItems[0].id,
          status: "Verified",
          note: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/Completed or Cancelled/);

      const completed = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "99 Other Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await advanceToFiled(repository, completed.id);
      await completeVerified(repository, { requestId: completed.id, actorId: USER_AMY_ID });
      await expect(
        repository.updateChecklistItemStatus({
          requestId: completed.id,
          itemId: completed.checklistItems[0].id,
          status: "Missing",
          note: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/Completed or Cancelled/);
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "cancels a request and marks its linked work item cancelled",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });

      const cancelled = await repository.cancelRequest({
        requestId: created.id,
        actorId: USER_AMY_ID,
      });
      expect(cancelled.status).toBe("Cancelled");

      const sql = sqlForTests();
      const workItems = await sql`
        select status from work_items where corporate_change_request_id = ${created.id}
      `;
      expect(workItems[0].status).toBe("cancelled");

      await expect(
        repository.cancelRequest({ requestId: created.id, actorId: USER_AMY_ID }),
      ).rejects.toThrow(/Cannot transition/);

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing a name_change request updates the company's name and marks the work item completed",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "name_change",
        companyId,
        quotedFee: 3000,
        newNameEn: "Renamed Test Co Ltd",
        newNameZh: "新測試有限公司",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      const completed = await completeVerified(repository, {
        requestId: created.id,
        actorId: USER_AMY_ID,
      });
      expect(completed.status).toBe("Completed");
      expect(completed.completedAt).not.toBeNull();

      const sql = sqlForTests();
      const company = await sql`select company_name from companies where id = ${companyId}`;
      expect(company[0].company_name).toBe("Renamed Test Co Ltd");

      const workItems = await sql`
        select status from work_items where corporate_change_request_id = ${created.id}
      `;
      expect(workItems[0].status).toBe("completed");

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing an officer_change appoint request creates the new officer via the clients repository",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "officer_change",
        companyId,
        quotedFee: 1200,
        officerAction: "appoint",
        officerId: null,
        newOfficerType: "director",
        newOfficerName: "New Director",
        newOfficerIdentificationType: "hkid",
        newOfficerIdentificationNumber: "B7654321",
        newOfficerAddress: "5 Director Lane, Hong Kong",
        effectiveDate: "2026-09-01",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clients = createClientRepository(databaseUrl!);
      const detail = await clients.getClient(companyId);
      expect(
        detail!.officers.some((o) => o.name === "New Director" && o.cessationDate === null),
      ).toBe(true);
      await clients.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing an officer_change resign request marks the existing officer ceased",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      const detail = await clients.appointOfficer({
        companyId,
        officerType: "director",
        name: "Departing Director",
        identificationType: "hkid",
        identificationNumber: "C1234567",
        address: "1 Old Street, Hong Kong",
        appointmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const officer = detail.officers.find((o) => o.name === "Departing Director")!;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "officer_change",
        companyId,
        quotedFee: 1000,
        officerAction: "resign",
        officerId: officer.id,
        newOfficerType: null,
        newOfficerName: null,
        newOfficerIdentificationType: null,
        newOfficerIdentificationNumber: null,
        newOfficerAddress: null,
        effectiveDate: "2026-09-01",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clientsAfter = createClientRepository(databaseUrl!);
      const detailAfter = await clientsAfter.getClient(companyId);
      const resigned = detailAfter!.officers.find((o) => o.id === officer.id)!;
      expect(resigned.cessationDate).not.toBeNull();
      await clientsAfter.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing an officer_change detail_change request that only sets a new address leaves the officer's name unchanged",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      const detail = await clients.appointOfficer({
        companyId,
        officerType: "director",
        name: "Unchanged Name Director",
        identificationType: "hkid",
        identificationNumber: "D1234567",
        address: "1 Old Address, Hong Kong",
        appointmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const officer = detail.officers.find((o) => o.name === "Unchanged Name Director")!;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "officer_change",
        companyId,
        quotedFee: 1000,
        officerAction: "detail_change",
        officerId: officer.id,
        newOfficerType: null,
        newOfficerName: null,
        newOfficerIdentificationType: null,
        newOfficerIdentificationNumber: null,
        newOfficerAddress: "9 New Address, Hong Kong",
        effectiveDate: "2026-09-01",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clientsAfter = createClientRepository(databaseUrl!);
      const detailAfter = await clientsAfter.getClient(companyId);
      const updated = detailAfter!.officers.find((o) => o.id === officer.id)!;
      expect(updated.name).toBe("Unchanged Name Director");
      expect(updated.identificationNumber).toBe("D1234567");
      expect(updated.address).toBe("9 New Address, Hong Kong");
      await clientsAfter.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing a share_transfer to a new shareholder decrements the transferor and creates the transferee",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      const seeded = await clients.recordShareholding({
        companyId,
        shareholderName: "Original Holder",
        shareholderAddress: null,
        shareClass: "Ordinary",
        numberOfShares: 1000,
        allotmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const transferor = seeded.shareholdings.find((s) => s.shareholderName === "Original Holder")!;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "share_transfer",
        companyId,
        quotedFee: 2500,
        transferorShareholdingId: transferor.id,
        sharesTransferred: 400,
        consideration: 400000,
        stampDutyAmount: 800,
        transfereeShareholdingId: null,
        transfereeNewShareholderName: "New Holder",
        transfereeNewShareholderAddress: "9 Test Ave, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clientsAfter = createClientRepository(databaseUrl!);
      const detail = await clientsAfter.getClient(companyId);
      const originalAfter = detail!.shareholdings.find((s) => s.id === transferor.id)!;
      const newHolder = detail!.shareholdings.find((s) => s.shareholderName === "New Holder")!;
      expect(originalAfter.numberOfShares).toBe(600);
      expect(originalAfter.cessationDate).toBeNull();
      expect(newHolder.numberOfShares).toBe(400);
      await clientsAfter.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing a full share_transfer (all shares) sets the transferor's cessation date",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      const seeded = await clients.recordShareholding({
        companyId,
        shareholderName: "Full Seller",
        shareholderAddress: null,
        shareClass: "Ordinary",
        numberOfShares: 500,
        allotmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const transferor = seeded.shareholdings.find((s) => s.shareholderName === "Full Seller")!;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "share_transfer",
        companyId,
        quotedFee: 2500,
        transferorShareholdingId: transferor.id,
        sharesTransferred: 500,
        consideration: 500000,
        stampDutyAmount: 1000,
        transfereeShareholdingId: null,
        transfereeNewShareholderName: "Full Buyer",
        transfereeNewShareholderAddress: "10 Test Ave, Hong Kong",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });
      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clientsAfter = createClientRepository(databaseUrl!);
      const detail = await clientsAfter.getClient(companyId);
      const soldOut = detail!.shareholdings.find((s) => s.id === transferor.id)!;
      // The row keeps its historical share count (matching ceaseShareholding's pattern) rather
      // than being zeroed out — shareholdings.number_of_shares has a `> 0` check constraint.
      expect(soldOut.numberOfShares).toBe(500);
      expect(soldOut.cessationDate).not.toBeNull();
      await clientsAfter.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "completing a share_transfer to an existing shareholder credits that holding without creating a new one",
    async () => {
      const companyId = await seedTestCompany();
      const clients = createClientRepository(databaseUrl!);
      await clients.recordShareholding({
        companyId,
        shareholderName: "Existing Seller",
        shareholderAddress: null,
        shareClass: "Ordinary",
        numberOfShares: 1000,
        allotmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const seededTransferee = await clients.recordShareholding({
        companyId,
        shareholderName: "Existing Buyer",
        shareholderAddress: null,
        shareClass: "Ordinary",
        numberOfShares: 200,
        allotmentDate: "2020-01-01",
        actorId: USER_AMY_ID,
      });
      const transferor = seededTransferee.shareholdings.find(
        (s) => s.shareholderName === "Existing Seller",
      )!;
      const transferee = seededTransferee.shareholdings.find(
        (s) => s.shareholderName === "Existing Buyer",
      )!;
      const shareholdingCountBefore = seededTransferee.shareholdings.length;
      await clients.close();

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "share_transfer",
        companyId,
        quotedFee: 2500,
        transferorShareholdingId: transferor.id,
        sharesTransferred: 300,
        consideration: 300000,
        stampDutyAmount: 600,
        transfereeShareholdingId: transferee.id,
        transfereeNewShareholderName: null,
        transfereeNewShareholderAddress: null,
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Documents pending",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Ready to file",
        actorId: USER_AMY_ID,
      });
      await repository.transitionStatus({
        requestId: created.id,
        toStatus: "Filed with Registrar",
        actorId: USER_AMY_ID,
      });

      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const clientsAfter = createClientRepository(databaseUrl!);
      const detail = await clientsAfter.getClient(companyId);
      const transferorAfter = detail!.shareholdings.find((s) => s.id === transferor.id)!;
      const transfereeAfter = detail!.shareholdings.find((s) => s.id === transferee.id)!;
      expect(transferorAfter.numberOfShares).toBe(700);
      expect(transfereeAfter.numberOfShares).toBe(500);
      expect(detail!.shareholdings.length).toBe(shareholdingCountBefore);
      await clientsAfter.close();

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects a share_transfer whose transferor or transferee holding belongs to another company",
    async () => {
      const companyId = await seedTestCompany(1);
      const otherCompanyId = await seedTestCompany(2);
      const ownHolding = await seedHolding(companyId, "Own Holder", 1000);
      const foreignHolding = await seedHolding(otherCompanyId, "Foreign Holder", 1000);

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const base = {
        changeType: "share_transfer" as const,
        companyId,
        quotedFee: 2500,
        sharesTransferred: 100,
        consideration: 100000,
        stampDutyAmount: 200,
        actorId: USER_AMY_ID,
      };
      await expect(
        repository.createRequest({
          ...base,
          transferorShareholdingId: foreignHolding.id,
          transfereeShareholdingId: null,
          transfereeNewShareholderName: "New Holder",
          transfereeNewShareholderAddress: null,
        }),
      ).rejects.toThrow(/does not belong to this company/);
      await expect(
        repository.createRequest({
          ...base,
          transferorShareholdingId: ownHolding.id,
          transfereeShareholdingId: foreignHolding.id,
          transfereeNewShareholderName: null,
          transfereeNewShareholderAddress: null,
        }),
      ).rejects.toThrow(/does not belong to this company/);

      const sql = sqlForTests();
      const [foreignAfter] = await sql<{ number_of_shares: number }[]>`
        select number_of_shares from shareholdings where id = ${foreignHolding.id}`;
      expect(foreignAfter.number_of_shares).toBe(1000);
      const requests = await sql`
        select id from corporate_change_requests where company_id = ${companyId}`;
      expect(requests).toHaveLength(0);

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects a share_transfer from a ceased holding at create time",
    async () => {
      const companyId = await seedTestCompany();
      const holding = await seedHolding(companyId, "Former Holder", 300);
      await sqlForTests()`
        update shareholdings set cessation_date = '2024-01-01' where id = ${holding.id}`;

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      await expect(
        repository.createRequest({
          changeType: "share_transfer",
          companyId,
          quotedFee: 2500,
          transferorShareholdingId: holding.id,
          sharesTransferred: 300,
          consideration: 300000,
          stampDutyAmount: 600,
          transfereeShareholdingId: null,
          transfereeNewShareholderName: "Buyer",
          transfereeNewShareholderAddress: null,
          actorId: USER_AMY_ID,
        }),
      ).rejects.toThrow(/has ceased/);
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses to complete a second transfer of shares the transferor no longer holds",
    async () => {
      const companyId = await seedTestCompany();
      const holding = await seedHolding(companyId, "Double Seller", 100);

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const transferAll = (buyer: string) =>
        repository.createRequest({
          changeType: "share_transfer",
          companyId,
          quotedFee: 2500,
          transferorShareholdingId: holding.id,
          sharesTransferred: 100,
          consideration: 100000,
          stampDutyAmount: 200,
          transfereeShareholdingId: null,
          transfereeNewShareholderName: buyer,
          transfereeNewShareholderAddress: null,
          actorId: USER_AMY_ID,
        });
      const first = await transferAll("Buyer One");
      const second = await transferAll("Buyer Two");
      await advanceToFiled(repository, first.id);
      await advanceToFiled(repository, second.id);

      await completeVerified(repository, { requestId: first.id, actorId: USER_AMY_ID });
      await expect(
        completeVerified(repository, { requestId: second.id, actorId: USER_AMY_ID }),
      ).rejects.toThrow(/has ceased/);

      const sql = sqlForTests();
      const holders = await sql<{ shareholder_name: string; number_of_shares: number }[]>`
        select shareholder_name, number_of_shares from shareholdings
        where company_id = ${companyId} and cessation_date is null order by shareholder_name`;
      expect(holders).toEqual([{ shareholder_name: "Buyer One", number_of_shares: 100 }]);
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "gives a new transferee the transferor's share class",
    async () => {
      const companyId = await seedTestCompany();
      const holding = await seedHolding(companyId, "Preference Seller", 500, "Preference");

      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "share_transfer",
        companyId,
        quotedFee: 2500,
        transferorShareholdingId: holding.id,
        sharesTransferred: 200,
        consideration: 200000,
        stampDutyAmount: 400,
        transfereeShareholdingId: null,
        transfereeNewShareholderName: "Preference Buyer",
        transfereeNewShareholderAddress: null,
        actorId: USER_AMY_ID,
      });
      await advanceToFiled(repository, created.id);
      await completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID });

      const [buyer] = await sqlForTests()<{ share_class: string }[]>`
        select share_class from shareholdings
        where company_id = ${companyId} and shareholder_name = 'Preference Buyer'`;
      expect(buyer.share_class).toBe("Preference");
      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "rejects completing a request that has not reached Filed with Registrar",
    async () => {
      const companyId = await seedTestCompany();
      const repository = createCorporateChangeRequestRepository(databaseUrl!);
      const created = await repository.createRequest({
        changeType: "address_change",
        companyId,
        quotedFee: 2800,
        newRegisteredOffice: "88 New Road, Central, Hong Kong",
        actorId: USER_AMY_ID,
      });

      await expect(
        completeVerified(repository, { requestId: created.id, actorId: USER_AMY_ID }),
      ).rejects.toThrow(/must be Filed with Registrar/);

      await repository.close();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
