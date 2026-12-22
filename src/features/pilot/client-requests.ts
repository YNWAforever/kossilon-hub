import { z } from "zod";
import { isValidCrNumber, normalizeCrNumber } from "@/features/clients/identifiers";

export const clientResponseKinds = ["details_confirmation", "deadline_acknowledgement"] as const;
export type ClientResponseKind = (typeof clientResponseKinds)[number];
export const clientResponseChoices = [
  "confirmed",
  "correction",
  "acknowledged",
  "delayed",
] as const;
export type ClientResponseChoice = (typeof clientResponseChoices)[number];
export type ClientRequestStatus = "open" | "submitted" | "revoked";
export type ClientRequestDisplayStatus = ClientRequestStatus | "expired";

const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
export const clientResponseTokenSchema = z.string().regex(tokenPattern);
export const createClientResponseRequestSchema = z
  .strictObject({
    companyCr: z
      .string()
      .max(24)
      .transform((value) => normalizeCrNumber(value))
      .refine(isValidCrNumber),
    kind: z.enum(clientResponseKinds),
    expiresInHours: z.int().min(1).max(720),
  })
  .strict();
export type CreateClientResponseRequest = z.infer<typeof createClientResponseRequestSchema>;

export const submitClientResponseSchema = z
  .strictObject({
    token: clientResponseTokenSchema,
    respondentName: z.string().trim().min(1).max(120),
    choice: z.enum(clientResponseChoices),
    note: z.string().max(1000).optional().default(""),
  })
  .strict();
export type SubmitClientResponse = z.input<typeof submitClientResponseSchema>;

export type DetailsSnapshot = {
  companyName: string;
  registeredOffice: string;
  companySecretary: string;
};
export type DeadlineSnapshot = {
  companyName: string;
  returnYear: number;
  filingDueDate: string;
};
export type ClientRequestSnapshot = DetailsSnapshot | DeadlineSnapshot;

export type StoredClientRequest = {
  id: string;
  kind: ClientResponseKind;
  title: string;
  snapshot: ClientRequestSnapshot;
  status: ClientRequestStatus;
  expiresAt: string;
};
export type StaffClientRequest = StoredClientRequest & {
  companyId: string;
  companyName: string;
  createdAt: string;
  submittedAt: string | null;
  responseName: string | null;
  responseChoice: ClientResponseChoice | null;
  responseNote: string | null;
};

export function allowedClientResponseChoices(kind: ClientResponseKind): ClientResponseChoice[] {
  return kind === "details_confirmation"
    ? ["confirmed", "correction"]
    : ["acknowledged", "delayed"];
}

/** 更正 and 延期 say nothing useful without the details. */
export function clientResponseNeedsNote(choice: ClientResponseChoice | ""): boolean {
  return choice === "correction" || choice === "delayed";
}

export async function hashClientResponseToken(token: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function safePublicText(value: string, max: number) {
  return value.trim().length > 0 && value.length <= max && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function safeResponseText(value: string, max: number, rejectFormula: boolean) {
  return (
    value.length <= max &&
    !/[\p{Cc}\p{Cf}]/u.test(value) &&
    (!rejectFormula || !/^[=+@-]/.test(value))
  );
}

export function snapshotForRequest(
  kind: "details_confirmation",
  input: DetailsSnapshot,
): DetailsSnapshot;
export function snapshotForRequest(
  kind: "deadline_acknowledgement",
  input: DeadlineSnapshot,
): DeadlineSnapshot;
export function snapshotForRequest(
  kind: ClientResponseKind,
  input: DetailsSnapshot | DeadlineSnapshot,
): ClientRequestSnapshot;
export function snapshotForRequest(
  kind: ClientResponseKind,
  input: DetailsSnapshot | DeadlineSnapshot,
): ClientRequestSnapshot {
  if (!safePublicText(input.companyName, 200)) throw new Error("Invalid company snapshot");
  if (kind === "details_confirmation") {
    const details = input as DetailsSnapshot;
    if (
      !safePublicText(details.registeredOffice, 500) ||
      !safePublicText(details.companySecretary, 200)
    )
      throw new Error("Invalid company snapshot");
    return {
      companyName: details.companyName.trim(),
      registeredOffice: details.registeredOffice.trim(),
      companySecretary: details.companySecretary.trim(),
    };
  }
  const deadline = input as DeadlineSnapshot;
  if (
    !Number.isInteger(deadline.returnYear) ||
    deadline.returnYear < 1900 ||
    deadline.returnYear > 2100 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(deadline.filingDueDate)
  )
    throw new Error("Invalid deadline snapshot");
  return {
    companyName: input.companyName.trim(),
    returnYear: deadline.returnYear,
    filingDueDate: deadline.filingDueDate,
  };
}

export function normalizeClientResponseSubmission(
  input: unknown,
  kind: ClientResponseKind,
): { name: string; choice: ClientResponseChoice; note: string | null } {
  const parsed = submitClientResponseSchema.parse(input);
  if (!allowedClientResponseChoices(kind).includes(parsed.choice))
    throw new Error("Choice does not apply to this request");
  const name = parsed.respondentName.trim();
  const note = parsed.note.trim();
  if (!safeResponseText(name, 120, true) || !safeResponseText(note, 1000, true))
    throw new Error("Response text is invalid");
  if (clientResponseNeedsNote(parsed.choice) && note.length < 2)
    throw new Error("An explanation is required");
  return { name, choice: parsed.choice, note: note.length ? note : null };
}

export function requestStatusForStaff(
  request: Pick<StoredClientRequest, "status" | "expiresAt">,
  now: string,
): ClientRequestDisplayStatus {
  if (request.status !== "open") return request.status;
  return Date.parse(request.expiresAt) <= Date.parse(now) ? "expired" : "open";
}

export function publicRequestState(
  request: StoredClientRequest,
  now: string,
):
  | {
      state: "open";
      request: Pick<StoredClientRequest, "kind" | "title" | "snapshot" | "expiresAt">;
    }
  | { state: "submitted" }
  | { state: "unavailable" } {
  if (request.status === "submitted") return { state: "submitted" };
  if (
    request.status !== "open" ||
    !Number.isFinite(Date.parse(now)) ||
    Date.parse(request.expiresAt) <= Date.parse(now)
  )
    return { state: "unavailable" };
  return {
    state: "open",
    request: {
      kind: request.kind,
      title: request.title,
      snapshot: request.snapshot,
      expiresAt: request.expiresAt,
    },
  };
}

export type PublicClientResponseState = ReturnType<typeof publicRequestState>;

export const clientResponseKindLabels: Record<ClientResponseKind, string> = {
  details_confirmation: "確認公司登記資料",
  deadline_acknowledgement: "確認周年申報期限",
};
export const clientResponseChoiceLabels: Record<ClientResponseChoice, string> = {
  confirmed: "資料正確",
  correction: "資料有更正",
  acknowledged: "可於期限前提交",
  delayed: "需要延期或未能按期",
};
