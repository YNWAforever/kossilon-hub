import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import {
  clientResponseTokenSchema,
  createClientResponseRequestSchema,
  submitClientResponseSchema,
  type PublicClientResponseState,
  type StaffClientRequest,
} from "./client-requests";
import type { CreatedClientResponse } from "./client-request-repository";

const revokeInput = z.strictObject({ id: z.uuid() });
const tokenInput = z.strictObject({ token: clientResponseTokenSchema });
const staffContext = createServerOnlyFn(async () => {
  const [
    { getRequest, setResponseHeader },
    { requireStaffActor },
    { currentDataMode },
    { currentProviderMode },
    { createClientResponseRepository },
  ] = await Promise.all([
    import("@tanstack/react-start/server"),
    import("@/features/auth/neon-auth-server"),
    import("@/features/runtime/data-mode"),
    import("@/server/provider-mode"),
    import("./client-request-repository"),
  ]);
  setResponseHeader("Cache-Control", "private, no-store");
  const actor = await requireStaffActor(getRequest());
  if (
    !actor.active ||
    !actor.userId ||
    actor.role !== "Admin" ||
    currentDataMode() !== "production" ||
    currentProviderMode() !== "live"
  )
    throw new Error("Forbidden");
  return { actor, repo: createClientResponseRepository() };
});

async function publicHeaders() {
  const { setResponseHeader } = await import("@tanstack/react-start/server");
  setResponseHeader("Cache-Control", "private, no-store");
  setResponseHeader("Referrer-Policy", "no-referrer");
}

export const createClientRequestLink = createServerFn({ method: "POST" })
  .validator(createClientResponseRequestSchema)
  .handler(async ({ data }): Promise<CreatedClientResponse | null> => {
    try {
      const { actor, repo } = await staffContext();
      return await repo.create(actor, data);
    } catch {
      return null;
    }
  });

export const listClientRequestLinks = createServerFn({ method: "GET" }).handler(
  async (): Promise<StaffClientRequest[] | null> => {
    try {
      const { actor, repo } = await staffContext();
      return await repo.list(actor);
    } catch {
      return null;
    }
  },
);

export const revokeClientRequestLink = createServerFn({ method: "POST" })
  .validator(revokeInput)
  .handler(async ({ data }): Promise<boolean> => {
    try {
      const { actor, repo } = await staffContext();
      return (await repo.revoke(actor, data.id)) === true;
    } catch {
      return false;
    }
  });

export const getPublicClientRequest = createServerFn({ method: "POST" })
  .validator(tokenInput)
  .handler(async ({ data }): Promise<PublicClientResponseState> => {
    try {
      await publicHeaders();
      const { createClientResponseRepository } = await import("./client-request-repository");
      return await createClientResponseRepository().getPublic(data.token, new Date().toISOString());
    } catch {
      return { state: "unavailable" };
    }
  });

export const submitPublicClientResponse = createServerFn({ method: "POST" })
  .validator(submitClientResponseSchema)
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    try {
      await publicHeaders();
      const { createClientResponseRepository } = await import("./client-request-repository");
      return {
        ok: await createClientResponseRepository().submit(
          data.token,
          data,
          new Date().toISOString(),
        ),
      };
    } catch {
      return { ok: false };
    }
  });
