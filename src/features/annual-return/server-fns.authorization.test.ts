import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { WhatsAppRepository } from "@/features/whatsapp/repository";
import type { AnnualReturnRepository } from "./repository";
import type { AnnualReturnCase } from "./types";
import {
  addAnnualReturnCaseNoteForActor,
  assignAnnualReturnCaseOwnerForActor,
  createAnnualReturnCaseForActor,
  getAnnualReturnCaseForActor,
  getAnnualReturnDashboardMetricsForActor,
  listAnnualReturnCaseNotesForActor,
  listCompaniesEligibleForCaseForActor,
  queueAnnualReturnWhatsAppReminderMessageForActor,
  readAnnualReturnReminderCommandForActor,
  updateAnnualReturnChecklistItemForActor,
  updateAnnualReturnFilingProofForActor,
  updateAnnualReturnPaymentForActor,
  listAnnualReturnCasesForActor,
  updateAnnualReturnStatusForActor,
} from "./server-fns";

const caseId = "91000000-0000-4000-8000-000000000001";
const reminderCommandUuid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ownerId = "20000000-0000-4000-8000-000000000002";
const itemId = "30000000-0000-4000-8000-000000000003";
const documentId = "40000000-0000-4000-8000-000000000004";

const clientActor: AuthenticatedActor = {
  authUserId: "client-auth",
  userId: null,
  role: "Client",
  teamId: null,
  active: true,
};

describe("production annual return command authorization", () => {
  it("rejects clients before every reachable repository command", async () => {
    const repository = {
      assignOwner: vi.fn(),
      updateStatus: vi.fn(),
      stepBackStatus: vi.fn(),
      getCase: vi.fn(),
      updateChecklistItem: vi.fn(),
      updatePayment: vi.fn(),
      addNote: vi.fn(),
      updateFilingProof: vi.fn(),
    } as unknown as AnnualReturnRepository;
    const whatsAppRepository = {} as WhatsAppRepository;

    const calls = [
      () => assignAnnualReturnCaseOwnerForActor(clientActor, { caseId, ownerId }, { repository }),
      () =>
        updateAnnualReturnStatusForActor(
          clientActor,
          { caseId, nextStatus: "Ready to file" },
          { repository },
        ),
      () =>
        updateAnnualReturnChecklistItemForActor(
          clientActor,
          {
            caseId,
            itemId,
            status: "Verified",
            documentId,
          },
          { repository },
        ),
      () =>
        updateAnnualReturnPaymentForActor(
          clientActor,
          {
            caseId,
            status: "Payment received",
            paymentProofDocumentId: documentId,
          },
          { repository },
        ),
      () =>
        addAnnualReturnCaseNoteForActor(
          clientActor,
          { caseId, body: "Staff-only note." },
          { repository },
        ),
      () =>
        queueAnnualReturnWhatsAppReminderMessageForActor(
          clientActor,
          {
            caseId,
            recipientName: "Ada Chan",
            recipientPhone: "+85291234567",
            commandUuid: reminderCommandUuid,
          },
          { annualReturnRepository: repository, whatsAppRepository },
        ),
      () =>
        updateAnnualReturnFilingProofForActor(
          clientActor,
          {
            caseId,
            filingReference: "NAR1-2026-001",
            confirmationDocumentId: documentId,
          },
          { repository },
        ),
      () =>
        readAnnualReturnReminderCommandForActor(
          clientActor,
          { caseId, commandUuid: reminderCommandUuid },
          { annualReturnRepository: repository },
        ),
    ];

    for (const call of calls) {
      await expect(call()).rejects.toThrow(/staff access is required/i);
    }

    expect(repository.assignOwner).not.toHaveBeenCalled();
    expect(repository.getCase).not.toHaveBeenCalled();
    expect(repository.updateStatus).not.toHaveBeenCalled();
    expect(repository.updateChecklistItem).not.toHaveBeenCalled();
    expect(repository.updatePayment).not.toHaveBeenCalled();
    expect(repository.addNote).not.toHaveBeenCalled();
    expect(repository.updateFilingProof).not.toHaveBeenCalled();
  });
});

// listAnnualReturnCases applied no scoping: any authenticated staff member could
// list every case in the firm, and a Staff user's board would be full of rows
// whose detail screens reject every action.
describe("production annual return list scoping", () => {
  const staffActor: AuthenticatedActor = {
    authUserId: "staff-auth",
    userId: "20000000-0000-4000-8000-000000000009",
    role: "Staff",
    teamId: "10000000-0000-4000-8000-000000000001",
    active: true,
  };

  function repositoryFor(listCases = vi.fn(async () => [])) {
    return {
      listCases,
      repository: { listCases } as unknown as Pick<AnnualReturnRepository, "listCases">,
    };
  }

  it("narrows the list to what the acting staff member may act on", async () => {
    const { listCases, repository } = repositoryFor();

    await listAnnualReturnCasesForActor(staffActor, {}, { repository });

    expect(listCases).toHaveBeenCalledWith({
      teamId: staffActor.teamId,
      visibleToUserId: staffActor.userId,
      includeFixtures: false,
    });
  });

  it("does not let a client-supplied filter widen the actor's scope", async () => {
    const { listCases, repository } = repositoryFor();

    await listAnnualReturnCasesForActor(
      staffActor,
      { teamId: "10000000-0000-4000-8000-000000000002" },
      { repository },
    );

    expect(listCases).toHaveBeenCalledWith({
      teamId: staffActor.teamId,
      visibleToUserId: staffActor.userId,
      includeFixtures: false,
    });
  });

  it("keeps a caller's own filters when they do not clash with the scope", async () => {
    const { listCases, repository } = repositoryFor();

    await listAnnualReturnCasesForActor(staffActor, { status: "Filed", limit: 50 }, { repository });

    expect(listCases).toHaveBeenCalledWith({
      status: "Filed",
      limit: 50,
      teamId: staffActor.teamId,
      visibleToUserId: staffActor.userId,
      includeFixtures: false,
    });
  });

  it("does not narrow an admin", async () => {
    const { listCases, repository } = repositoryFor();

    await listAnnualReturnCasesForActor(
      { authUserId: "admin-auth", userId: "admin-1", role: "Admin", teamId: null, active: true },
      { status: "Upcoming" },
      { repository },
    );

    expect(listCases).toHaveBeenCalledWith({ status: "Upcoming", includeFixtures: false });
  });

  it("refuses a client", async () => {
    const { repository } = repositoryFor();

    await expect(listAnnualReturnCasesForActor(clientActor, {}, { repository })).rejects.toThrow(
      "Forbidden: staff access is required.",
    );
  });

  describe("getAnnualReturnDashboardMetricsForActor", () => {
    function repositoryFor(
      dashboardMetrics = vi.fn(async () => ({
        dueIn7: 0,
        dueIn30: 0,
        overdue: 0,
        highRisk: 0,
        missingDocuments: 0,
        paymentPending: 0,
        assignedToMe: 0,
      })),
    ) {
      return {
        dashboardMetrics,
        repository: { dashboardMetrics } as unknown as Pick<
          AnnualReturnRepository,
          "dashboardMetrics"
        >,
      };
    }

    it("scopes a staff actor's tiles to their own team", async () => {
      const { dashboardMetrics, repository } = repositoryFor();

      await getAnnualReturnDashboardMetricsForActor(staffActor, { repository });

      expect(dashboardMetrics).toHaveBeenCalledWith(expect.any(String), staffActor.userId, {
        teamId: staffActor.teamId,
        visibleToUserId: staffActor.userId,
      });
    });

    it("does not scope an admin's tiles", async () => {
      const { dashboardMetrics, repository } = repositoryFor();
      const admin: AuthenticatedActor = {
        authUserId: "admin-auth",
        userId: "20000000-0000-0000-0000-000000000005",
        role: "Admin",
        teamId: null,
        active: true,
      };

      await getAnnualReturnDashboardMetricsForActor(admin, { repository });

      expect(dashboardMetrics).toHaveBeenCalledWith(expect.any(String), admin.userId, {});
    });

    it("refuses a client", async () => {
      const { repository } = repositoryFor();

      await expect(
        getAnnualReturnDashboardMetricsForActor(clientActor, { repository }),
      ).rejects.toThrow("Forbidden: staff access is required.");
    });
  });
});

/**
 * The board read has always been scoped, but the detail reads behind it were not:
 * getAnnualReturnCase, listAnnualReturnCaseNotes and buildAnnualReturnReminderDraft
 * were staff-only and nothing more. A Staff actor who could not see another team's
 * cases on the board could still read any of them in full by passing the case id.
 */
describe("production annual return detail scoping", () => {
  const teamId = "10000000-0000-4000-8000-000000000001";
  const otherTeamId = "10000000-0000-4000-8000-000000000002";

  const staffActor: AuthenticatedActor = {
    authUserId: "staff-auth",
    userId: "20000000-0000-4000-8000-000000000009",
    role: "Staff",
    teamId,
    active: true,
  };

  function caseRecord(overrides: Record<string, unknown> = {}) {
    return {
      id: caseId,
      companyTeamId: teamId,
      ownerId: staffActor.userId,
      reviewerId: null,
      companyName: "Harbour Holdings Limited",
      ...overrides,
    };
  }

  function repositoryFor(case_: unknown) {
    const getCase = vi.fn(async () => case_);
    const listNotes = vi.fn(async () => [{ id: "note-1" }]);
    return {
      getCase,
      listNotes,
      repository: { getCase, listNotes } as unknown as Pick<
        AnnualReturnRepository,
        "getCase" | "listNotes"
      >,
    };
  }

  it("returns a case the actor owns", async () => {
    const { repository } = repositoryFor(caseRecord());

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toMatchObject({ id: caseId });
  });

  it("hides a case owned by someone else on another team", async () => {
    const { repository } = repositoryFor(
      caseRecord({ companyTeamId: otherTeamId, ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toBeNull();
  });

  it("hides a same-team case the actor neither owns nor reviews", async () => {
    const { repository } = repositoryFor(
      caseRecord({ ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toBeNull();
  });

  it("shows a same-team case the actor reviews", async () => {
    const { repository } = repositoryFor(
      caseRecord({
        ownerId: "20000000-0000-4000-8000-00000000000a",
        reviewerId: staffActor.userId,
      }),
    );

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toMatchObject({ id: caseId });
  });

  it("shows any case in the team to that team's manager", async () => {
    const { repository } = repositoryFor(
      caseRecord({ ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      getAnnualReturnCaseForActor(
        { ...staffActor, role: "Manager" },
        { id: caseId },
        { repository },
      ),
    ).resolves.toMatchObject({ id: caseId });
  });

  it("does not narrow an admin", async () => {
    const { repository } = repositoryFor(
      caseRecord({ companyTeamId: otherTeamId, ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      getAnnualReturnCaseForActor(
        { authUserId: "admin-auth", userId: "admin-1", role: "Admin", teamId: null, active: true },
        { id: caseId },
        { repository },
      ),
    ).resolves.toMatchObject({ id: caseId });
  });

  it("refuses a client actor", async () => {
    const { repository } = repositoryFor(caseRecord());

    await expect(
      getAnnualReturnCaseForActor(clientActor, { id: caseId }, { repository }),
    ).rejects.toThrow(/^Forbidden:/);
  });

  /**
   * The board narrows by team AND owner/reviewer, but getAnnualReturnActionPermission
   * lets an owner or reviewer act on a case whatever team it sits in. Deriving
   * visibility from the board scope alone left a case an actor could mutate but
   * could not open — assignOwner across teams is all it takes to create one.
   */
  it("shows a case the actor owns even when it belongs to another team", async () => {
    const { repository } = repositoryFor(caseRecord({ companyTeamId: otherTeamId }));

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toMatchObject({ id: caseId });
  });

  it("shows a case the actor reviews even when it belongs to another team", async () => {
    const { repository } = repositoryFor(
      caseRecord({
        companyTeamId: otherTeamId,
        ownerId: "20000000-0000-4000-8000-00000000000a",
        reviewerId: staffActor.userId,
      }),
    );

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toMatchObject({ id: caseId });
  });

  // The widening is exactly "may act on it", nothing looser.
  it("still hides another team's case the actor neither owns nor reviews", async () => {
    const { repository } = repositoryFor(
      caseRecord({ companyTeamId: otherTeamId, ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      getAnnualReturnCaseForActor(staffActor, { id: caseId }, { repository }),
    ).resolves.toBeNull();
  });

  it("refuses notes on a case outside the actor's scope", async () => {
    const { repository, listNotes } = repositoryFor(
      caseRecord({ companyTeamId: otherTeamId, ownerId: "20000000-0000-4000-8000-00000000000a" }),
    );

    await expect(
      listAnnualReturnCaseNotesForActor(staffActor, { caseId }, { repository }),
    ).rejects.toThrow(/^Forbidden:/);
    expect(listNotes).not.toHaveBeenCalled();
  });

  it("returns notes on a case the actor owns", async () => {
    const { repository, listNotes } = repositoryFor(caseRecord());

    await expect(
      listAnnualReturnCaseNotesForActor(staffActor, { caseId }, { repository }),
    ).resolves.toEqual([{ id: "note-1" }]);
    expect(listNotes).toHaveBeenCalledWith(caseId);
  });
});

describe("createAnnualReturnCaseForActor / listCompaniesEligibleForCaseForActor", () => {
  const staffActor: AuthenticatedActor = {
    authUserId: "staff-auth",
    userId: "20000000-0000-0000-0000-000000000005",
    role: "Staff",
    teamId: "10000000-0000-0000-0000-000000000001",
    active: true,
  };

  it("rejects a Client actor from creating a case", async () => {
    const createCase = vi.fn();
    const dependencies = { repository: { createCase } as unknown as AnnualReturnRepository };

    await expect(
      createAnnualReturnCaseForActor(
        clientActor,
        {
          companyId: "90000000-0000-0000-0000-000000000001",
          templateId: "95000000-0000-0000-0000-000000000001",
          ownerId: "20000000-0000-0000-0000-000000000001",
          invoiceNumber: "INV-1",
          feeAmount: 2800,
        },
        dependencies,
      ),
    ).rejects.toThrow(/staff access is required/i);
    expect(createCase).not.toHaveBeenCalled();
  });

  it("passes validated data and the resolved actorId through to the repository", async () => {
    const createCase = vi.fn(async (input: unknown) => input);
    const dependencies = { repository: { createCase } as unknown as AnnualReturnRepository };

    await createAnnualReturnCaseForActor(
      staffActor,
      {
        companyId: "90000000-0000-0000-0000-000000000001",
        templateId: "95000000-0000-0000-0000-000000000001",
        ownerId: "20000000-0000-0000-0000-000000000001",
        invoiceNumber: "INV-1",
        feeAmount: 2800,
      },
      dependencies,
    );

    expect(createCase).toHaveBeenCalledWith({
      companyId: "90000000-0000-0000-0000-000000000001",
      templateId: "95000000-0000-0000-0000-000000000001",
      ownerId: "20000000-0000-0000-0000-000000000001",
      invoiceNumber: "INV-1",
      feeAmount: 2800,
      actorId: staffActor.userId,
    });
  });

  it("rejects a Client actor from listing eligible companies", async () => {
    const listCompaniesEligibleForCase = vi.fn();
    const dependencies = {
      repository: { listCompaniesEligibleForCase } as unknown as AnnualReturnRepository,
    };

    await expect(
      listCompaniesEligibleForCaseForActor(clientActor, {}, dependencies),
    ).rejects.toThrow(/staff access is required/i);
    expect(listCompaniesEligibleForCase).not.toHaveBeenCalled();
  });

  it("lets a staff actor list eligible companies", async () => {
    const listCompaniesEligibleForCase = vi.fn(async () => []);
    const dependencies = {
      repository: { listCompaniesEligibleForCase } as unknown as AnnualReturnRepository,
    };

    await listCompaniesEligibleForCaseForActor(staffActor, {}, dependencies);

    expect(listCompaniesEligibleForCase).toHaveBeenCalledOnce();
    expect(listCompaniesEligibleForCase).toHaveBeenCalledWith({
      includeFixtures: false,
      teamId: staffActor.teamId,
    });
  });

  it("scopes eligible companies to the actor's own team for non-Admin actors", async () => {
    const ownTeamCompany = {
      id: "90000000-0000-0000-0000-000000000001",
      companyName: "Own Team Ltd",
      crNumber: "CR-OWN",
      annualReturnBasisDate: "2026-07-01",
      assignedOwnerId: "20000000-0000-0000-0000-000000000001",
      assignedTeamId: staffActor.teamId!,
      assignedTeamName: "Own Team",
    };
    const otherTeamCompany = {
      ...ownTeamCompany,
      id: "90000000-0000-0000-0000-000000000002",
      companyName: "Other Team Ltd",
      assignedTeamId: "10000000-0000-0000-0000-000000000099",
      assignedTeamName: "Other Team",
    };
    const listCompaniesEligibleForCase = vi.fn(async () => [ownTeamCompany, otherTeamCompany]);
    const dependencies = {
      repository: { listCompaniesEligibleForCase } as unknown as AnnualReturnRepository,
    };

    const result = await listCompaniesEligibleForCaseForActor(staffActor, {}, dependencies);

    expect(result).toEqual([ownTeamCompany]);
  });

  it("does not scope eligible companies for an Admin actor", async () => {
    const adminActor: AuthenticatedActor = {
      authUserId: "admin-auth",
      userId: "20000000-0000-0000-0000-000000000006",
      role: "Admin",
      teamId: null,
      active: true,
    };
    const ownTeamCompany = {
      id: "90000000-0000-0000-0000-000000000001",
      companyName: "Own Team Ltd",
      crNumber: "CR-OWN",
      annualReturnBasisDate: "2026-07-01",
      assignedOwnerId: "20000000-0000-0000-0000-000000000001",
      assignedTeamId: "10000000-0000-0000-0000-000000000001",
      assignedTeamName: "Own Team",
    };
    const otherTeamCompany = {
      ...ownTeamCompany,
      id: "90000000-0000-0000-0000-000000000002",
      companyName: "Other Team Ltd",
      assignedTeamId: "10000000-0000-0000-0000-000000000099",
      assignedTeamName: "Other Team",
    };
    const listCompaniesEligibleForCase = vi.fn(async () => [ownTeamCompany, otherTeamCompany]);
    const dependencies = {
      repository: { listCompaniesEligibleForCase } as unknown as AnnualReturnRepository,
    };

    const result = await listCompaniesEligibleForCaseForActor(adminActor, {}, dependencies);

    expect(result).toEqual([ownTeamCompany, otherTeamCompany]);
  });

  it("permits fixture picker diagnostics only for an active Admin", async () => {
    const listCompaniesEligibleForCase = vi.fn(async () => []);
    const dependencies = {
      repository: { listCompaniesEligibleForCase } as unknown as AnnualReturnRepository,
    };
    await expect(
      listCompaniesEligibleForCaseForActor(staffActor, { includeFixtures: true }, dependencies),
    ).rejects.toThrow(/only Admin/);
    expect(listCompaniesEligibleForCase).not.toHaveBeenCalled();
    await listCompaniesEligibleForCaseForActor(
      { ...staffActor, role: "Admin" },
      { includeFixtures: true },
      dependencies,
    );
    expect(listCompaniesEligibleForCase).toHaveBeenLastCalledWith({ includeFixtures: true });
  });
});

/**
 * The recipient of a manual reminder was whatever phone number the caller typed:
 * `z.string().min(3)` and nothing else. The message body carries the client's
 * company name and their statutory filing due date, so any staff member could
 * send one client's confidential deadline to an arbitrary number -- a typo is
 * enough, and it is the client's data that leaves the firm.
 *
 * The recipient must therefore be a contact the firm already holds FOR THAT
 * CASE'S COMPANY. A contactId would be the cleaner shape, but the only caller
 * (production-case-detail.tsx) collects a free-text number, so the number is
 * matched against the company's contacts instead of changing the signature and
 * the UI in the same change.
 */
describe("a manual reminder may only reach the case company's own contacts", () => {
  const staffActor: AuthenticatedActor = {
    authUserId: "staff-auth",
    userId: "20000000-0000-4000-8000-000000000009",
    role: "Staff",
    teamId: "10000000-0000-4000-8000-000000000001",
    active: true,
  };
  const companyId = "90000000-0000-4000-8000-000000000001";

  function dependenciesFor(contactPhones: string[]) {
    const listCompanyContactPhones = vi.fn(async () => contactPhones);
    const recordReminder = vi.fn(async () => ({ id: caseId, remindersSent: 1 }));
    const queueOutboundTemplateMessage = vi.fn(
      async (_input: { idempotencyKey?: string; toPhone?: string }) => ({
        id: "msg-1",
        status: "queued" as const,
      }),
    );
    return {
      listCompanyContactPhones,
      queueOutboundTemplateMessage,
      dependencies: {
        annualReturnRepository: {
          getCase: vi.fn(async () => ({
            id: caseId,
            companyId,
            companyName: "Harbour Holdings Limited",
            filingDueDate: "2026-10-31",
            remindersSent: 0,
            currentStatus: "Upcoming",
            checklist: [],
          })),
          listCompanyContactPhones,
          recordReminder,
        } as unknown as AnnualReturnRepository,
        whatsAppRepository: {
          queueOutboundTemplateMessage,
        } as unknown as WhatsAppRepository,
      },
    };
  }

  it("refuses a number that belongs to no contact of that company", async () => {
    const { dependencies, queueOutboundTemplateMessage } = dependenciesFor(["+85291234567"]);

    await expect(
      queueAnnualReturnWhatsAppReminderMessageForActor(
        staffActor,
        {
          caseId,
          recipientName: "Ada Chan",
          recipientPhone: "+85299999999",
          commandUuid: reminderCommandUuid,
        },
        dependencies,
      ),
    ).rejects.toThrow(/^Forbidden:/);
    expect(queueOutboundTemplateMessage).not.toHaveBeenCalled();
  });

  // Same human, same number, typed the way a person types it. Comparing the raw
  // strings would reject every real reminder, which is a guard nobody keeps.
  it("accepts the company's own contact however the number is formatted", async () => {
    const { dependencies, queueOutboundTemplateMessage } = dependenciesFor(["+852 9123 4567"]);

    await queueAnnualReturnWhatsAppReminderMessageForActor(
      staffActor,
      {
        caseId,
        recipientName: "Ada Chan",
        recipientPhone: "+85291234567",
        commandUuid: reminderCommandUuid,
      },
      dependencies,
    );

    expect(queueOutboundTemplateMessage).toHaveBeenCalledOnce();
    expect(queueOutboundTemplateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `annual-return-reminder:${caseId}:${reminderCommandUuid}`,
        toPhone: "+85291234567",
      }),
    );
    expect(queueOutboundTemplateMessage.mock.calls[0][0].idempotencyKey).not.toContain("852");
  });

  it("refuses when the company has no contacts at all", async () => {
    const { dependencies, queueOutboundTemplateMessage } = dependenciesFor([]);

    await expect(
      queueAnnualReturnWhatsAppReminderMessageForActor(
        staffActor,
        {
          caseId,
          recipientName: "Ada Chan",
          recipientPhone: "+85291234567",
          commandUuid: reminderCommandUuid,
        },
        dependencies,
      ),
    ).rejects.toThrow(/^Forbidden:/);
    expect(queueOutboundTemplateMessage).not.toHaveBeenCalled();
  });
});

/**
 * The receipt GET used the writable-case mutation guard. A case that locks
 * after the command commits then refused the read, so staff could not see
 * whether that command had queued. The read checks active staff identity and
 * current case visibility, then the exact outbox key. It does not take the
 * writable-case guard. The queue POST keeps its own write guards.
 */
describe("reminder command receipt read after a case lock", () => {
  const teamId = "10000000-0000-4000-8000-000000000001";
  const otherTeamId = "10000000-0000-4000-8000-000000000002";
  const otherOwnerId = "20000000-0000-4000-8000-00000000000a";
  const staffActor: AuthenticatedActor = {
    authUserId: "staff-auth",
    userId: "20000000-0000-4000-8000-000000000009",
    role: "Staff",
    teamId,
    active: true,
  };

  function caseRecord(overrides: Partial<AnnualReturnCase> = {}): AnnualReturnCase {
    return {
      id: caseId,
      companyId: "90000000-0000-4000-8000-000000000001",
      companyTeamId: teamId,
      companyName: "Harbour Holdings Limited",
      returnYear: 2026,
      madeUpDate: "2026-08-01",
      filingDueDate: "2026-10-31",
      currentStatus: "Upcoming",
      riskLevel: "green",
      ownerId: staffActor.userId!,
      ownerName: "Ada Chan",
      reviewerId: null,
      reviewerName: null,
      remindersSent: 1,
      filingReference: null,
      confirmationDocumentId: null,
      lockedAt: null,
      completedAt: null,
      checklist: [],
      payment: null,
      ...overrides,
    };
  }

  function repositoryFor(case_: AnnualReturnCase | null) {
    const getCase = vi.fn(async () => case_);
    const readManualReminderOutbox = vi.fn(async () => ({
      status: "sent",
      payload: { whatsappMessageId: "msg-1", toPhone: "+85291234567", body: "secret deadline" },
      lastErrorCode: null,
      dispatchStartedAttempt: null,
      redactedAt: null,
    }));
    const assertCanMutateCase = vi.fn(async () => {
      throw new Error("Completed annual return cases are locked.");
    });
    const annualReturnRepository = {
      getCase,
      readManualReminderOutbox,
      assertCanMutateCase,
    } as unknown as Pick<
      AnnualReturnRepository,
      "getCase" | "readManualReminderOutbox" | "assertCanMutateCase"
    >;
    return { getCase, readManualReminderOutbox, assertCanMutateCase, annualReturnRepository };
  }

  function read(actor: AuthenticatedActor, repository: ReturnType<typeof repositoryFor>) {
    return readAnnualReturnReminderCommandForActor(
      actor,
      { caseId, commandUuid: reminderCommandUuid },
      { annualReturnRepository: repository.annualReturnRepository },
    );
  }

  it("returns the closed receipt for a visible completed or locked case without the writable guard", async () => {
    const shapes: Partial<AnnualReturnCase>[] = [
      {
        currentStatus: "Completed",
        lockedAt: "2026-10-27T00:00:00.000Z",
        completedAt: "2026-10-27T00:00:00.000Z",
      },
      { currentStatus: "Filed", lockedAt: "2026-10-27T00:00:00.000Z" },
      { completedAt: "2026-10-27T00:00:00.000Z" },
      {},
    ];

    for (const shape of shapes) {
      const repository = repositoryFor(caseRecord(shape));
      await expect(read(staffActor, repository)).resolves.toEqual({
        state: "sent",
        messageId: "msg-1",
      });
      expect(repository.getCase).toHaveBeenCalledWith(caseId);
      expect(repository.readManualReminderOutbox).toHaveBeenCalledWith({
        caseId,
        commandUuid: reminderCommandUuid,
      });
      expect(JSON.stringify(await read(staffActor, repository))).not.toMatch(/852|secret/);
      expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
    }
  });

  it("reads a receipt for an existing GUID case accepted by the reminder queue", async () => {
    const existingCaseId = "40000000-0000-0000-0000-000000000001";
    const repository = repositoryFor(caseRecord({ id: existingCaseId }));

    await expect(
      readAnnualReturnReminderCommandForActor(
        staffActor,
        { caseId: existingCaseId, commandUuid: reminderCommandUuid },
        { annualReturnRepository: repository.annualReturnRepository },
      ),
    ).resolves.toEqual({ state: "sent", messageId: "msg-1" });
    expect(repository.readManualReminderOutbox).toHaveBeenCalledWith({
      caseId: existingCaseId,
      commandUuid: reminderCommandUuid,
    });
  });

  it("refuses a case the actor cannot see and does not read the outbox", async () => {
    const hidden = [
      caseRecord({
        companyTeamId: otherTeamId,
        ownerId: otherOwnerId,
        currentStatus: "Completed",
        lockedAt: "2026-10-27T00:00:00.000Z",
        completedAt: "2026-10-27T00:00:00.000Z",
      }),
      caseRecord({ ownerId: otherOwnerId }),
    ];

    for (const case_ of hidden) {
      const repository = repositoryFor(case_);
      await expect(read(staffActor, repository)).rejects.toThrow(
        "Forbidden: this annual return case is outside your scope.",
      );
      expect(repository.getCase).toHaveBeenCalledWith(caseId);
      expect(repository.readManualReminderOutbox).not.toHaveBeenCalled();
      expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
    }
  });

  it("refuses a missing case and does not read the outbox", async () => {
    const repository = repositoryFor(null);
    await expect(read(staffActor, repository)).rejects.toThrow("Annual return case not found.");
    expect(repository.getCase).toHaveBeenCalledWith(caseId);
    expect(repository.readManualReminderOutbox).not.toHaveBeenCalled();
    expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
  });

  it("refuses an inactive staff actor before reading the case or the outbox", async () => {
    const repository = repositoryFor(caseRecord());
    await expect(read({ ...staffActor, active: false }, repository)).rejects.toThrow(
      "Forbidden: staff account is inactive.",
    );
    expect(repository.getCase).not.toHaveBeenCalled();
    expect(repository.readManualReminderOutbox).not.toHaveBeenCalled();
    expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
  });

  it("refuses a client before reading the case or the outbox", async () => {
    const repository = repositoryFor(caseRecord());
    await expect(read(clientActor, repository)).rejects.toThrow(
      "Forbidden: staff access is required.",
    );
    expect(repository.getCase).not.toHaveBeenCalled();
    expect(repository.readManualReminderOutbox).not.toHaveBeenCalled();
    expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
  });

  it("refuses a staff actor with no database identity before reading the case or the outbox", async () => {
    const repository = repositoryFor(caseRecord());
    await expect(read({ ...staffActor, userId: null }, repository)).rejects.toThrow(
      "Forbidden: staff access is required.",
    );
    expect(repository.getCase).not.toHaveBeenCalled();
    expect(repository.readManualReminderOutbox).not.toHaveBeenCalled();
    expect(repository.assertCanMutateCase).not.toHaveBeenCalled();
  });
});
