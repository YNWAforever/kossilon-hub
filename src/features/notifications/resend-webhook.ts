import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";

import { readLimited } from "@/server/read-limited";

/**
 * Bounce, complaint and suppression reports from Resend.
 *
 * An HTTP route rather than a server function, for the same reason as the
 * WhatsApp webhook: the caller is Resend, so there is no session, and the request
 * authenticates itself with an HMAC over the raw body (Resend signs through Svix).
 *
 * The Resend account may be shared with other products. An address is therefore
 * only ever taken from our own `notification_outbox` row, matched by the
 * provider's message id, and never from the payload.
 *
 * Replay safety comes from the store: one row per address, so a redelivery
 * changes nothing.
 */
export const RESEND_WEBHOOK_PATH = "/api/webhooks/resend";

/** Resend's events are a few kilobytes. This only bounds what gets buffered and hashed. */
export const RESEND_WEBHOOK_MAX_BODY_BYTES = 256 * 1024;

/** Svix's own replay window. */
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60;

/**
 * How long an unknown message id may still be ours. The provider can report a
 * bounce before the dispatcher has written the id it was just given.
 */
const UNMATCHED_RETRY_MS = 10 * 60_000;

export type SuppressionReason = "bounce" | "complaint" | "provider_suppressed";

const SUPPRESSING_EVENTS: Readonly<Record<string, SuppressionReason | undefined>> = {
  "email.bounced": "bounce",
  "email.complained": "complaint",
  "email.suppressed": "provider_suppressed",
};

export type ResendWebhookRepository = {
  /** Null when this app did not send the message; a null recipient means it was redacted. */
  findEmailRecipient(providerMessageId: string): Promise<{ recipient: string | null } | null>;
  /** Idempotent. A complaint outranks the other reasons and is never downgraded. */
  recordSuppression(input: {
    recipient: string;
    reason: SuppressionReason;
    providerEventId: string;
    providerMessageId: string;
  }): Promise<void>;
  close(): Promise<void>;
};

/**
 * Decodes `whsec_<base64>`. Null for anything else: an empty or truncated key
 * would still produce a valid-looking HMAC, one that anybody can compute.
 */
function signingKey(secret: string): Buffer | null {
  const encoded = /^whsec_([A-Za-z0-9+/]+={0,2})$/.exec(secret)?.[1];
  if (!encoded) return null;
  const key = Buffer.from(encoded, "base64");
  return key.length >= 16 ? key : null;
}

/**
 * Svix signature check. The header carries a space-separated list so that a
 * secret can be rotated; one matching `v1` entry is enough.
 */
export function verifySvixSignature(input: {
  secret: string;
  id: string | null;
  timestamp: string | null;
  signature: string | null;
  rawBody: Uint8Array;
  now: number;
}): boolean {
  const key = signingKey(input.secret);
  if (!key || !input.id || !input.signature) return false;
  if (!input.timestamp || !/^\d{1,12}$/.test(input.timestamp)) return false;
  if (Math.abs(input.now / 1000 - Number(input.timestamp)) > SIGNATURE_TOLERANCE_SECONDS) {
    return false;
  }

  const expected = createHmac("sha256", key)
    .update(`${input.id}.${input.timestamp}.`)
    .update(input.rawBody)
    .digest();
  return input.signature.split(" ").some((entry) => {
    const [version, value] = entry.split(",", 2);
    if (version !== "v1" || !value) return false;
    const candidate = Buffer.from(value, "base64");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
}

const eventSchema = z.object({ type: z.string().min(1).max(100) });

const suppressingEventSchema = z.object({
  created_at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  data: z.object({
    email_id: z.string().min(1).max(200),
    bounce: z.object({ type: z.string().nullish() }).nullish(),
  }),
});

export type ResendWebhookHandlerConfig = {
  /** Null when RESEND_WEBHOOK_SECRET is not set: the endpoint does not exist yet. */
  webhookSecret: string | null;
  createRepository: () => ResendWebhookRepository;
  /** Server-supplied seam; never read from a provider payload. */
  assertSchemaReady?: () => Promise<void>;
  now?: () => number;
};

export function createResendWebhookHandler(config: ResendWebhookHandlerConfig) {
  const now = config.now ?? Date.now;

  return async function handleResendWebhook(request: Request): Promise<Response> {
    if (config.webhookSecret === null) return json({ ok: false, error: "Not found." }, 404);
    if (request.method !== "POST") return json({ ok: false, error: "Method not allowed." }, 405);

    const rawBody = await readLimited(request, RESEND_WEBHOOK_MAX_BODY_BYTES);
    if (rawBody === null) return json({ ok: false, error: "Webhook payload is too large." }, 413);

    const eventId = request.headers.get("svix-id");
    const signature = request.headers.get("svix-signature");
    const verified = verifySvixSignature({
      secret: config.webhookSecret,
      id: eventId,
      timestamp: request.headers.get("svix-timestamp"),
      signature,
      rawBody,
      now: now(),
    });
    // Refused before the database, and logged: the other way to land here is a
    // secret that was rotated or pasted wrong, which would otherwise be a silent
    // loss of every bounce. `secretUsable` tells the two apart without the value.
    if (!verified || !eventId || eventId.length > 200) {
      console.warn("resend webhook rejected: signature did not verify", {
        hadSignatureHeader: signature !== null,
        secretUsable: signingKey(config.webhookSecret) !== null,
        bodyBytes: rawBody.length,
      });
      return json({ ok: false, error: "Webhook signature was not verified." }, 401);
    }

    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(rawBody));
    } catch {
      return json({ ok: false, error: "Webhook payload must be JSON." }, 400);
    }

    const event = eventSchema.safeParse(payload);
    if (!event.success) return json({ ok: false, error: "Webhook payload is malformed." }, 400);
    const reason = Object.hasOwn(SUPPRESSING_EVENTS, event.data.type)
      ? SUPPRESSING_EVENTS[event.data.type]
      : undefined;
    // Resend sends whatever the endpoint is subscribed to. Anything that does not
    // concern us is acknowledged, or it would be redelivered for hours.
    if (!reason) return json({ ok: true, outcome: "ignored" }, 200);

    const parsed = suppressingEventSchema.safeParse(payload);
    if (!parsed.success) return json({ ok: false, error: "Webhook payload is malformed." }, 400);
    const { created_at: createdAt, data } = parsed.data;
    // A full mailbox or a slow server is not a reason to stop writing to a client.
    if (reason === "bounce" && data.bounce?.type?.trim().toLowerCase() === "transient") {
      return json({ ok: true, outcome: "ignored" }, 200);
    }

    let repository: ResendWebhookRepository | undefined;
    try {
      if (config.assertSchemaReady) {
        await config.assertSchemaReady();
      } else {
        const { assertApplicationWriteSchema } = await import("@/server/application-schema");
        await assertApplicationWriteSchema();
      }
      repository = config.createRepository();
      const message = await repository.findEmailRecipient(data.email_id);
      if (!message) {
        // Another product's mail, or our own send racing this event. Only the
        // second is worth a redelivery, and it resolves itself within minutes.
        const unsettled = now() - Date.parse(createdAt) < UNMATCHED_RETRY_MS;
        return unsettled
          ? json({ ok: false, error: "Message is not known yet." }, 503)
          : json({ ok: true, outcome: "unmatched" }, 200);
      }
      // Retention already removed the address, so there is nothing to protect.
      if (message.recipient === null) return json({ ok: true, outcome: "redacted" }, 200);

      await repository.recordSuppression({
        recipient: message.recipient,
        reason,
        providerEventId: eventId,
        providerMessageId: data.email_id,
      });
      return json({ ok: true, outcome: "suppressed" }, 200);
    } catch (error) {
      // Never acknowledge what was not stored. Name only: a constraint error
      // quotes the row, and the row holds a client's address.
      console.error("resend webhook failed", error instanceof Error ? error.name : "unknown");
      return json({ ok: false, error: "Webhook could not be processed." }, 503);
    } finally {
      await repository?.close();
    }
  };
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}
