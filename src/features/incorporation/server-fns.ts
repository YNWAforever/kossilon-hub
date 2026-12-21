import {
  BR_NUMBER_MESSAGE,
  CR_NUMBER_MESSAGE,
  isValidBrNumber,
  isValidCrNumber,
  normalizeBrNumber,
  normalizeCrNumber,
} from "@/features/clients/identifiers";
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  assertIncorporationCaseCreatable,
  assertIncorporationCaseWritable,
  incorporationReadScope,
} from "./authorization";
import {
  getIncorporationCaseForActor,
  listIncorporationCasesForActor,
  listIncorporationCasePageForActor,
} from "./read";
import { caseListQuerySchema } from "./case-list-query";
import type { IncorporationRepository } from "./repository";
import { INCORPORATION_STATUSES } from "./types";
import { calendarDateSchema } from "@/lib/calendar-date";

const loadDefaultIncorporationContext = createServerOnlyFn(async () => {
  const [{ getRequest }, { requireStaffActor }, { createIncorporationRepository }] =
    await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
      import("./repository"),
    ]);
  return { getRequest, requireStaffActor, createIncorporationRepository };
});

async function getCurrentIncorporationActor(): Promise<AuthenticatedActor & { userId: string }> {
  const { getRequest, requireStaffActor } = await loadDefaultIncorporationContext();
  const actor = await requireStaffActor(getRequest());

  if (!actor.userId) {
    throw new Error("Forbidden: a staff database identity is required.");
  }

  return { ...actor, userId: actor.userId };
}

async function requireWritableCase(
  repository: IncorporationRepository,
  caseId: string,
): Promise<string> {
  const actor = await getCurrentIncorporationActor();
  const teamId = await repository.getCaseTeamId(caseId);

  if (!teamId) {
    throw new Error("Incorporation case not found.");
  }

  assertIncorporationCaseWritable(actor, { teamId });
  return actor.userId;
}

async function withIncorporationRepository<T>(
  handler: (repository: IncorporationRepository) => Promise<T>,
): Promise<T> {
  const { createIncorporationRepository } = await loadDefaultIncorporationContext();
  const repository = createIncorporationRepository();

  try {
    return await handler(repository);
  } finally {
    await repository.close();
  }
}

/** Trimmed; whitespace-only is not a value. */
const requiredText = (message: string) => z.string().trim().min(1, message);

export const createIncorporationCaseSchema = z.object({
  proposedCompanyNameEn: requiredText("請輸入擬用英文公司名稱。"),
  proposedCompanyNameZh: z
    .string()
    .trim()
    .nullable()
    .transform((value) => value || null),
  proposedRegisteredOffice: requiredText("請輸入擬用註冊辦事處地址。"),
  proposedCompanySecretary: requiredText("請輸入擬任公司秘書。"),
  registeredCapital: z.number().int().positive(),
  businessNature: requiredText("請輸入業務性質。"),
  ownerId: z.string().guid(),
  teamId: z.string().guid(),
  // A real calendar date: 2025-02-31 used to reach Postgres and return a 500.
  targetCompletionDate: calendarDateSchema,
});
type CreateIncorporationCaseData = z.infer<typeof createIncorporationCaseSchema>;

/**
 * Test seam for createIncorporationCase. The case owner must be an active
 * staff member of the case's team (an Admin is not team-scoped): the owner was
 * previously taken as given, so a case could be owned by someone the team's
 * queue and permissions never reach.
 */
export async function createIncorporationCaseForActor(
  actor: AuthenticatedActor,
  data: CreateIncorporationCaseData,
  repository: Pick<IncorporationRepository, "getOwnerAssignment" | "createCase">,
) {
  if (!actor.userId) throw new Error("Forbidden: a staff database identity is required.");
  assertIncorporationCaseCreatable(actor, { teamId: data.teamId });
  const owner = await repository.getOwnerAssignment(data.ownerId);
  if (!owner) throw new Error("負責人不存在或已停用，請重新選擇負責人。");
  if (owner.role !== "Admin" && owner.teamId !== data.teamId)
    throw new Error("負責人不屬於所選團隊，請重新選擇負責人或團隊。");
  return repository.createCase({ ...data, actorId: actor.userId });
}

const updateChecklistItemSchema = z.object({
  caseId: z.string().guid(),
  itemId: z.string().guid(),
  status: z.enum(["Missing", "Received", "Verified", "Rejected"]),
  note: z.string().nullable(),
});

const updateCaseStatusSchema = z.object({
  caseId: z.string().guid(),
  status: z.enum(INCORPORATION_STATUSES),
});

export const completeIncorporationCaseSchema = z.object({
  caseId: z.string().guid(),
  crNumber: z.string().transform(normalizeCrNumber).refine(isValidCrNumber, CR_NUMBER_MESSAGE),
  brNumber: z.string().transform(normalizeBrNumber).refine(isValidBrNumber, BR_NUMBER_MESSAGE),
  incorporationDate: calendarDateSchema,
});

const listCasesSchema = z
  .object({
    teamId: z.string().guid().optional(),
    ownerId: z.string().guid().optional(),
    q: z.string().trim().max(200).optional(),
    limit: z.number().int().min(1).max(500).optional(),
    offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict()
  .optional();

export const listIncorporationCases = createServerFn({ method: "GET" })
  .validator(listCasesSchema)
  .handler(async ({ data }) => {
    const { getRequest, requireStaffActor } = await loadDefaultIncorporationContext();
    const actor = await requireStaffActor(getRequest());
    incorporationReadScope(actor, data?.teamId);
    return withIncorporationRepository((repository) =>
      listIncorporationCasesForActor(actor, data ?? {}, { repository }),
    );
  });

export const listIncorporationCasePage = createServerFn({ method: "GET" })
  .validator(caseListQuerySchema)
  .handler(async ({ data }) => {
    const { getRequest, requireStaffActor } = await loadDefaultIncorporationContext();
    const actor = await requireStaffActor(getRequest());
    incorporationReadScope(actor, data.teamId);
    return withIncorporationRepository((repository) =>
      listIncorporationCasePageForActor(actor, data, { repository }),
    );
  });

export const getIncorporationCase = createServerFn({ method: "GET" })
  .validator(z.object({ id: z.string().guid() }))
  .handler(async ({ data }) => {
    const { getRequest, requireStaffActor } = await loadDefaultIncorporationContext();
    const actor = await requireStaffActor(getRequest());
    incorporationReadScope(actor);
    return withIncorporationRepository((repository) =>
      getIncorporationCaseForActor(actor, data.id, { repository }),
    );
  });

export const createIncorporationCase = createServerFn({ method: "POST" })
  .validator(createIncorporationCaseSchema)
  .handler(async ({ data }) =>
    withIncorporationRepository(async (repository) =>
      createIncorporationCaseForActor(await getCurrentIncorporationActor(), data, repository),
    ),
  );

/** Test seam for the existing command; request authentication stays in the native handler. */
export async function updateIncorporationChecklistItemForActor(
  actor: AuthenticatedActor,
  input: unknown,
  repository: Pick<IncorporationRepository, "getCaseTeamId" | "updateChecklistItem">,
) {
  const data = updateChecklistItemSchema.parse(input);
  if (!actor.userId) {
    throw new Error("Forbidden: a staff database identity is required.");
  }
  const teamId = await repository.getCaseTeamId(data.caseId);
  if (!teamId) {
    throw new Error("Incorporation case not found.");
  }
  assertIncorporationCaseWritable(actor, { teamId });
  return repository.updateChecklistItem({ ...data, actorId: actor.userId });
}

export const updateIncorporationChecklistItem = createServerFn({ method: "POST" })
  .validator(updateChecklistItemSchema)
  .handler(async ({ data }) =>
    withIncorporationRepository(async (repository) => {
      const actor = await getCurrentIncorporationActor();
      return updateIncorporationChecklistItemForActor(actor, data, repository);
    }),
  );

export const updateIncorporationCaseStatus = createServerFn({ method: "POST" })
  .validator(updateCaseStatusSchema)
  .handler(async ({ data }) =>
    withIncorporationRepository(async (repository) =>
      repository.updateCaseStatus({
        ...data,
        actorId: await requireWritableCase(repository, data.caseId),
      }),
    ),
  );

export const completeIncorporationCase = createServerFn({ method: "POST" })
  .validator(completeIncorporationCaseSchema)
  .handler(async ({ data }) =>
    withIncorporationRepository(async (repository) =>
      repository.completeCase({
        ...data,
        actorId: await requireWritableCase(repository, data.caseId),
      }),
    ),
  );
