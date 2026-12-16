import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { LIVE_EMAIL_APPROVAL_MIGRATION } from "./live-email";
import type {
  LiveEmailMessageStatus,
  LiveEmailReconcileOutcome,
  LiveEmailSendOutcome,
  LiveEmailStatus,
} from "./live-email-repository";

const address = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .email()
  .refine((value) => !value.endsWith(".invalid"));
const command = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("approve"),
    ownerUserId: z.guid(),
    recipient: address,
    expiresInHours: z.int().min(1).max(24),
  }),
  z.strictObject({ action: z.literal("revoke"), id: z.uuid() }),
  z.strictObject({ action: z.literal("send"), id: z.uuid() }),
  z.strictObject({ action: z.literal("reconcile"), id: z.uuid() }),
]);
export type LiveEmailCommand = z.input<typeof command>;
export type LiveEmailActionResult = {
  ok: boolean;
  outcome?:
    | "approved"
    | "revoked"
    | "not-found"
    | LiveEmailSendOutcome["outcome"]
    | LiveEmailReconcileOutcome["outcome"];
  messageId?: string | null;
  status?: LiveEmailMessageStatus | null;
  errorCode?: string | null;
  duplicate?: boolean;
  changed?: boolean;
};

const context = createServerOnlyFn(async () => {
  const [
    { getRequest, setResponseHeader },
    { requireStaffActor },
    { createPilotLiveEmailRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("./live-email-repository"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (!actor.active || actor.role !== "Admin" || !actor.userId) throw new Error("Forbidden");
  return { actor, repository: createPilotLiveEmailRepository() };
});

export const getPilotLiveEmailState = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ state: LiveEmailStatus; migration: string } | null> => {
    try {
      const { actor, repository } = await context();
      return { state: await repository.status(actor), migration: LIVE_EMAIL_APPROVAL_MIGRATION };
    } catch {
      return null;
    }
  },
);

export const changePilotLiveEmail = createServerFn({ method: "POST" })
  .validator(command)
  .handler(async ({ data }): Promise<LiveEmailActionResult> => {
    try {
      const { actor, repository } = await context();
      switch (data.action) {
        case "approve":
          await repository.approve(actor, {
            ownerUserId: data.ownerUserId,
            recipient: data.recipient,
            expiresInHours: data.expiresInHours,
          });
          return { ok: true, outcome: "approved" };
        case "revoke":
          return {
            ok: true,
            outcome: (await repository.revoke(actor, data.id)) ? "revoked" : "not-found",
          };
        case "send":
          return { ok: true, ...(await repository.send(actor, data.id)) };
        case "reconcile":
          return { ok: true, ...(await repository.reconcile(actor, data.id)) };
      }
    } catch {
      return { ok: false };
    }
  });
