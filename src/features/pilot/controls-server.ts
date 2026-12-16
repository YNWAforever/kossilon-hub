import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import { approvalInput, rehearsalAddress } from "./email-activation";

const id = z.uuid();
const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("approve"), approval: approvalInput }),
  z.strictObject({ action: z.literal("simulate"), id }),
  z.strictObject({ action: z.literal("revoke"), id }),
  z.strictObject({
    action: z.literal("invite"),
    email: rehearsalAddress,
    displayName: z.string().trim().min(1).max(120),
    role: z.enum(["Admin", "Manager", "Staff"]),
    teamId: z.guid().nullable(),
  }),
  z.strictObject({ action: z.literal("withdraw"), id }),
]);
export type PilotCommand = z.input<typeof command>;
export type PilotResult = { ok: boolean; token?: string; simulated?: number };
const context = createServerOnlyFn(async () => {
  const [
    { getRequest, setResponseHeader },
    { requireStaffActor },
    { createPilotActivationRepository },
    { createStaffInvitationRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("./activation-repository"),
    import("@/features/identity/invitation-repository"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (!actor.active || actor.role !== "Admin" || !actor.userId) throw new Error("Forbidden");
  return {
    actor,
    activation: createPilotActivationRepository(),
    invitations: createStaffInvitationRepository(),
  };
});
export const getPilotControls = createServerFn({ method: "GET" }).handler(async () => {
  try {
    const { actor, activation, invitations } = await context();
    const state = await activation.status(actor);
    const [{ embeddedBuildAttestation }, { buildDeploymentVersion }, { currentDataMode }] =
      await Promise.all([
        import("@/server/embedded-build"),
        import("@/server/version"),
        import("@/features/runtime/data-mode"),
      ]);
    return {
      ...state,
      invitations: await invitations.list(actor),
      release: {
        migration: { id: "0093_pilot_activation_controls.sql", installed: true },
        deployment: buildDeploymentVersion({
          env: process.env,
          dataMode: currentDataMode(),
          buildAttestation: embeddedBuildAttestation,
        }),
        safety: state.safety,
      },
    };
  } catch {
    return null;
  }
});
export const changePilotControls = createServerFn({ method: "POST" })
  .validator(command)
  .handler(async ({ data }): Promise<PilotResult> => {
    try {
      const { actor, activation, invitations } = await context();
      switch (data.action) {
        case "approve":
          await activation.recordEmailApproval(actor, data.approval);
          return { ok: true };
        case "revoke":
          return { ok: await activation.revokeEmailApproval(actor, data.id) };
        case "simulate":
          return { ok: true, simulated: (await activation.simulate(actor, data.id)).simulated };
        case "invite": {
          const { displayName, email, role, teamId } = data;
          const { token } = await invitations.create(actor, { displayName, email, role, teamId });
          return { ok: true, token };
        }
        case "withdraw":
          return { ok: await invitations.revoke(actor, data.id) };
      }
    } catch {
      return { ok: false };
    }
  });

// The invitee does not yet have a staff row. Only the server-verified session
// identifies them. Never accept an email, user id or role in this payload.
export const acceptPilotInvitation = createServerFn({ method: "POST" })
  .validator(z.strictObject({ token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/) }))
  .handler(async ({ data }) => {
    try {
      const [
        { getRequest, setResponseHeader },
        { createNeonSessionAdapter },
        { createStaffInvitationRepository },
        { currentOperatingProfile },
      ] = await Promise.all([
        import("@tanstack/react-start/server"),
        import("@/features/auth/neon-auth-server"),
        import("@/features/identity/invitation-repository"),
        import("@/features/runtime/operating-profile"),
      ]);
      setResponseHeader("Cache-Control", "private, no-store");
      if (
        process.env.VERCEL_ENV !== "preview" ||
        currentOperatingProfile().id !== "email-first-pilot"
      )
        return false;
      const session = await createNeonSessionAdapter().getSession(getRequest());
      if (
        !session ||
        session.user.emailVerified !== true ||
        session.session?.userId !== session.user.id
      )
        return false;
      return (await createStaffInvitationRepository().accept(data.token, session.user)).ok;
    } catch {
      return false;
    }
  });
