import { describe, expect, it, vi } from "vitest";
import { createNotificationDispatcher, createNotificationTransport } from "./dispatcher";
import {
  createLocalNotificationTransport,
  getLocalNotificationPayloadsForTest,
  resetLocalNotificationTransportForTest,
} from "./local-transport";
import { createSimulatedNotificationTransport } from "./simulated-transport";
import type {
  NotificationOutboxRecord,
  NotificationOutboxRepository,
  NotificationTransport,
} from "./types";

function notification(overrides: Partial<NotificationOutboxRecord> = {}): NotificationOutboxRecord {
  return {
    id: "00000000-0000-0000-0000-000000000001",
    companyId: "00000000-0000-0000-0000-000000000002",
    workItemId: null,
    channel: "whatsapp",
    notificationType: "test",
    idempotencyKey: "test-key",
    recipient: "+85290000000",
    payload: {},
    status: "processing",
    attemptCount: 1,
    maxAttempts: 3,
    nextAttemptAt: "2026-07-12T00:00:00.000Z",
    providerMessageId: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    sentAt: null,
    retentionUntil: "2026-10-12T00:00:00.000Z",
    ...overrides,
  };
}

function repository(rows: NotificationOutboxRecord[]): NotificationOutboxRepository {
  return {
    enqueue: vi.fn(),
    cancelFixtureOriginNotifications: vi.fn(async () => ({ cancelled: 0 })),
    claimDue: vi.fn(async () => rows),
    markDispatchStarted: vi.fn(async () => true),
    markSent: vi.fn(async () => true),
    markRetry: vi.fn(async () => true),
    markFailed: vi.fn(async () => true),
    cancel: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
  };
}

/**
 * The double-SEND, as opposed to the double-count the attempt fence already
 * covers.
 *
 * Both the reclaim path (a dispatch stalling past the visibility timeout) and
 * `sentButUnrecorded` leave a row in 'processing' after transport.dispatch has
 * ALREADY been called. The fence only makes the loser's markSent fail; the
 * message went out twice, and WOZTELL's BotAPI takes no client-side idempotency
 * key to collapse them (Resend's transport does send one, so email was never
 * exposed).
 *
 * The marker is therefore written BEFORE the transport call: a row carrying one
 * is a row whose outcome is unknown, and the claim refuses it rather than
 * guessing. The escalation belongs to a human.
 */
describe("a dispatch whose outcome is unknown is never re-sent", () => {
  it("settles messages too old to be news before claiming anything", async () => {
    const repo = repository([]);
    const sweep = vi.fn(async () => ({ superseded: 2 }));
    const claim = vi.mocked(repo.claimDue);
    vi.mocked(repo).supersedeStaleNotifications = sweep;

    const summary = await createNotificationDispatcher(
      repo,
      createLocalNotificationTransport(),
    ).dispatchDue("2026-10-01T00:00:00.000Z");

    expect(sweep).toHaveBeenCalledWith("2026-10-01T00:00:00.000Z", "2026-09-24T00:00:00.000Z");
    // Before the claim: a stale row must never become a claimable row.
    expect(sweep.mock.invocationCallOrder[0]).toBeLessThan(claim.mock.invocationCallOrder[0]);
    expect(summary.staleSuperseded).toBe(2);
    expect(summary.claimed).toBe(0);
  });

  it("exhausts an explicitly unknown transport outcome without scheduling another send", async () => {
    const repo = repository([notification()]);
    const transport: NotificationTransport = {
      dispatch: async () => {
        throw Object.assign(new Error("owned connection lost after send"), {
          dispatchOutcomeUnknown: true,
        });
      },
    };
    await createNotificationDispatcher(repo, transport).dispatchDue("2026-10-01T00:00:00Z");
    expect(repo.markRetry).not.toHaveBeenCalled();
    expect(repo.markFailed).toHaveBeenCalledWith(
      notification().id,
      expect.objectContaining({ errorCode: "dispatch_outcome_unknown", spendAttempts: true }),
    );
  });
  it("records that a transport call was begun before making it", async () => {
    const order: string[] = [];
    const repo = repository([notification()]);
    repo.markDispatchStarted = vi.fn(async () => {
      order.push("marked");
      return true;
    });
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => {
        order.push("dispatched");
        return { delivery: "simulated" as const };
      }),
    };

    await createNotificationDispatcher(repo, transport).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(order).toEqual(["marked", "dispatched"]);
    expect(repo.markDispatchStarted).toHaveBeenCalledWith("00000000-0000-0000-0000-000000000001", {
      attemptCount: 1,
    });
  });

  /**
   * WOZTELL answered ok:1 -- the client HAS the message -- and only the message id
   * was missing. This used to throw a bare Error, land in the generic catch and
   * call markRetry, which sent the same reminder again on the next tick.
   */
  it("fails rather than retries when the provider already accepted the send", async () => {
    const repo = repository([notification()]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => {
        throw Object.assign(new Error("WOZTELL response is missing a provider message ID."), {
          code: "woztell_accepted_without_message_id",
          providerAccepted: true,
        });
      }),
    };

    const summary = await createNotificationDispatcher(repo, transport).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    // attemptCount 1 of maxAttempts 3, so the old code would have retried.
    expect(repo.markRetry).not.toHaveBeenCalled();
    expect(repo.markFailed).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-000000000001",
      expect.objectContaining({ errorCode: "woztell_accepted_without_message_id" }),
    );
    expect(summary).toMatchObject({ sent: 0, retried: 0, sentButUnrecorded: 1 });
  });

  /**
   * markFailed on its own is NOT terminal for a row with attempts left. It writes
   * status 'failed' with next_attempt_at = now, and claimDue takes
   * `status in ('pending','failed') and next_attempt_at <= now` whenever
   * attempt_count < max_attempts -- so the very next five-minute tick re-claims
   * this row and sends the client a second copy of the reminder WOZTELL already
   * accepted. That is the exact duplicate this branch exists to prevent.
   *
   * Spending the budget is also what makes the row redactable: redactExpired only
   * settles a 'failed' row once attempt_count >= max_attempts, so a row left with
   * attempts remaining would keep the client's phone number past retention,
   * forever.
   */
  it("spends the attempt budget so the accepted send can never be claimed again", async () => {
    const repo = repository([notification({ attemptCount: 1, maxAttempts: 3 })]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => {
        throw Object.assign(new Error("WOZTELL accepted the send but returned no message ID."), {
          code: "woztell_accepted_without_message_id",
          providerAccepted: true,
        });
      }),
    };

    await createNotificationDispatcher(repo, transport).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(repo.markFailed).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-000000000001",
      expect.objectContaining({ spendAttempts: true }),
    );
  });

  /**
   * The ordinary exhausted-attempts path must not gain the flag: attempt_count is
   * already at max there, and claiming otherwise would be a statement about the
   * row this branch has no reason to make.
   */
  it("leaves the attempt budget alone on an ordinary permanent failure", async () => {
    const repo = repository([notification({ attemptCount: 3, maxAttempts: 3 })]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => {
        throw new Error("transport is down");
      }),
    };

    await createNotificationDispatcher(repo, transport).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(repo.markFailed).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-000000000001",
      expect.not.objectContaining({ spendAttempts: true }),
    );
  });
  it("terminates WOZTELL's explicitly unreachable recipient without retrying", async () => {
    const repo = repository([notification({ attemptCount: 1, maxAttempts: 5 })]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => {
        throw Object.assign(new Error("The phone is not on WhatsApp."), {
          code: "woztell_err_100",
          errCode: 100,
          unreachableRecipient: true,
        });
      }),
    };

    const summary = await createNotificationDispatcher(repo, transport).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    expect(repo.markRetry).not.toHaveBeenCalled();
    expect(repo.markFailed).toHaveBeenCalledWith(
      notification().id,
      expect.objectContaining({ errorCode: "woztell_err_100", spendAttempts: true }),
    );
    expect(summary.permanentlyFailed).toBe(1);
  });
});

describe("notification dispatcher", () => {
  /**
   * Pinned by the SIDE EFFECT, not the return value. Local and simulated both
   * resolve to a byte-identical `{ delivery: "simulated" }` — deliberately, since
   * nothing downstream needs to tell them apart — so a return-value assertion
   * here passes just as happily when `providerMode: "local"` is wired to the
   * simulated transport. Recording the payload into `dispatchedPayloads` is the
   * local transport's entire reason to exist, and it is the only thing that
   * distinguishes the two, so that is what pins the mode -> transport mapping.
   */
  it("selects the local transport only when explicitly requested", async () => {
    resetLocalNotificationTransportForTest();
    const item = notification();

    await expect(
      createNotificationTransport({ providerMode: "local" }).dispatch(item),
    ).resolves.toEqual({ delivery: "simulated" });
    expect(getLocalNotificationPayloadsForTest()).toEqual([item]);

    resetLocalNotificationTransportForTest();
  });
  it("builds a live transport from the email channel alone", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "email-1" }), { status: 200 }),
    );
    const transport = createNotificationTransport({
      providerMode: "live",
      resendConfig: { apiKey: "re_test", from: "noreply@example.test" },
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    const result = await transport.dispatch({
      id: "notification-email",
      idempotencyKey: "notification-email",
      channel: "email",
      notificationType: "annual_return_reminder_1_week",
      recipient: "client@example.test",
      payload: { subject: "Reminder", body: "Please send the NAR." },
    } as never);

    expect(result.delivery).toBe("provider");
    expect(fetchImpl).toHaveBeenCalled();
  });

  it("names the missing channel per row instead of failing the whole pass", async () => {
    const transport = createNotificationTransport({
      providerMode: "live",
      resendConfig: { apiKey: "re_test", from: "noreply@example.test" },
    });

    await expect(
      transport.dispatch({
        id: "notification-whatsapp",
        channel: "whatsapp",
        notificationType: "annual_return_reminder_1_week",
        recipient: "+85255551234",
        payload: {},
      } as never),
    ).rejects.toMatchObject({ code: "woztell_not_configured" });
  });

  it("still refuses a live transport with no channel configured at all", () => {
    expect(() => createNotificationTransport({ providerMode: "live" })).toThrow(
      /at least one configured channel/,
    );
  });

  it("selects the simulated transport without requiring live configuration", async () => {
    resetLocalNotificationTransportForTest();
    const item = notification({ channel: "email" });
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);

    await expect(
      createNotificationTransport({ providerMode: "simulated" }).dispatch(item),
    ).resolves.toEqual({ delivery: "simulated" });

    // The mirror of the local assertion above: with both arms returning the same
    // value, an empty payload log is the only evidence this did NOT route to the
    // local transport.
    expect(getLocalNotificationPayloadsForTest()).toEqual([]);
    expect(fetchImpl).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  /**
   * REGRESSION GUARD. The local transport used to return
   * `providerMessageId: "local:<outbox-id>"`, which markSent wrote into
   * notification_outbox.provider_message_id — a fabricated id on a statutory
   * delivery record, indistinguishable from a real one when auditing whether a
   * client was actually contacted. No provider acknowledged this send, so the
   * column must stay null.
   */
  it("records a local dispatch as simulated, with no provider message id", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const repo = repository([notification()]);

    await expect(
      createNotificationDispatcher(repo, createLocalNotificationTransport()).dispatchDue(
        "2026-07-12T00:00:00.000Z",
      ),
    ).resolves.toMatchObject({ claimed: 1, sent: 1 });

    expect(repo.markSent).toHaveBeenCalledWith("00000000-0000-0000-0000-000000000001", {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-12T00:00:00.000Z",
      attemptCount: 1,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    resetLocalNotificationTransportForTest();
    vi.unstubAllGlobals();
  });

  /**
   * The null provider_message_id above is not by itself evidence of anything —
   * a redacted row and a never-dispatched row look identical. `delivery` is the
   * only positive record that no provider was ever asked, which is what an
   * auditor reading "did we actually contact this client" needs.
   */
  it("records a simulated dispatch as simulated, with no provider message id", async () => {
    const repo = repository([notification()]);

    await expect(
      createNotificationDispatcher(repo, createSimulatedNotificationTransport()).dispatchDue(
        "2026-07-12T00:00:00.000Z",
      ),
    ).resolves.toMatchObject({ claimed: 1, sent: 1 });

    expect(repo.markSent).toHaveBeenCalledWith("00000000-0000-0000-0000-000000000001", {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-12T00:00:00.000Z",
      attemptCount: 1,
    });
  });

  /**
   * REGRESSION GUARD. runtime-dispatch.ts hands a WhatsApp repository to EVERY
   * provider mode, so this linkback ran in simulated and local mode too: it set
   * whatsapp_messages.provider_message_id to the fabricated id and flipped the
   * row from 'queued' to 'sent' while `provider` still read 'woztell'. It also
   * permanently blocked the real linkback — attachProviderMessageId matches on
   * `provider_message_id is null`, so a genuine WOZTELL receipt could never land.
   */
  it("never links a simulated dispatch onto the whatsapp_messages row", async () => {
    const repo = repository([
      notification({ payload: { body: "Reminder body", whatsappMessageId: "wa-msg-1" } }),
    ]);
    const attachProviderMessageId = vi.fn(async () => true);

    await createNotificationDispatcher(repo, createSimulatedNotificationTransport(), {
      whatsAppRepository: { attachProviderMessageId },
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(attachProviderMessageId).not.toHaveBeenCalled();
    expect(repo.markSent).toHaveBeenCalledWith("00000000-0000-0000-0000-000000000001", {
      providerMessageId: null,
      delivery: "simulated",
      sentAt: "2026-07-12T00:00:00.000Z",
      attemptCount: 1,
    });
  });

  it("persists provider IDs and records the delivery as provider-acknowledged", async () => {
    const repo = repository([notification()]);
    const dispatcher = createNotificationDispatcher(repo, {
      dispatch: vi.fn(async () => ({
        delivery: "provider" as const,
        providerMessageId: "provider-1",
      })),
    });
    await expect(dispatcher.dispatchDue("2026-07-12T00:00:00.000Z", 10)).resolves.toMatchObject({
      claimed: 1,
      sent: 1,
    });
    expect(repo.markSent).toHaveBeenCalledWith("00000000-0000-0000-0000-000000000001", {
      providerMessageId: "provider-1",
      delivery: "provider",
      sentAt: "2026-07-12T00:00:00.000Z",
      attemptCount: 1,
    });
  });

  it("retries transient failures and permanently fails the final attempt", async () => {
    const retryRepo = repository([notification({ attemptCount: 1 })]);
    const retryDispatcher = createNotificationDispatcher(retryRepo, {
      dispatch: vi.fn(async () => {
        throw new Error("timeout");
      }),
    });
    await expect(retryDispatcher.dispatchDue("2026-07-12T00:00:00.000Z")).resolves.toMatchObject({
      retried: 1,
    });
    expect(retryRepo.markRetry).toHaveBeenCalled();

    const failedRepo = repository([notification({ attemptCount: 3 })]);
    const failedDispatcher = createNotificationDispatcher(failedRepo, {
      dispatch: vi.fn(async () => {
        throw new Error("rejected");
      }),
    });
    await expect(failedDispatcher.dispatchDue("2026-07-12T00:00:00.000Z")).resolves.toMatchObject({
      permanentlyFailed: 1,
    });
    expect(failedRepo.markFailed).toHaveBeenCalled();
  });

  // The outbox payload already carries whatsappMessageId — whatsapp/repository.ts
  // reads it back for idempotent replay (resolveWhatsAppReplayMessageId). Without
  // writing the provider id onto that row, provider_message_id stays null forever
  // and every DELIVERED/READ receipt is unmatchable.
  it("writes the provider message id onto the linked whatsapp_messages row", async () => {
    const repo = repository([
      notification({ payload: { body: "Reminder body", whatsappMessageId: "wa-msg-1" } }),
    ]);
    const attachProviderMessageId = vi.fn(async () => true);

    await createNotificationDispatcher(
      repo,
      {
        dispatch: vi.fn(async () => ({
          delivery: "provider" as const,
          providerMessageId: "wamid.sent-1",
        })),
      },
      { whatsAppRepository: { attachProviderMessageId } },
    ).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(attachProviderMessageId).toHaveBeenCalledWith({
      messageId: "wa-msg-1",
      providerMessageId: "wamid.sent-1",
    });
  });

  it("leaves a notification with no linked WhatsApp row alone", async () => {
    const repo = repository([notification({ channel: "email", payload: { body: "hi" } })]);
    const attachProviderMessageId = vi.fn(async () => true);

    await createNotificationDispatcher(
      repo,
      {
        dispatch: vi.fn(async () => ({
          delivery: "provider" as const,
          providerMessageId: "provider-1",
        })),
      },
      { whatsAppRepository: { attachProviderMessageId } },
    ).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(attachProviderMessageId).not.toHaveBeenCalled();
  });

  // A send that succeeded must stay succeeded. If linking throws and the error
  // escapes, the row is marked for retry and the client gets the message twice.
  it("still counts the send when linking the provider id fails", async () => {
    const repo = repository([
      notification({ payload: { body: "Reminder body", whatsappMessageId: "wa-msg-1" } }),
    ]);

    await expect(
      createNotificationDispatcher(
        repo,
        {
          dispatch: vi.fn(async () => ({
            delivery: "provider" as const,
            providerMessageId: "wamid.sent-1",
          })),
        },
        {
          whatsAppRepository: {
            attachProviderMessageId: vi.fn(async () => {
              throw new Error("connection lost");
            }),
          },
        },
      ).dispatchDue("2026-07-12T00:00:00.000Z"),
    ).resolves.toMatchObject({ claimed: 1, sent: 1 });

    expect(repo.markRetry).not.toHaveBeenCalled();
  });
});

/**
 * resolveWhatsAppSendMode is module-private and only reachable through dispatchDue
 * when a lastInboundResolver is supplied, so this block is the only coverage the
 * TEXT-vs-TEMPLATE decision has. Every case asserts the exact WoztellSendMode handed
 * to the transport rather than the summary, because a wrong mode still reports
 * `sent: 1` — the failure is invisible in every other assertion this file makes.
 */
describe("WhatsApp session window resolution", () => {
  const now = "2026-08-26T12:00:00.000Z";
  const insideWindow = "2026-08-26T11:00:00.000Z";
  const outsideWindow = "2026-08-24T11:00:00.000Z";

  function dispatcherWith(options: {
    lastInboundAt: string | null;
    channel?: NotificationOutboxRecord["channel"];
    notificationType?: string;
    payload?: NotificationOutboxRecord["payload"];
  }) {
    const dispatch = vi.fn<NotificationTransport["dispatch"]>(async () => ({
      delivery: "provider" as const,
      providerMessageId: "wamid.1",
    }));
    const lastInboundResolver = vi.fn(async (_phoneDigits: string) => options.lastInboundAt);
    const repo = repository([
      notification({
        channel: options.channel ?? "whatsapp",
        recipient: "+852 6090 3521",
        notificationType: options.notificationType ?? "annual_return_reminder_1_month",
        payload: options.payload ?? { body: "composed body" },
      }),
    ]);
    const dispatcher = createNotificationDispatcher(repo, { dispatch }, { lastInboundResolver });
    return { dispatch, dispatcher, lastInboundResolver, repo };
  }

  it("sends TEXT inside the window", async () => {
    const { dispatch, dispatcher, lastInboundResolver } = dispatcherWith({
      lastInboundAt: insideWindow,
    });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]).toEqual({
      whatsAppSendMode: { kind: "text", body: "composed body" },
    });
    // The recipient is stored as "+852 6090 3521" but contacts are keyed on digits.
    expect(lastInboundResolver).toHaveBeenCalledWith("85260903521");
  });

  it("sends TEXT inside the window even when a template name was supplied", async () => {
    const { dispatch, dispatcher } = dispatcherWith({
      lastInboundAt: insideWindow,
      payload: { body: "composed body", templateName: "annual_return_manual_reminder" },
    });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]?.whatsAppSendMode).toEqual({
      kind: "text",
      body: "composed body",
    });
  });

  it("uses the supplied template outside the window", async () => {
    const { dispatch, dispatcher } = dispatcherWith({
      lastInboundAt: outsideWindow,
      payload: {
        body: "composed body",
        templateName: "annual_return_manual_reminder",
        languageCode: "zh_HK",
      },
    });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]?.whatsAppSendMode).toEqual({
      kind: "template",
      elementName: "annual_return_manual_reminder",
      languageCode: "zh_HK",
      components: [],
    });
  });

  // The case above cannot tell "the payload's language" from "the fallback's
  // language" — annual_return_reminder_ maps to zh_HK too. This one has no fallback
  // to borrow from and asks for a language the fallback table never returns.
  it("forwards the payload's own language and components on the supplied template", async () => {
    const { dispatch, dispatcher } = dispatcherWith({
      lastInboundAt: outsideWindow,
      notificationType: "unmapped_type",
      payload: {
        body: "composed body",
        templateName: "annual_return_manual_reminder",
        languageCode: "en_US",
        templateComponents: [{ type: "body", parameters: [{ type: "text", text: "6090" }] }],
      },
    });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]?.whatsAppSendMode).toEqual({
      kind: "template",
      elementName: "annual_return_manual_reminder",
      languageCode: "en_US",
      components: [{ type: "body", parameters: [{ type: "text", text: "6090" }] }],
    });
  });

  it("falls back to the mapped re-engagement template outside the window", async () => {
    const { dispatch, dispatcher } = dispatcherWith({ lastInboundAt: outsideWindow });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]?.whatsAppSendMode).toEqual({
      kind: "template",
      elementName: "annual_return_reengagement",
      languageCode: "zh_HK",
      components: [],
    });
  });

  it("treats a contact who has never messaged us as outside the window", async () => {
    const { dispatch, dispatcher } = dispatcherWith({ lastInboundAt: null });

    await dispatcher.dispatchDue(now);

    expect(dispatch.mock.calls[0][1]?.whatsAppSendMode).toEqual({
      kind: "template",
      elementName: "annual_return_reengagement",
      languageCode: "zh_HK",
      components: [],
    });
  });

  // attemptCount 1 of maxAttempts 3, so this lands on markRetry, not markFailed. The
  // error code is asserted because "something threw" is the one thing a silently
  // reverted guard would also produce.
  it("fails the dispatch when outside the window with no template mapped", async () => {
    const { dispatch, dispatcher, repo } = dispatcherWith({
      lastInboundAt: outsideWindow,
      notificationType: "unmapped_type",
    });

    const summary = await dispatcher.dispatchDue(now);

    expect(dispatch).not.toHaveBeenCalled();
    expect(summary).toMatchObject({ claimed: 1, sent: 0, retried: 1, permanentlyFailed: 0 });
    expect(repo.markRetry).toHaveBeenCalledWith(
      "00000000-0000-0000-0000-000000000001",
      expect.objectContaining({ errorCode: "whatsapp_no_fallback_template" }),
    );
  });

  it("does not resolve at all when no resolver is supplied", async () => {
    const dispatch = vi.fn<NotificationTransport["dispatch"]>(async () => ({
      delivery: "provider" as const,
      providerMessageId: "wamid.1",
    }));
    const record = notification({
      channel: "whatsapp",
      recipient: "+852 6090 3521",
      payload: { body: "hi" },
    });

    const dispatcher = createNotificationDispatcher(repository([record]), { dispatch }, {});

    await expect(dispatcher.dispatchDue(now)).resolves.toMatchObject({ claimed: 1, sent: 1 });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toBe(record);
    // Strictly undefined, not merely falsy: local and simulated transports take one
    // argument, and an empty-object context would still be a behaviour change.
    expect(dispatch.mock.calls[0][1]).toBeUndefined();
  });

  it("leaves a non-WhatsApp notification unresolved even when a resolver is supplied", async () => {
    const { dispatch, dispatcher, lastInboundResolver } = dispatcherWith({
      lastInboundAt: insideWindow,
      channel: "email",
    });

    await dispatcher.dispatchDue(now);

    expect(lastInboundResolver).not.toHaveBeenCalled();
    expect(dispatch.mock.calls[0][1]).toBeUndefined();
  });
});

describe("createNotificationTransport (live mode composite routing)", () => {
  const whatsappConfig = {
    provider: "woztell" as const,
    apiBaseUrl: "https://api.example.test",
    accessToken: "test-token",
    channelId: "channel-1",
    webhookSecret: "test-secret-value",
  };
  const resendConfig = { apiKey: "re_test_key", from: "Kossilon Hub <auth@example.test>" };

  it("routes a whatsapp notification to the WOZTELL transport with its resolved send mode", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: 1,
            sendResult: { ok: 1, result: [{ result: { messages: [{ id: "wamid.1" }] } }] },
          }),
          { status: 200 },
        ),
    );

    await expect(
      createNotificationTransport({
        providerMode: "live",
        config: whatsappConfig,
        resendConfig,
        fetchImpl,
      }).dispatch(
        notification({ channel: "whatsapp", recipient: "+85290000000", payload: { body: "hi" } }),
        { whatsAppSendMode: { kind: "text", body: "hi" } },
      ),
    ).resolves.toEqual({ delivery: "provider", providerMessageId: "wamid.1" });
  });

  it("routes an email notification to the Resend transport when configured", async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ id: "resend-msg-1" }), { status: 200 }),
    );

    await expect(
      createNotificationTransport({
        providerMode: "live",
        config: whatsappConfig,
        resendConfig,
        fetchImpl,
      }).dispatch(
        notification({
          channel: "email",
          recipient: "client@example.test",
          payload: { body: "hi" },
        }),
      ),
    ).resolves.toEqual({ delivery: "provider", providerMessageId: "resend-msg-1" });
  });

  it("fails only the email channel, with a diagnostic code, when Resend is not configured", async () => {
    const fetchImpl = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            ok: 1,
            sendResult: { ok: 1, result: [{ result: { messages: [{ id: "wamid.2" }] } }] },
          }),
          { status: 200 },
        ),
    );
    const transport = createNotificationTransport({
      providerMode: "live",
      config: whatsappConfig,
      resendConfig: null,
      fetchImpl,
    });

    await expect(
      transport.dispatch(
        notification({
          channel: "email",
          recipient: "client@example.test",
          payload: { body: "hi" },
        }),
      ),
    ).rejects.toMatchObject({ code: "resend_not_configured" });

    // Same transport instance — WhatsApp must be completely unaffected.
    await expect(
      transport.dispatch(
        notification({ channel: "whatsapp", recipient: "+85290000000", payload: { body: "hi" } }),
        { whatsAppSendMode: { kind: "text", body: "hi" } },
      ),
    ).resolves.toEqual({ delivery: "provider", providerMessageId: "wamid.2" });
  });

  // These two are the only coverage createWoztellNotificationTransport has. They run
  // the REAL transport (not a vi.fn stub) through the composite router, so they also
  // guard the context forwarding in createNotificationTransport. Both are written to
  // fail if the transport ever goes back to inferring TEXT-vs-TEMPLATE from
  // payload.templateName: the payloads deliberately contradict the resolved mode.
  it("puts the resolved send mode on the wire, ignoring the payload's template hints", async () => {
    const sent: Record<string, unknown>[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as { response: Record<string, unknown>[] };
      sent.push(body.response[0]);
      return new Response(
        JSON.stringify({
          ok: 1,
          sendResult: { ok: 1, result: [{ result: { messages: [{ id: "wamid.3" }] } }] },
        }),
        { status: 200 },
      );
    };
    const transport = createNotificationTransport({
      providerMode: "live",
      config: whatsappConfig,
      resendConfig,
      fetchImpl,
    });

    // Outside the window: the fallback TEMPLATE is sent even though the payload
    // carries only a composed body and names no template.
    await expect(
      transport.dispatch(notification({ payload: { body: "跟進提醒" } }), {
        whatsAppSendMode: {
          kind: "template",
          elementName: "annual_return_reengagement",
          languageCode: "zh_HK",
          components: [],
        },
      }),
    ).resolves.toEqual({ delivery: "provider", providerMessageId: "wamid.3" });

    // Inside the window: the composed body is sent even though the payload names a
    // template — the bug that used to discard an engaged client's reminder text.
    await expect(
      transport.dispatch(
        notification({
          payload: { body: "跟進提醒", templateName: "annual_return_reengagement" },
        }),
        { whatsAppSendMode: { kind: "text", body: "跟進提醒" } },
      ),
    ).resolves.toEqual({ delivery: "provider", providerMessageId: "wamid.3" });

    expect(sent[0]).toEqual({
      type: "TEMPLATE",
      elementName: "annual_return_reengagement",
      languageCode: "zh_HK",
      components: [],
    });
    expect(sent[1]).toEqual({ type: "TEXT", text: "跟進提醒" });
  });

  it("refuses to send a whatsapp notification that arrives without a resolved send mode", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));

    await expect(
      createNotificationTransport({
        providerMode: "live",
        config: whatsappConfig,
        resendConfig,
        fetchImpl,
      }).dispatch(
        // templateName is present on purpose: the deleted inference would have
        // happily sent this, so a revert of the missing-mode guard fails here.
        notification({ payload: { body: "hi", templateName: "annual_return_reengagement" } }),
      ),
    ).rejects.toMatchObject({ code: "whatsapp_send_mode_missing" });

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("still rejects an in_app notification, unchanged from today", async () => {
    await expect(
      createNotificationTransport({
        providerMode: "live",
        config: whatsappConfig,
        resendConfig,
      }).dispatch(notification({ channel: "in_app" })),
    ).rejects.toThrow("Unsupported notification channel: in_app.");
  });
});

/**
 * The provider has the message; the database write that records it failed.
 *
 * markSent used to sit inside the same try as transport.dispatch, so this landed
 * in the catch that labels anything without a `code` as 'dispatch_failed' and
 * calls markRetry -- delivering a second copy to the client. The receipt-linkback
 * twelve lines below already had its own catch and said exactly why; markSent,
 * where the same hazard is worse, did not.
 */
describe("a send the database could not record", () => {
  it("does not retry, because the client already has the message", async () => {
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);
    const repo = repository([notification()]);
    vi.mocked(repo.markSent).mockRejectedValue(new Error("connection terminated unexpectedly"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const summary = await createNotificationDispatcher(
      repo,
      createLocalNotificationTransport(),
    ).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(repo.markRetry).not.toHaveBeenCalled();
    expect(repo.markFailed).not.toHaveBeenCalled();
    // Counted apart from `sent`, because nothing recorded it, and apart from
    // `retried`, because retrying is the thing that must not happen.
    expect(summary).toMatchObject({ sent: 0, retried: 0, sentButUnrecorded: 1 });
  });
});

/**
 * The plan's rule, finally enforced by code: do not send customer reminders
 * during fixture replay.
 *
 * Nothing enforced it before. The only thing standing between a seeded reference
 * company and a live WhatsApp message was that the seed happens not to create a
 * company_contacts row, and evaluateReminders skips a case with no primary
 * contact. That is an accident of what the seed omits, not a guard -- add
 * contacts to the demo seed so the screens look populated and every seeded
 * company becomes a live reminder target.
 */
describe("fixture-origin suppression", () => {
  it("cancels fixture rows before anything is claimed, and counts them", async () => {
    const repo = repository([]);
    vi.mocked(repo.cancelFixtureOriginNotifications).mockResolvedValue({ cancelled: 3 });

    const summary = await createNotificationDispatcher(
      repo,
      createLocalNotificationTransport(),
    ).dispatchDue("2026-07-12T00:00:00.000Z");

    // Named in the summary rather than silently dropped: a replay that quietly
    // discarded messages would look identical to a tick with nothing to send.
    expect(summary.suppressedFixtureOrigin).toBe(3);
    expect(summary.sent).toBe(0);
  });

  /**
   * Order matters, and this is the reason. A fixture row that reached the
   * claimed state is one transport failure away from being retried -- and a
   * retry is a send. Cancelling has to happen before the claim, not after it.
   */
  it("suppresses before claiming, not after", async () => {
    const order: string[] = [];
    const repo = repository([]);
    vi.mocked(repo.cancelFixtureOriginNotifications).mockImplementation(async () => {
      order.push("cancel");
      return { cancelled: 1 };
    });
    vi.mocked(repo.claimDue).mockImplementation(async () => {
      order.push("claim");
      return [];
    });

    await createNotificationDispatcher(repo, createLocalNotificationTransport()).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    expect(order).toEqual(["cancel", "claim"]);
  });
});

/**
 * markDispatchStarted documents that "if the write fails the dispatch must not
 * proceed -- the whole point is that no send happens without a marker to say it
 * might have". A THROW honoured that. A 0-row update did not: the update is
 * fenced on `status = 'processing' and attempt_count = ${attemptCount}`, so a row
 * reclaimed by another run (which re-enters 'processing' with the count moved on)
 * matched nothing, the call returned normally, and the dispatcher sent the
 * message anyway -- unmarked, and to a row another run is also dispatching. That
 * is the double-SEND the marker exists to prevent, arriving through the marker
 * itself.
 */
describe("a dispatch whose marker did not land is not sent", () => {
  it("skips the transport call when the marker was not applied", async () => {
    const repo = repository([notification()]);
    repo.markDispatchStarted = vi.fn(async () => false);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    };

    const summary = await createNotificationDispatcher(repo, transport).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    expect(transport.dispatch).not.toHaveBeenCalled();
    expect(summary.sent).toBe(0);
    // The row belongs to whoever reclaimed it, exactly like a lost terminal-write
    // fence, and is counted the same way rather than as a failure of ours.
    expect(summary.superseded).toBe(1);
  });

  it("does not settle a row it never dispatched", async () => {
    const repo = repository([notification()]);
    repo.markDispatchStarted = vi.fn(async () => false);

    await createNotificationDispatcher(repo, {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(repo.markSent).not.toHaveBeenCalled();
    expect(repo.markRetry).not.toHaveBeenCalled();
    expect(repo.markFailed).not.toHaveBeenCalled();
  });

  it("still dispatches when the marker landed", async () => {
    const repo = repository([notification()]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    };

    const summary = await createNotificationDispatcher(repo, transport).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    expect(transport.dispatch).toHaveBeenCalledTimes(1);
    expect(summary.sent).toBe(1);
  });
});

/**
 * A queued reminder describes the chase as it was when the sweep ran. Between
 * queueing and the transport call the filing may have been filed, the checklist
 * may have been satisfied, or a prior attempt may have settled. Sending anyway
 * would chase a client for something already done — the exact failure the queue
 * event and provider-acceptance accounting exist to make visible.
 */
describe("a claimed reminder is rechecked immediately before it is sent", () => {
  function reminderRow(overrides: Partial<NotificationOutboxRecord> = {}) {
    return notification({
      notificationType: "annual_return_reminder_1_month",
      payload: { caseId: "00000000-0000-0000-0000-000000000003", milestone: "1_month" },
      ...overrides,
    });
  }

  it("cancels instead of sending when the chase no longer applies", async () => {
    const repo = repository([reminderRow()]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({
        delivery: "provider" as const,
        providerMessageId: "wamid.1",
      })),
    };
    const recheckChase = vi.fn(async () => ({
      applies: false,
      reason: "The filing is already filed.",
    }));

    const summary = await createNotificationDispatcher(repo, transport, {
      recheckChase,
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(recheckChase).toHaveBeenCalledWith(reminderRow());
    expect(transport.dispatch).not.toHaveBeenCalled();
    expect(repo.markDispatchStarted).not.toHaveBeenCalled();
    expect(repo.cancel).toHaveBeenCalledWith(reminderRow().id, {
      attemptCount: 1,
      reason: "The filing is already filed.",
    });
    expect(summary.cancelledNoLongerApplicable).toBe(1);
    expect(summary.sent).toBe(0);
  });

  it("sends when the recheck still applies", async () => {
    const repo = repository([reminderRow()]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({
        delivery: "provider" as const,
        providerMessageId: "wamid.1",
      })),
    };
    const recheckChase = vi.fn(async () => ({ applies: true }));

    const summary = await createNotificationDispatcher(repo, transport, {
      recheckChase,
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(recheckChase).toHaveBeenCalledTimes(1);
    expect(transport.dispatch).toHaveBeenCalledTimes(1);
    expect(summary.sent).toBe(1);
    expect(repo.cancel).not.toHaveBeenCalled();
  });

  it("does not recheck notification types a manual action queued", async () => {
    const repo = repository([
      reminderRow({ notificationType: "annual_return_reminder_manual", payload: {} }),
    ]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    };
    const recheckChase = vi.fn(async () => ({ applies: false, reason: "should not run" }));

    await createNotificationDispatcher(repo, transport, { recheckChase }).dispatchDue(
      "2026-07-12T00:00:00.000Z",
    );

    expect(recheckChase).not.toHaveBeenCalled();
    expect(transport.dispatch).toHaveBeenCalledTimes(1);
  });

  it("retries rather than sending when the recheck itself fails", async () => {
    const repo = repository([reminderRow()]);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    };
    const recheckChase = vi.fn(async () => {
      throw new Error("database unavailable");
    });

    const summary = await createNotificationDispatcher(repo, transport, {
      recheckChase,
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(transport.dispatch).not.toHaveBeenCalled();
    expect(repo.cancel).not.toHaveBeenCalled();
    expect(repo.markRetry).toHaveBeenCalled();
    expect(summary.retried).toBe(1);
  });

  it("does not double-settle when another run already finished the row", async () => {
    const repo = repository([reminderRow()]);
    repo.cancel = vi.fn(async () => false);
    const transport: NotificationTransport = {
      dispatch: vi.fn(async () => ({ delivery: "simulated" as const })),
    };

    const summary = await createNotificationDispatcher(repo, transport, {
      recheckChase: async () => ({ applies: false, reason: "filed" }),
    }).dispatchDue("2026-07-12T00:00:00.000Z");

    expect(transport.dispatch).not.toHaveBeenCalled();
    expect(summary.cancelledNoLongerApplicable).toBeUndefined();
    expect(summary.superseded).toBe(1);
  });
});

describe("client send window and recipient suppression", () => {
  // 03:00 HKT and 10:00 HKT.
  const NIGHT = "2026-12-21T19:00:00.000Z";
  const DAY = "2026-12-22T02:00:00.000Z";

  it("claims only staff-internal SLA alerts outside 09:00–20:00 HKT, spending no attempt on the rest", async () => {
    const repo = repository([]);
    await createNotificationDispatcher(repo, createLocalNotificationTransport(), {
      enforceClientSendWindow: true,
    }).dispatchDue(NIGHT);

    expect(repo.claimDue).toHaveBeenCalledWith(NIGHT, 50, { clientFacing: false });
  });

  it("claims everything inside the window", async () => {
    const repo = repository([]);
    await createNotificationDispatcher(repo, createLocalNotificationTransport(), {
      enforceClientSendWindow: true,
      allowedChannels: ["email"],
    }).dispatchDue(DAY);

    expect(repo.claimDue).toHaveBeenCalledWith(DAY, 50, { channels: ["email"] });
  });

  it("refuses to send a client-facing row a claim returned outside the window", async () => {
    // Defence in depth: a repository that ignored the claim option must still
    // not deliver at 03:00. The row is released without spending its attempt.
    const row = notification({ notificationType: "annual_return_reminder_1_week" });
    const repo = repository([row]);
    const release = vi.fn(async () => true);
    vi.mocked(repo).releaseForSendWindow = release;
    const dispatch = vi.fn();

    const summary = await createNotificationDispatcher(
      repo,
      { dispatch },
      { enforceClientSendWindow: true },
    ).dispatchDue(NIGHT);

    expect(dispatch).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledWith(row.id, {
      attemptCount: row.attemptCount,
      notBefore: "2026-12-22T01:00:00.000Z",
    });
    expect(summary.deferredForSendWindow).toBe(1);
    expect(summary.sent).toBe(0);
  });

  it("cancels rows to suppressed (bounced or complained) addresses before claiming", async () => {
    const repo = repository([]);
    const sweep = vi.fn(async () => ({ cancelled: 3 }));
    vi.mocked(repo).cancelSuppressedRecipients = sweep;

    const summary = await createNotificationDispatcher(
      repo,
      createLocalNotificationTransport(),
    ).dispatchDue(DAY);

    expect(sweep).toHaveBeenCalledWith(DAY);
    expect(sweep.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(repo.claimDue).mock.invocationCallOrder[0],
    );
    expect(summary.suppressedRecipient).toBe(3);
  });
});
