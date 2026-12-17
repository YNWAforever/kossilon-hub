import type { ParsedLiveEmailProvider } from "./live-email";
import { buildInternalReadinessEmail, mapResendDeliveryEvent } from "./live-email";

type ConfiguredProvider = Extract<ParsedLiveEmailProvider, { configured: true }>["config"];

export type LiveSendResult =
  | { kind: "accepted"; providerMessageId: string }
  | { kind: "rejected"; code: string }
  | { kind: "uncertain"; code: string };

export type LiveStatusResult =
  | { kind: "status"; status: Exclude<ReturnType<typeof mapResendDeliveryEvent>, null> }
  | { kind: "unavailable"; code: string };

function failureCode(error: unknown): string {
  return error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network";
}

// Leave room for the status prefix and event type in the 200-character event ID.
function validProviderId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 160 &&
    id.trim() === id &&
    id !== "." &&
    id !== ".." &&
    !/\p{Cc}/u.test(id)
  );
}

/** Exactly one provider attempt. Caller persists the outcome and must never auto-retry uncertain sends. */
export async function sendLiveReadinessEmail(
  config: ConfiguredProvider,
  message: {
    messageId: string;
    approvalId: string;
    recipient: string;
    idempotencyKey: string;
  },
  fetcher: typeof fetch = fetch,
): Promise<LiveSendResult> {
  if (
    !config.recipients.includes(message.recipient) ||
    !config.recipients.includes(config.replyTo)
  ) {
    return { kind: "rejected", code: "address_not_approved" };
  }
  const template = buildInternalReadinessEmail({ reference: message.messageId });
  let response: Response;
  try {
    response = await fetcher("https://api.resend.com/emails", {
      method: "POST",
      redirect: "error",
      headers: {
        authorization: `Bearer ${config.apiKey}`,
        "content-type": "application/json",
        "idempotency-key": message.idempotencyKey,
      },
      body: JSON.stringify({
        from: config.fromAddress,
        to: [message.recipient],
        reply_to: config.replyTo,
        subject: template.subject,
        text: template.text,
      }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    return { kind: "uncertain", code: failureCode(error) };
  }
  const payload = (await response.json().catch(() => null)) as { id?: unknown } | null;
  if (!response.ok) {
    const definiteRejection =
      response.status >= 400 && response.status < 500 && response.status !== 408;
    return { kind: definiteRejection ? "rejected" : "uncertain", code: `http_${response.status}` };
  }
  if (typeof payload?.id !== "string" || !payload.id.trim()) {
    return { kind: "uncertain", code: "missing_provider_id" };
  }
  if (!validProviderId(payload.id)) return { kind: "uncertain", code: "invalid_provider_id" };
  return { kind: "accepted", providerMessageId: payload.id };
}

export async function fetchLiveEmailProviderStatus(
  config: ConfiguredProvider,
  providerMessageId: string,
  fetcher: typeof fetch = fetch,
): Promise<LiveStatusResult> {
  if (!validProviderId(providerMessageId))
    return { kind: "unavailable", code: "invalid_provider_id" };
  let response: Response;
  try {
    response = await fetcher(
      `https://api.resend.com/emails/${encodeURIComponent(providerMessageId)}`,
      {
        method: "GET",
        redirect: "error",
        headers: { authorization: `Bearer ${config.apiKey}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch (error) {
    return { kind: "unavailable", code: failureCode(error) };
  }
  if (!response.ok) return { kind: "unavailable", code: `http_${response.status}` };
  const payload = (await response.json().catch(() => null)) as {
    id?: unknown;
    last_event?: unknown;
  } | null;
  if (payload?.id !== providerMessageId)
    return { kind: "unavailable", code: "provider_id_mismatch" };
  const status = mapResendDeliveryEvent(payload?.last_event);
  return status
    ? { kind: "status", status }
    : { kind: "unavailable", code: "unknown_provider_status" };
}
