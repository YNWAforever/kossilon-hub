import { createHash } from "node:crypto";
import { rehearsalAddress, type EmailActivation } from "@/features/pilot/email-activation";
import { createSimulatedNotificationTransport } from "@/features/notifications/simulated-transport";

export function senderFingerprint(from: string | undefined): string | null {
  const address = rehearsalAddress.safeParse(from);
  if (!address.success) return null;
  return createHash("sha256").update(`simulation-sender:${address.data}`).digest("hex");
}

/** No pluggable transports, provider credentials, company lookup or outbox writes. */
export async function simulateEmail(activation: EmailActivation, now: Date) {
  if (activation.stage === "disabled" || !activation.approvalId)
    throw new Error("Simulation disabled");
  const targets =
    activation.stage === "simulated"
      ? ["fixture@example.invalid"]
      : activation.stage === "isolated_provider"
        ? activation.allowedRecipients.slice(0, 1)
        : activation.allowedRecipients;
  if (targets.length === 0 || targets.length > 5) throw new Error("Invalid simulation scope");
  const transport = createSimulatedNotificationTransport();
  for (const target of targets) {
    const outcome = await transport.dispatch({
      id: crypto.randomUUID(),
      companyId: "fixture",
      channel: "email",
      notificationType: "pilot_rehearsal",
      idempotencyKey: crypto.randomUUID(),
      recipient: rehearsalAddress.parse(target),
      payload: { body: "Fictional filing check" },
      status: "processing",
      attemptCount: 1,
      maxAttempts: 1,
      nextAttemptAt: now.toISOString(),
      providerMessageId: null,
      lastErrorCode: null,
      lastErrorMessage: null,
      sentAt: null,
      retentionUntil: now.toISOString(),
    });
    if (outcome.delivery !== "simulated") throw new Error("Unexpected delivery result");
  }
  return { stage: activation.stage, simulated: targets.length, sent: 0 as const };
}
