import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import { z } from "zod";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { WhatsAppRepository } from "@/features/whatsapp/repository";
import type { WhatsAppProviderConfig } from "@/features/whatsapp/types";
import type { ProviderMode } from "@/server/provider-mode";
import {
  STANDARD_OPERATING_PROFILE,
  type OperatingProfile,
} from "@/features/runtime/operating-profile";
import type { ResendConfig } from "@/server/runtime-env";
import { createNotificationDispatcher, createNotificationTransport } from "./dispatcher";
import type { NotificationOutboxRepository, NotificationTransport } from "./types";

const dispatchInputSchema = z
  .object({
    now: z.string().datetime(),
    limit: z.number().int().min(1).max(500).optional(),
  })
  .strict();

/**
 * The annual-return repository's pre-send recheck. The method is required in
 * production (it now exists); test doubles omit the whole injected repository,
 * which is why the dependency itself stays optional. `close` is part of the view
 * so the dispatch pass owns the resource it opened.
 */
export type ReminderRecheckRepository = {
  recheckAnnualReturnReminderForDispatch(
    outboxId: string,
  ): Promise<{ applies: boolean; reason?: string }>;
  close?(): Promise<void>;
};

/**
 * The existing `getFirmRuntimeEnv` check, applied to the WhatsApp-only config so
 * switching the source cannot silently accept an insecure endpoint: the WOZTELL
 * base URL must parse and must be https before any token is sent to it.
 */
export function assertSecureWhatsAppEndpoint(apiBaseUrl: string): void {
  let url: URL;
  try {
    url = new URL(apiBaseUrl);
  } catch {
    throw new Error("WOZTELL_API_BASE_URL is not a valid URL.");
  }
  if (url.protocol !== "https:") {
    throw new Error("WOZTELL_API_BASE_URL must use https.");
  }
}

export type RuntimeDispatchDependencies = {
  currentProviderMode(): ProviderMode;
  /** Absent in legacy pure test doubles, which retain the standard behaviour. */
  operatingProfile?(): OperatingProfile;
  createRepository(): NotificationOutboxRepository;
  createTransport?(input: {
    providerMode: ProviderMode;
    config?: WhatsAppProviderConfig;
    resendConfig?: ResendConfig | null;
  }): NotificationTransport;
  getLiveConfig?(): WhatsAppProviderConfig;
  getResendConfig?(): ResendConfig | null;
  createWhatsAppRepository?(): WhatsAppRepository;
  createReminderRecheckRepository?(): ReminderRecheckRepository;
};

export async function dispatchDueNotificationsWithDependencies(
  input: { now: string; limit?: number },
  dependencies: RuntimeDispatchDependencies,
) {
  const data = dispatchInputSchema.parse(input);
  const profile = dependencies.operatingProfile?.() ?? STANDARD_OPERATING_PROFILE;
  const allowedChannels = profile.allows.outboundClientChannels;
  if (allowedChannels.length === 0) {
    throw new Error("Operating profile does not allow outbound client messaging.");
  }
  // Pilot simulations run in their own audit ledger, never against a queued client row.
  if (profile.id === "email-first-pilot")
    return {
      claimed: 0,
      sent: 0,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      suppressedFixtureOrigin: 0,
      staleSuperseded: 0,
    };
  const allowWhatsApp = allowedChannels.includes("whatsapp");
  const repository = dependencies.createRepository();
  const whatsAppRepository = allowWhatsApp ? dependencies.createWhatsAppRepository?.() : undefined;
  const reminderRecheckRepository = dependencies.createReminderRecheckRepository?.();
  try {
    const providerMode = dependencies.currentProviderMode();
    // `getFirmRuntimeEnv` is all-or-nothing across bindings that include the
    // WhatsApp set, so it throws on a deployment that deliberately omits WhatsApp.
    // That throw used to escape as a failed dispatch pass on every tick; the
    // channel is optional, and the transport reports a missing channel per row.
    let config: WhatsAppProviderConfig | undefined;
    if (providerMode === "live" && allowWhatsApp) {
      try {
        config = dependencies.getLiveConfig?.();
      } catch {
        config = undefined;
      }
    }
    const resendConfig =
      providerMode === "live" && allowedChannels.includes("email")
        ? dependencies.getResendConfig?.()
        : undefined;
    const transport = (dependencies.createTransport ?? createNotificationTransport)({
      providerMode,
      config,
      resendConfig,
    });
    const recheck = reminderRecheckRepository
      ? (notification: { id: string }) =>
          reminderRecheckRepository.recheckAnnualReturnReminderForDispatch(notification.id)
      : undefined;
    return await createNotificationDispatcher(repository, transport, {
      allowedChannels,
      whatsAppRepository,
      // Gated exactly as config/resendConfig are above. Scoped to the resolver
      // alone: local and simulated modes do no window lookup, while the line above
      // still hands them the repository for attachProviderMessageId.
      lastInboundResolver:
        providerMode === "live" && allowWhatsApp && whatsAppRepository
          ? (phoneDigits) => whatsAppRepository.lastInboundAtForPhoneDigits(phoneDigits)
          : undefined,
      recheckChase: recheck,
      // 09:00–20:00 HKT for anything client-facing (owner decision); staff SLA
      // alerts are exempt. Always on here: this is the only production path.
      enforceClientSendWindow: true,
    }).dispatchDue(data.now, data.limit);
  } finally {
    await repository.close();
    await whatsAppRepository?.close();
    await reminderRecheckRepository?.close?.();
  }
}

export const dispatchDueNotificationsOnServer = createServerOnlyFn(
  async (input: { now: string; limit?: number }) => {
    const [
      providerModeModule,
      outboxModule,
      runtimeEnvModule,
      whatsAppModule,
      whatsAppConfigModule,
      annualReturnModule,
      profileModule,
    ] = await Promise.all([
      import("@/server/provider-mode"),
      import("./outbox"),
      import("@/server/runtime-env"),
      import("@/features/whatsapp/repository"),
      import("@/features/whatsapp/config"),
      import("@/features/annual-return/repository"),
      import("@/features/runtime/operating-profile"),
    ]);
    return dispatchDueNotificationsWithDependencies(input, {
      currentProviderMode: providerModeModule.currentProviderMode,
      operatingProfile: profileModule.currentOperatingProfile,
      createRepository: () => outboxModule.createNotificationOutboxRepository(),
      createWhatsAppRepository: () => whatsAppModule.createWhatsAppRepository(),
      createReminderRecheckRepository: () => annualReturnModule.createAnnualReturnRepository(),
      getLiveConfig: () => {
        // WhatsApp-only bindings, not the all-or-nothing firm runtime env: an
        // email-only firm must dispatch without them. The endpoint assertion keeps
        // the https check `getFirmRuntimeEnv` used to perform.
        const config = whatsAppConfigModule.getWhatsAppProviderConfig();
        assertSecureWhatsAppEndpoint(config.apiBaseUrl);
        return config;
      },
      getResendConfig: () => runtimeEnvModule.getResendConfig(),
    });
  },
);

export function assertAdminAccess(actor: AuthenticatedActor): void {
  if (!actor.active || actor.role !== "Admin")
    throw new Error("Forbidden: Admin access is required.");
}

export async function dispatchDueNotificationsForActor(
  actor: AuthenticatedActor,
  input: { limit?: number },
  dependencies: {
    dispatch(input: {
      now: string;
      limit?: number;
    }): ReturnType<typeof dispatchDueNotificationsOnServer>;
  } = { dispatch: dispatchDueNotificationsOnServer },
) {
  assertAdminAccess(actor);
  const now = new Date().toISOString();
  const summary = await dependencies.dispatch({ ...input, now });
  console.log("Manual outbox dispatch", {
    actorId: actor.userId ?? actor.authUserId,
    now,
    summary,
  });
  return summary;
}

/**
 * The manual dispatch escape hatch. The cron in src/server.ts is what normally
 * drives the outbox; this exists for an operator who needs to flush it now.
 *
 * `now` is deliberately not part of the input. It used to be, which let a caller
 * choose the clock the outbox is claimed and stamped against — a future `now`
 * claims notifications that are not due yet, a past one hides ones that are.
 * There is no reason for a caller to pick the current time.
 */
const manualDispatchInputSchema = z
  .object({ limit: z.number().int().min(1).max(500).optional() })
  .strict();

export const dispatchDueNotifications = createServerFn({ method: "POST" })
  .validator(manualDispatchInputSchema)
  .handler(async ({ data }) => {
    const [{ getRequest }, { requireStaffActor }] = await Promise.all([
      import("@tanstack/react-start/server"),
      import("@/features/auth/neon-auth-server"),
    ]);
    const actor = await requireStaffActor(getRequest());
    return dispatchDueNotificationsForActor(actor, data);
  });
