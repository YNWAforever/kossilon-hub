import { readFileSync } from "node:fs";
import { describe, expect, it, vi, type Mock } from "vitest";
import type { AuthenticatedActor } from "@/features/auth/types";
import type { WhatsAppRepository } from "@/features/whatsapp/repository";
import type { NotificationOutboxRecord, NotificationOutboxRepository } from "./types";
import {
  EMAIL_FIRST_PILOT_PROFILE,
  LOCKED_OPERATING_PROFILE,
} from "@/features/runtime/operating-profile";
import { createSimulatedNotificationTransport } from "./simulated-transport";
import {
  assertSecureWhatsAppEndpoint,
  dispatchDueNotificationsForActor,
  dispatchDueNotificationsWithDependencies,
} from "./runtime-dispatch";

const row: NotificationOutboxRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  companyId: "22222222-2222-4222-8222-222222222222",
  workItemId: null,
  channel: "whatsapp",
  notificationType: "follow_up",
  idempotencyKey: "follow-up:annual-return:case:case",
  recipient: "+85291234567",
  payload: { body: "Persisted body" },
  status: "processing",
  attemptCount: 1,
  maxAttempts: 3,
  nextAttemptAt: "2026-07-14T09:00:00.000Z",
  providerMessageId: null,
  lastErrorCode: null,
  lastErrorMessage: null,
  sentAt: null,
  retentionUntil: "2026-10-14T09:00:00.000Z",
};

function repository(rows: NotificationOutboxRecord[]): NotificationOutboxRepository {
  let claimed = false;
  return {
    enqueue: vi.fn(),
    cancelFixtureOriginNotifications: vi.fn(async () => ({ cancelled: 0 })),
    claimDue: vi.fn(async () => {
      if (claimed) return [];
      claimed = true;
      return rows;
    }),
    markDispatchStarted: vi.fn(async () => true),
    markSent: vi.fn(async () => true),
    markRetry: vi.fn(async () => true),
    markFailed: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
  };
}

const liveWhatsAppConfig = {
  provider: "woztell" as const,
  apiBaseUrl: "https://example.test",
  accessToken: "test-token",
  channelId: "channel-1",
  webhookSecret: "test-secret-value",
};

/**
 * Only the two methods dispatchDue reaches through `createWhatsAppRepository` are
 * real; the rest of WhatsAppRepository is database surface this path never touches,
 * and stubbing all of it would obscure which two actually matter.
 */
function whatsAppRepositoryStub(methods: {
  lastInboundAtForPhoneDigits: WhatsAppRepository["lastInboundAtForPhoneDigits"];
}): WhatsAppRepository {
  return {
    ...methods,
    close: vi.fn(async () => undefined),
  } as unknown as WhatsAppRepository;
}

/** WOZTELL's documented success envelope — the provider id lives inside sendResult. */
function woztellOkResponse(providerMessageId: string): Response {
  return new Response(
    JSON.stringify({
      ok: 1,
      sendResult: { ok: 1, result: [{ result: { messages: [{ id: providerMessageId }] } }] },
    }),
    { status: 200 },
  );
}

/**
 * The one cast over recorded fetch arguments. `vi.fn(async () => …)` is typed from
 * its implementation, which declares no parameters, so `mock.calls[0]` is `[]` and
 * the request the transport actually made is invisible to the type checker. Keeping
 * the cast here means the assertions in the tests read plain values.
 */
function woztellRequest(fetchImpl: Mock): { url: string; body: unknown } {
  const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) };
}

describe("runtime notification dispatch", () => {
  it("selects local mode, records the send once with no provider id, closes, and never fetches", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const repo = repository([row]);
    const currentProviderMode = vi.fn(() => "local" as const);

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z", limit: 10 },
        { currentProviderMode, createRepository: () => repo },
      ),
    ).resolves.toEqual({
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    });

    expect(repo.markSent).toHaveBeenCalledWith(row.id, {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-14T09:00:00.000Z",
      attemptCount: 1,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(repo.close).toHaveBeenCalledTimes(1);

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:01:00.000Z", limit: 10 },
        { currentProviderMode, createRepository: () => repo },
      ),
    ).resolves.toMatchObject({ claimed: 0, sent: 0 });
    expect(repo.markSent).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("selects simulated mode without requesting live configuration", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const repo = repository([row]);
    const getLiveConfig = vi.fn(() => ({
      provider: "woztell" as const,
      apiBaseUrl: "https://example.test",
      accessToken: "test-token",
      channelId: "channel-1",
      webhookSecret: "test-secret-value",
    }));
    const createTransport = vi.fn(() => createSimulatedNotificationTransport());

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "simulated",
          createRepository: () => repo,
          createTransport,
          getLiveConfig,
        },
      ),
    ).resolves.toEqual({
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    });

    expect(repo.markSent).toHaveBeenCalledWith(row.id, {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-14T09:00:00.000Z",
      attemptCount: 1,
    });
    // Asserted as an exact object, not objectContaining: the session-window work
    // added a lastInboundResolver that belongs on createNotificationDispatcher, and
    // an exact match is what catches it being threaded here by mistake.
    expect(createTransport).toHaveBeenCalledWith({
      providerMode: "simulated",
      config: undefined,
      resendConfig: undefined,
    });
    expect(getLiveConfig).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  /**
   * REGRESSION GUARD, at the seam the bug actually lived on. This function hands
   * a WhatsApp repository to EVERY provider mode — there is no live-mode gate
   * here and there should not be one. What used to make that dangerous was the
   * simulated transport minting `"simulated:whatsapp:<outbox-id>"`, which the
   * dispatcher then wrote into notification_outbox.provider_message_id AND
   * whatsapp_messages.provider_message_id, flipping that row to 'sent' while its
   * `provider` column still claimed WOZTELL delivered it — and, because
   * attachProviderMessageId matches on `provider_message_id is null`, blocking
   * the genuine receipt from ever linking.
   */
  it("hands the whatsapp repository to simulated mode but writes no provider id anywhere", async () => {
    const repo = repository([
      { ...row, payload: { body: "Persisted body", whatsappMessageId: "wa-msg-1" } },
    ]);
    const attachProviderMessageId = vi.fn(async () => true);
    const close = vi.fn(async () => undefined);

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "simulated",
          createRepository: () => repo,
          createWhatsAppRepository: () =>
            ({ attachProviderMessageId, close }) as unknown as WhatsAppRepository,
        },
      ),
    ).resolves.toMatchObject({ claimed: 1, sent: 1 });

    expect(attachProviderMessageId).not.toHaveBeenCalled();
    expect(repo.markSent).toHaveBeenCalledWith(row.id, {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-14T09:00:00.000Z",
      attemptCount: 1,
    });
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("persists retry state through the selected transport and always closes", async () => {
    const repo = repository([row]);
    const createTransport = vi.fn(() => ({
      dispatch: vi.fn(async () => {
        throw new Error("temporary outage");
      }),
    }));

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "live",
          createRepository: () => repo,
          createTransport,
          getLiveConfig: () => ({
            provider: "woztell",
            apiBaseUrl: "https://example.test",
            accessToken: "test-token",
            channelId: "channel-1",
            webhookSecret: "test-secret-value",
          }),
        },
      ),
    ).resolves.toMatchObject({ retried: 1, sent: 0 });
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ providerMode: "live", config: expect.any(Object) }),
    );
    expect(repo.markRetry).toHaveBeenCalledWith(
      row.id,
      expect.objectContaining({ errorMessage: "temporary outage" }),
    );
    expect(repo.close).toHaveBeenCalledTimes(1);
  });

  it("passes the resend config through only in live mode", async () => {
    const repo = repository([row]);
    const createTransport = vi.fn(() => ({
      dispatch: vi.fn(async () => ({
        delivery: "provider" as const,
        providerMessageId: "test-id",
      })),
    }));
    const getResendConfig = vi.fn(() => ({ apiKey: "re_test_key", from: "auth@example.test" }));

    await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      {
        currentProviderMode: () => "live",
        createRepository: () => repo,
        createTransport,
        getLiveConfig: () => ({
          provider: "woztell",
          apiBaseUrl: "https://example.test",
          accessToken: "test-token",
          channelId: "channel-1",
          webhookSecret: "test-secret-value",
        }),
        getResendConfig,
      },
    );

    expect(getResendConfig).toHaveBeenCalledTimes(1);
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        resendConfig: { apiKey: "re_test_key", from: "auth@example.test" },
      }),
    );
  });

  it("keeps an email dispatch alive when the firm env resolver throws", async () => {
    // `getFirmRuntimeEnv` is all-or-nothing and includes the WhatsApp bindings, so
    // it throws on a deployment that deliberately omits them. That throw escaped
    // as a failed scheduler pass on every tick until it was contained here.
    const repo = repository([row]);
    const createTransport = vi.fn(() => ({
      dispatch: vi.fn(async () => ({
        delivery: "provider" as const,
        providerMessageId: "test-id",
      })),
    }));

    const summary = await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      {
        currentProviderMode: () => "live",
        createRepository: () => repo,
        createTransport,
        getLiveConfig: () => {
          throw new Error("Missing bindings: WOZTELL_ACCESS_TOKEN");
        },
        getResendConfig: () => ({ apiKey: "re_test_key", from: "auth@example.test" }),
      },
    );

    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ config: undefined }));
    expect(summary.sent).toBe(1);
  });

  it("does not request the resend config outside live mode", async () => {
    const repo = repository([row]);
    const getResendConfig = vi.fn(() => ({ apiKey: "re_test_key", from: "auth@example.test" }));

    await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      { currentProviderMode: () => "local", createRepository: () => repo, getResendConfig },
    );

    expect(getResendConfig).not.toHaveBeenCalled();
  });

  it("dispatches a live email notification through the real transport chain end-to-end", async () => {
    // No createTransport override here — this exercises the real composite router
    // from dispatcher.ts and the real createResendNotificationTransport, wired
    // through the default global `fetch`, not a directly-injected fetchImpl. Every
    // other live-mode test above mocks createTransport, so this is the only test
    // that actually walks the seam runtime-dispatch.ts -> dispatcher.ts -> resend-transport.ts.
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "resend-msg-live-1" }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const emailRow: NotificationOutboxRecord = {
      ...row,
      channel: "email",
      recipient: "client@example.test",
    };
    const repo = repository([emailRow]);

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "live",
          createRepository: () => repo,
          getLiveConfig: () => ({
            provider: "woztell",
            apiBaseUrl: "https://example.test",
            accessToken: "test-token",
            channelId: "channel-1",
            webhookSecret: "test-secret-value",
          }),
          getResendConfig: () => ({ apiKey: "re_test_key", from: "auth@example.test" }),
        },
      ),
    ).resolves.toEqual({
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    });

    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.resend.com/emails",
      expect.objectContaining({ method: "POST" }),
    );
    expect(repo.close).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  // The WhatsApp twin of the email test above, and for the same reason: every other
  // live-mode test here mocks createTransport, so nothing else walks
  // runtime-dispatch.ts -> dispatcher.ts -> woztell.ts with the real transport.
  //
  // This is the test that would have caught the break these two were added for.
  // Wiring `whatsAppRepository` without also wiring `lastInboundResolver` left
  // dispatchDue passing `context: undefined` for every whatsapp row, so the WOZTELL
  // transport threw whatsapp_send_mode_missing before it ever called fetch: live
  // WhatsApp dispatch sent zero messages while every unit test stayed green. The
  // `fetch` assertions below are the teeth — a mis-wired dispatcher never gets there.
  it("sends TEXT on the wire for a live whatsapp row inside the session window", async () => {
    const fetchImpl = vi.fn(async () => woztellOkResponse("wamid.live-text"));
    vi.stubGlobal("fetch", fetchImpl);
    const repo = repository([row]);
    // 2 hours before `now` — comfortably inside the 24-hour window.
    const lastInboundAtForPhoneDigits = vi.fn(async () => "2026-07-14T07:00:00.000Z");

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "live",
          createRepository: () => repo,
          createWhatsAppRepository: () => whatsAppRepositoryStub({ lastInboundAtForPhoneDigits }),
          getLiveConfig: () => liveWhatsAppConfig,
        },
      ),
    ).resolves.toEqual({
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    });

    expect(lastInboundAtForPhoneDigits).toHaveBeenCalledWith("85291234567");
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(woztellRequest(fetchImpl)).toEqual({
      url: "https://example.test/sendResponses",
      body: {
        channelId: "channel-1",
        recipientId: "85291234567",
        response: [{ type: "TEXT", text: "Persisted body" }],
      },
    });
    expect(repo.markSent).toHaveBeenCalledWith(row.id, {
      providerMessageId: "wamid.live-text",
      delivery: "provider",
      sentAt: "2026-07-14T09:00:00.000Z",
      attemptCount: 1,
    });
    vi.unstubAllGlobals();
  });

  it("sends the fallback TEMPLATE on the wire for a live whatsapp row outside the window", async () => {
    const fetchImpl = vi.fn(async () => woztellOkResponse("wamid.live-tpl"));
    vi.stubGlobal("fetch", fetchImpl);
    // Exactly what runAnnualReturnReminderSweep enqueues: a body, no template hints.
    const sweepRow: NotificationOutboxRecord = {
      ...row,
      notificationType: "annual_return_reminder_t14",
    };
    const repo = repository([sweepRow]);
    // Never heard from, so the composed body is undeliverable and a template is required.
    const lastInboundAtForPhoneDigits = vi.fn(async () => null);

    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "live",
          createRepository: () => repo,
          createWhatsAppRepository: () => whatsAppRepositoryStub({ lastInboundAtForPhoneDigits }),
          getLiveConfig: () => liveWhatsAppConfig,
        },
      ),
    ).resolves.toEqual({
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(woztellRequest(fetchImpl)).toEqual({
      url: "https://example.test/sendResponses",
      body: {
        channelId: "channel-1",
        recipientId: "85291234567",
        response: [
          {
            type: "TEMPLATE",
            elementName: "annual_return_reengagement",
            languageCode: "zh_HK",
            components: [],
          },
        ],
      },
    });
    vi.unstubAllGlobals();
  });

  // Pins the `providerMode === "live"` half of the resolver gate, which nothing else
  // holds in place — the full suite stays green if it is dropped. Without it,
  // simulated and local dispatch would issue a real lastInboundAtForPhoneDigits query
  // against Postgres for every whatsapp row, and a transient DB error would burn a
  // retry attempt on sends that previously always succeeded.
  //
  // The timestamp is deliberately INSIDE the window: with the gate dropped the row
  // still sends, so this fails on the query happening rather than on some downstream
  // send difference, keeping the failure pointed at the actual defect.
  it("does not resolve the session window outside live mode", async () => {
    const repo = repository([row]);
    const lastInboundAtForPhoneDigits = vi.fn(async () => "2026-07-14T07:00:00.000Z");

    await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      {
        currentProviderMode: () => "simulated",
        createRepository: () => repo,
        createWhatsAppRepository: () => whatsAppRepositoryStub({ lastInboundAtForPhoneDigits }),
      },
    );

    expect(lastInboundAtForPhoneDigits).not.toHaveBeenCalled();
  });
});

const adminActor: AuthenticatedActor = {
  authUserId: "admin-auth",
  userId: "20000000-0000-0000-0000-000000000001",
  role: "Admin",
  teamId: null,
  active: true,
};
const staffActor: AuthenticatedActor = {
  authUserId: "staff-auth",
  userId: "20000000-0000-0000-0000-000000000002",
  role: "Staff",
  teamId: "10000000-0000-0000-0000-000000000001",
  active: true,
};

describe("dispatchDueNotificationsForActor", () => {
  it("rejects a non-admin actor", async () => {
    const dispatch = vi.fn();

    await expect(dispatchDueNotificationsForActor(staffActor, {}, { dispatch })).rejects.toThrow(
      "Forbidden: Admin access is required.",
    );
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("rejects an inactive admin actor", async () => {
    const dispatch = vi.fn();

    await expect(
      dispatchDueNotificationsForActor({ ...adminActor, active: false }, {}, { dispatch }),
    ).rejects.toThrow("Forbidden: Admin access is required.");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("dispatches and logs for an admin actor", async () => {
    const summary = {
      claimed: 1,
      sent: 1,
      retried: 0,
      permanentlyFailed: 0,
      superseded: 0,
      sentButUnrecorded: 0,
      staleSuperseded: 0,
      suppressedFixtureOrigin: 0,
    };
    const dispatch = vi.fn(async () => summary);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    const result = await dispatchDueNotificationsForActor(adminActor, { limit: 10 }, { dispatch });

    expect(result).toEqual(summary);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ limit: 10, now: expect.any(String) }),
    );
    expect(logSpy).toHaveBeenCalledWith(
      "Manual outbox dispatch",
      expect.objectContaining({ actorId: adminActor.userId, summary }),
    );

    logSpy.mockRestore();
  });
});

/**
 * The live-config seam and the pre-send guard are wiring, not policy: the
 * WhatsApp endpoint assertion has to survive the move off the all-or-nothing
 * firm env, and the recheck repository has to be the thing that closes.
 */
describe("runtime dispatch wiring", () => {
  it("accepts only an https WhatsApp endpoint", () => {
    expect(() => assertSecureWhatsAppEndpoint("https://api.woztell.test")).not.toThrow();
    for (const value of ["http://api.woztell.test", "not a url", "ftp://api.woztell.test"]) {
      expect(() => assertSecureWhatsAppEndpoint(value)).toThrow();
    }
  });

  it("resolves live WhatsApp config from its own bindings and keeps the endpoint assertion", () => {
    const source = readFileSync(new URL("./runtime-dispatch.ts", import.meta.url), "utf8");
    const serverWiring = source.slice(source.indexOf("dispatchDueNotificationsOnServer"));
    // Scoped to the getLiveConfig arm: a comment elsewhere may legitimately name
    // the all-or-nothing env it replaced.
    const liveConfigWiring = serverWiring.slice(
      serverWiring.indexOf("getLiveConfig:"),
      serverWiring.indexOf("getResendConfig:"),
    );

    expect(liveConfigWiring).toContain("getWhatsAppProviderConfig");
    expect(liveConfigWiring).toContain("assertSecureWhatsAppEndpoint");
    expect(liveConfigWiring).not.toMatch(/\bgetFirmRuntimeEnv\s*\(/);
    expect(serverWiring).toContain("operatingProfile: profileModule.currentOperatingProfile");
  });

  it("rechecks a claimed scheduled reminder and releases the recheck repository", async () => {
    const reminder: NotificationOutboxRecord = {
      ...row,
      notificationType: "annual_return_reminder_1_week",
    };
    const repo = repository([reminder]);
    repo.cancel = vi.fn(async () => true);
    const recheck = vi.fn(async () => ({ applies: false, reason: "Already filed." }));
    const close = vi.fn(async () => undefined);

    const summary = await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      {
        currentProviderMode: () => "local",
        createRepository: () => repo,
        createReminderRecheckRepository: () => ({
          recheckAnnualReturnReminderForDispatch: recheck,
          close,
        }),
      },
    );

    expect(recheck).toHaveBeenCalledWith(reminder.id);
    expect(repo.cancel).toHaveBeenCalledWith(reminder.id, {
      attemptCount: 1,
      reason: "Already filed.",
    });
    expect(close).toHaveBeenCalledTimes(1);
    expect(summary.cancelledNoLongerApplicable).toBe(1);
    expect(summary.sent).toBe(0);
  });

  it("does not require a recheck repository", async () => {
    const repo = repository([row]);

    const summary = await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T09:00:00.000Z" },
      {
        currentProviderMode: () => "local",
        createRepository: () => repo,
      },
    );

    expect(summary.sent).toBe(1);
    expect(summary.cancelledNoLongerApplicable).toBeUndefined();
  });

  it.each(["disabled", "simulated", "isolated_provider", "pilot_recipients"])(
    "keeps the real queue and providers untouched in pilot stage %s",
    async (stage) => {
      vi.stubEnv("KOSSILON_EMAIL_STAGE", stage);
      try {
        const createRepository = vi.fn(() => repository([row]));
        const getResendConfig = vi.fn();
        const createTransport = vi.fn(() => ({ dispatch: vi.fn() }));
        const summary = await dispatchDueNotificationsWithDependencies(
          { now: "2026-07-14T09:00:00.000Z" },
          {
            currentProviderMode: () => "live",
            operatingProfile: () => EMAIL_FIRST_PILOT_PROFILE,
            createRepository,
            createTransport,
            getResendConfig,
          },
        );
        expect(summary).toMatchObject({ claimed: 0, sent: 0 });
        expect(createRepository).not.toHaveBeenCalled();
        expect(createTransport).not.toHaveBeenCalled();
        expect(getResendConfig).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("refuses dispatch before opening a repository when the profile is invalid", async () => {
    const createRepository = vi.fn(() => repository([row]));
    await expect(
      dispatchDueNotificationsWithDependencies(
        { now: "2026-07-14T09:00:00.000Z" },
        {
          currentProviderMode: () => "local",
          operatingProfile: () => LOCKED_OPERATING_PROFILE,
          createRepository,
        },
      ),
    ).rejects.toThrow(/operating profile/i);
    expect(createRepository).not.toHaveBeenCalled();
  });
});

describe("production dispatch honours the 09:00–20:00 HKT client send window", () => {
  it("claims only staff SLA alerts at 03:00 HKT and sends no client reminder", async () => {
    const repo = repository([row]);
    const summary = await dispatchDueNotificationsWithDependencies(
      { now: "2026-07-14T19:00:00.000Z", limit: 10 },
      { currentProviderMode: () => "simulated", createRepository: () => repo },
    );

    expect(repo.claimDue).toHaveBeenCalledWith(
      "2026-07-14T19:00:00.000Z",
      10,
      expect.objectContaining({ clientFacing: false }),
    );
    // The fake ignores the claim option; the dispatcher still holds the row.
    expect(repo.markDispatchStarted).not.toHaveBeenCalled();
    expect(summary.sent).toBe(0);
    expect(summary.deferredForSendWindow).toBe(1);
  });
});
