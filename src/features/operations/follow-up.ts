import { z } from "zod";

const uuid = z.string().guid();
const day = z.iso.date().refine((value) => value >= "1900-01-01" && value <= "9999-12-31");
const subject = { id: uuid, companyId: uuid };
export const followUpSource = z.discriminatedUnion("kind", [
  z.strictObject({ ...subject, kind: z.literal("renewal"), period: day }),
  z.strictObject({ ...subject, kind: z.literal("filing") }),
  z.strictObject({ ...subject, kind: z.literal("company") }),
]);
export type FollowUpSource = z.infer<typeof followUpSource>;
// Team, source (including renewal period) and revision identify one immutable
// event. Revision zero refers to the absence of an event in that same team.
const base = {
  source: followUpSource,
  expectedTeamId: uuid,
  revision: z.number().int().min(0).max(2147483646),
};
const note = z
  .string()
  .trim()
  .min(1)
  .max(1000)
  .refine((value) => !value.includes("\0"));
export const followUpInput = z.discriminatedUnion("action", [
  z.strictObject({ ...base, action: z.literal("start"), note, due: day, assigneeId: uuid }),
  z.strictObject({ ...base, action: z.literal("assign"), note, assigneeId: uuid }),
  z.strictObject({ ...base, action: z.literal("reschedule"), note, due: day }),
  z.strictObject({ ...base, action: z.literal("acknowledge") }),
  z.strictObject({
    ...base,
    action: z.enum(["note", "block", "resume", "requestReview", "return", "complete"]),
    note,
  }),
]);
export type FollowUpInput = z.infer<typeof followUpInput>;
export type FollowUpAction = FollowUpInput["action"];
export type FollowUpState = {
  revision: number;
  assigneeId: string;
  due: string;
  pending: boolean;
  status: "open" | "blocked" | "review" | "done";
  requestedBy: string | null;
};
export type FollowUpSummary = Pick<FollowUpState, "due" | "pending" | "status"> & {
  assignee: string | null;
  mine: boolean;
};
export type FollowUpDetail = {
  teamId: string;
  current: FollowUpState | null;
  people: { id: string; name: string }[];
  actions: FollowUpAction[];
  history: {
    revision: number;
    action: FollowUpAction;
    actor: string;
    assignee: string;
    due: string;
    note: string | null;
    at: string;
  }[];
};
export const followUpFilters = [
  "followUp",
  "mine",
  "followUpDue",
  "handover",
  "blocked",
  "supervisor",
] as const;
export const actionNames: Record<FollowUpAction, string> = {
  start: "建立跟進",
  assign: "交接工作",
  acknowledge: "確認接手",
  note: "新增備註",
  block: "記錄阻礙",
  resume: "解除阻礙",
  reschedule: "更改跟進日",
  requestReview: "請主管覆核",
  return: "退回跟進",
  complete: "完成跟進",
};
export const stateNames = {
  open: "跟進中",
  blocked: "受阻",
  review: "待主管覆核",
  done: "跟進已完成",
};
type Viewer = { id: string; manager: boolean };
export function actionsFor(state: FollowUpState | null, viewer: Viewer): FollowUpAction[] {
  if (!state || state.status === "done") return ["start"];
  const mine = state.assigneeId === viewer.id;
  const manage = mine || viewer.manager;
  if (state.status === "review") {
    return viewer.manager && viewer.id !== state.requestedBy
      ? ["return", "complete", "note"]
      : ["note"];
  }
  if (state.pending) {
    if (mine) return ["acknowledge", "note"];
    return viewer.manager ? ["assign", "note"] : ["note"];
  }
  if (!manage) return ["note"];
  return state.status === "blocked"
    ? ["resume", "reschedule", "assign", "note"]
    : ["note", "block", "reschedule", "assign", "requestReview", "complete"];
}
export function transition(
  current: FollowUpState | null,
  input: FollowUpInput,
  viewer: Viewer,
): FollowUpState {
  if (
    (current?.revision ?? 0) !== input.revision ||
    !actionsFor(current, viewer).includes(input.action)
  )
    throw Error("Follow-up changed or action unavailable");
  const revision = input.revision + 1;
  if (input.action === "start") {
    if (input.assigneeId !== viewer.id && !viewer.manager)
      throw Error("Only a supervisor can start work for another person");
    return {
      revision,
      status: "open",
      pending: input.assigneeId !== viewer.id,
      assigneeId: input.assigneeId,
      due: input.due,
      requestedBy: null,
    };
  }
  if (!current) throw Error("Follow-up unavailable");
  const next = { ...current, revision };
  switch (input.action) {
    case "assign":
      if (input.assigneeId === current.assigneeId) throw Error("Choose a different person");
      return { ...next, assigneeId: input.assigneeId, pending: input.assigneeId !== viewer.id };
    case "acknowledge":
      return { ...next, pending: false };
    case "reschedule":
      return { ...next, due: input.due };
    case "requestReview":
      return { ...next, status: "review", requestedBy: viewer.id };
    case "return":
      return { ...next, status: "open", requestedBy: null };
    case "block":
      return { ...next, status: "blocked" };
    case "resume":
      return { ...next, status: "open" };
    case "complete":
      return { ...next, status: "done", requestedBy: null };
    case "note":
      return next;
  }
}
