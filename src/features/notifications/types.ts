import type postgres from "postgres";
import type { WhatsAppRepository } from "@/features/whatsapp/repository";
import type { WoztellSendMode } from "@/features/whatsapp/woztell";

export type NotificationChannel = "email" | "whatsapp" | "in_app";
export type NotificationStatus = "pending" | "processing" | "sent" | "failed" | "cancelled";

export type NotificationIdentity = {
  companyId: string;
  workItemId?: string | null;
  channel: NotificationChannel;
  notificationType: string;
  recipient?: string | null;
};

/**
 * `recipient` is required here even though it is optional on NotificationIdentity,
 * which also describes rows already written. notification_outbox_redaction_check
 * rejects a null recipient on a non-redacted row, so an enqueue without one always
 * fails at the database — this makes that a compile error instead. Redacted rows
 * legitimately have no recipient, which is why the base type stays optional.
 */
export type EnqueueNotificationInput = Omit<NotificationIdentity, "recipient"> & {
  recipient: string;
  idempotencyKey?: string;
  payload?: postgres.JSONValue;
  maxAttempts?: number;
  retentionUntil?: string;
};

export type NotificationOutboxRecord = NotificationIdentity & {
  id: string;
  idempotencyKey: string;
  payload: postgres.JSONValue | null;
  status: NotificationStatus;
  attemptCount: number;
  maxAttempts: number;
  nextAttemptAt: string;
  providerMessageId: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  sentAt: string | null;
  retentionUntil: string;
};

/**
 * What an enqueue returns: the row, and whether it was already there.
 *
 * The flag belongs to the operation rather than to the row, so nothing that
 * merely reads an outbox row has to carry it. Without it a caller cannot
 * distinguish "queued" from "deduplicated" -- and both recurring sweeps counted
 * a dedupe as a send, incrementing reminders_sent, advancing the case status and
 * writing an "Automated reminder sent." timeline event for a message that was
 * never queued.
 */
export type EnqueuedNotification = NotificationOutboxRecord & {
  idempotentReplay: boolean;
};

/**
 * The transport is the only layer that knows whether a provider acknowledged the
 * send, so that fact travels WITH the value rather than being re-derived by a
 * downstream consumer or by a second read of the provider mode.
 *
 * The "simulated" arm carries no id on purpose. It used to be
 * `providerMessageId: "simulated:whatsapp:<outbox-id>"`, which markSent and then
 * attachProviderMessageId wrote into two different provider_message_id columns —
 * flipping whatsapp_messages to 'sent' on a row whose `provider` column claims
 * WOZTELL delivered it. That row is indistinguishable from a real delivery when
 * auditing whether a client was actually contacted. The id was derived from the
 * outbox row's own primary key, so it never carried information anyway.
 *
 * INVARIANT: provider_message_id is non-null if and only if a provider
 * acknowledged that send.
 */
export type NotificationDispatchResult =
  | { delivery: "provider"; providerMessageId: string }
  | { delivery: "simulated" };

/**
 * The value notification_outbox.delivery stores, DERIVED from the discriminant
 * above rather than restated beside it — a second literal union would be free to
 * drift from the one the transports actually produce.
 *
 * The third party to this agreement is the CHECK constraint in
 * db/migrations/0022_notification_outbox_delivery.sql, which TypeScript cannot
 * see; outbox.test.ts pins the two against each other.
 */
export type NotificationDelivery = NotificationDispatchResult["delivery"];

/** Resolves a contact's last inbound message time from a digits-only phone number. */
export type LastInboundResolver = WhatsAppRepository["lastInboundAtForPhoneDigits"];

/**
 * Per-dispatch context resolved by dispatchDue. Optional so local, simulated, and
 * resend transports keep their single-parameter implementations unchanged.
 */
export type NotificationDispatchContext = {
  whatsAppSendMode?: WoztellSendMode;
};

export type NotificationTransport = {
  dispatch(
    notification: NotificationOutboxRecord,
    context?: NotificationDispatchContext,
  ): Promise<NotificationDispatchResult>;
};

export type DispatchSummary = {
  claimed: number;
  sent: number;
  retried: number;
  permanentlyFailed: number;
  /** Claims another run reclaimed and finished first, so this run did not record them. */
  superseded: number;
  /**
   * Queued messages so old that sending them would mislead, settled instead of
   * delivered. Counted separately so a quiet run and a purge do not look alike.
   */
  staleSuperseded?: number;
  /**
   * The provider accepted the message and the database write that records it
   * failed.
   *
   * Counted apart from `sent` because the send happened and apart from `retried`
   * because retrying would deliver a second copy. It is the one outcome a run
   * cannot resolve on its own, so it is named rather than folded into a
   * neighbour that reads as normal.
   */
  sentButUnrecorded: number;
  /**
   * Queued notifications cancelled because their company is fixture data.
   *
   * Named rather than silent: a replay that quietly dropped messages would be
   * indistinguishable from a tick with nothing to send, and the difference is
   * the whole point of the guard.
   */
  suppressedFixtureOrigin: number;
  /**
   * Claimed notifications cancelled instead of sent because a domain recheck
   * said the chase no longer applies (filed, settled, address changed, already
   * delivered). Nothing went wrong and nothing was delivered: this is a
   * settlement, counted apart from `sent` and `permanentlyFailed`.
   *
   * Optional only so summaries from paths without a recheck keep their exact
   * shape; a run that cancelled anything sets it.
   */
  cancelledNoLongerApplicable?: number;
  /** Queued email rows cancelled because the recipient bounced, complained or is provider-suppressed. */
  suppressedRecipient?: number;
  /** Client-facing rows claimed outside 09:00–20:00 HKT and released, unsent, for the next window. */
  deferredForSendWindow?: number;
};

/** How old a queued notification may be before it is no longer worth sending. */
export const STALE_NOTIFICATION_AFTER_DAYS = 7;

/** ISO cutoff for the staleness sweep: anything created before this is stale. */
export function staleNotificationCutoff(now: string, days = STALE_NOTIFICATION_AFTER_DAYS): string {
  return new Date(new Date(now).getTime() - days * 86_400_000).toISOString();
}

export type NotificationOutboxRepository = {
  /**
   * Cancels queued notifications belonging to fixture-origin companies, so a
   * fixture replay cannot message a real recipient. Called before every claim.
   */
  cancelFixtureOriginNotifications(now: string): Promise<{ cancelled: number }>;
  /**
   * Settles queued notifications that have waited so long they are no longer
   * news. Optional so existing fakes keep compiling; the dispatch path
   * feature-detects it.
   */
  supersedeStaleNotifications?(now: string, olderThan: string): Promise<{ superseded: number }>;
  enqueue(input: EnqueueNotificationInput): Promise<NotificationOutboxRecord>;
  claimDue(
    now: string,
    limit: number,
    options?: {
      channels?: readonly NotificationChannel[];
      /**
       * False outside the client send window (09:00–20:00 HKT): only
       * staff-internal SLA alerts are claimed, and client-facing rows stay
       * pending with their attempt budget untouched.
       */
      clientFacing?: boolean;
    },
  ): Promise<NotificationOutboxRecord[]>;
  /**
   * Records that a transport call is about to be made, BEFORE it is made.
   *
   * A row still carrying the marker has an unknown outcome — the provider may
   * already hold the message — and claimDue refuses it rather than re-sending.
   * WOZTELL's BotAPI accepts no client-side idempotency key, so nothing
   * downstream could collapse a duplicate if one were sent.
   *
   * Fenced on the claim's attempt_count like every terminal write here. `false`
   * means another run reclaimed the row and the marker did not land, so the
   * transport call must NOT be made: sending unmarked is the double-send this
   * marker exists to prevent.
   */
  markDispatchStarted(id: string, input: { attemptCount: number }): Promise<boolean>;
  /**
   * Fenced on the attempt_count the claim returned; `false` means another run
   * reclaimed the row and finished it first, so this outcome must not be counted.
   */
  markSent(
    id: string,
    input: {
      providerMessageId: string | null;
      delivery: NotificationDelivery;
      sentAt: string;
      attemptCount: number;
    },
  ): Promise<boolean>;
  markRetry(
    id: string,
    input: { errorCode: string; errorMessage: string; now: string; attemptCount: number },
  ): Promise<boolean>;
  /**
   * Settles a claimed row as 'cancelled' because the thing it was about no
   * longer applies — without sending it and without claiming a delivery
   * failure. Fenced on the claim's attempt_count like every terminal write.
   *
   * Optional so existing fakes keep compiling; the dispatch path only calls it
   * when a recheck refused the send, and only a real repository can settle rows.
   */
  cancel?(id: string, input: { attemptCount: number; reason: string }): Promise<boolean>;
  /**
   * Cancels queued email rows whose recipient hard-bounced, complained or was
   * suppressed by the provider. Optional so existing fakes keep compiling.
   */
  cancelSuppressedRecipients?(now: string): Promise<{ cancelled: number }>;
  /**
   * Returns a claimed row to 'pending' with its attempt refunded, due again at
   * `notBefore`. Used only when a client-facing row was claimed outside the
   * send window; nothing was attempted, so nothing is spent. Fenced like the
   * terminal writes.
   */
  releaseForSendWindow?(
    id: string,
    input: { attemptCount: number; notBefore: string },
  ): Promise<boolean>;

  markFailed(
    id: string,
    input: {
      errorCode: string;
      errorMessage: string;
      now: string;
      attemptCount: number;
      /**
       * Settles the row so nothing can ever claim it again, by spending the whole
       * attempt budget. `status = 'failed'` alone is not terminal while attempts
       * remain — claimDue takes such a row as soon as next_attempt_at passes, and
       * markFailed sets it to now. A send the provider already accepted must be
       * settled this way or the client receives a second copy.
       */
      spendAttempts?: boolean;
    },
  ): Promise<boolean>;
  close(): Promise<void>;
};

export type NotificationDispatcher = {
  dispatchDue(now: string, limit?: number): Promise<DispatchSummary>;
};

export function notificationPayload(
  notification: NotificationOutboxRecord,
): Record<string, unknown> {
  if (
    !notification.payload ||
    typeof notification.payload !== "object" ||
    Array.isArray(notification.payload)
  ) {
    return {};
  }
  return notification.payload as Record<string, unknown>;
}
