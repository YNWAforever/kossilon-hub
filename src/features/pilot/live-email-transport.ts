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
  const template = buildInternalReadinessEmail({ reference: message.messageId });
  let response: Response;
  try {
    response = await fetcher("https://api.resend.com/emails", {
      method: "POST",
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
  if (!response.ok) return { kind: "rejected", code: `http_${response.status}` };
  if (typeof payload?.id !== "string" || !payload.id.trim()) {
    return { kind: "uncertain", code: "missing_provider_id" };
  }
  return { kind: "accepted", providerMessageId: payload.id };
}

export async function fetchLiveEmailProviderStatus(
  config: ConfiguredProvider,
  providerMessageId: string,
  fetcher: typeof fetch = fetch,
): Promise<LiveStatusResult> {
  let response: Response;
  try {
    response = await fetcher(
      `https://api.resend.com/emails/${encodeURIComponent(providerMessageId)}`,
      {
        method: "GET",
        headers: { authorization: `Bearer ${config.apiKey}`, accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      },
    );
  } catch (error) {
    return { kind: "unavailable", code: failureCode(error) };
  }
  if (!response.ok) return { kind: "unavailable", code: `http_${response.status}` };
  const payload = (await response.json().catch(() => null)) as { last_event?: unknown } | null;
  const status = mapResendDeliveryEvent(payload?.last_event);
  return status
    ? { kind: "status", status }
    : { kind: "unavailable", code: "unknown_provider_status" };
}
