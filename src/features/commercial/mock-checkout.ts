import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { collectionProviderEventSchema } from "./collections";
import { readLimited } from "@/server/read-limited";

const envelope = collectionProviderEventSchema.extend({
  provider: z.literal("mock"),
  id: z.string().regex(/^[a-z0-9_-]{1,100}$/i),
  kind: z.enum(["payment.succeeded", "payment.failed", "refund.succeeded", "chargeback"]),
  workspaceId: z.uuid(),
  account: z.string().regex(/^[a-z0-9-]{2,80}$/),
  sessionId: z.uuid(),
  currency: z.string().regex(/^[A-Z]{3}$/),
  occurredAt: z.iso.datetime({ precision: 3 }),
});
export type MockEvent = z.infer<typeof envelope>;
export type VerifiedEvent = { event: MockEvent; digest: string; signedAt: number };
export type Disposition = "settled" | "failed" | "review" | "duplicate" | "conflict";
export type SessionStatus = "creating" | "open" | "failed" | "settled" | "expired" | "superseded";
type Session = { id: string; status: SessionStatus; expiresAt: Date };
export function mockSessionStatus(session: Session, now: Date): SessionStatus {
  return session.status === "open" && session.expiresAt <= now ? "expired" : session.status;
}
type Verification<T> = { verified: T } | { error: 400 | 401 };

export interface CheckoutAdapter<T> {
  createCheckout(input: {
    id: string;
    now: Date;
    amountCents: number;
    currency: "HKD";
    invoiceNumber: string;
    account: string;
  }): Session;
  verify(bytes: Uint8Array, headers: Headers, now: Date): Verification<T>;
  lookupStatus(session: Session, now: Date): SessionStatus;
}

const windowMs = 5 * 60_000;
const maxBytes = 8192;
type MockAdapter = CheckoutAdapter<VerifiedEvent> & {
  simulate(event: MockEvent, now: Date): VerifiedEvent;
};

// No external endpoint, payment details, browser return URL or live adapter.
export function mockCheckout(
  env: Record<string, string | undefined> = process.env,
): MockAdapter | null {
  const key = env.BILLING_MOCK_SECRET?.trim();
  if (
    env.VERCEL_ENV !== "preview" ||
    env.VERCEL_TARGET_ENV === "production" ||
    env.BILLING_CHECKOUT_MODE !== "mock" ||
    !key ||
    key.length < 32 ||
    [
      env.TRUST_RECOVERY_SECRET,
      env.TRUST_ALERT_PROBE_SECRET,
      env.NEON_AUTH_COOKIE_SECRET,
      env.CRON_SECRET,
      env.DOCUMENT_SCANNER_API_KEY,
      env.R2_SECRET_ACCESS_KEY,
      env.KOSSILON_LIVE_EMAIL_API_KEY,
      env.RESEND_API_KEY,
    ].some((value) => value?.trim() === key)
  )
    return null;
  const sign = (stamp: string, bytes: Uint8Array) =>
    createHmac("sha256", key).update(`${stamp}.`).update(bytes).digest();
  const verify: MockAdapter["verify"] = (bytes, headers, now) => {
    const stamp = headers.get("x-mock-time") ?? "";
    const signature = headers.get("x-mock-signature") ?? "";
    const age = now.getTime() - Number(stamp);
    if (
      !/^\d{13}$/.test(stamp) ||
      !Number.isFinite(age) ||
      age < 0 ||
      age > windowMs ||
      !/^[0-9a-f]{64}$/.test(signature) ||
      !timingSafeEqual(sign(stamp, bytes), Buffer.from(signature, "hex"))
    )
      return { error: 401 };
    try {
      const event = envelope.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      return {
        verified: {
          event,
          signedAt: Number(stamp),
          digest: createHash("sha256").update(bytes).digest("hex"),
        },
      };
    } catch {
      return { error: 400 };
    }
  };
  return {
    createCheckout({ id, now }) {
      return { id, status: "open", expiresAt: new Date(now.getTime() + 30 * 60_000) };
    },
    lookupStatus: mockSessionStatus,
    verify,
    simulate(event, now) {
      const bytes = new TextEncoder().encode(JSON.stringify(event));
      const stamp = String(now.getTime());
      const result = verify(
        bytes,
        new Headers({
          "x-mock-time": stamp,
          "x-mock-signature": sign(stamp, bytes).toString("hex"),
        }),
        now,
      );
      if ("error" in result) throw new Error("Invalid simulation");
      return result.verified;
    },
  };
}

export async function mockWebhook(
  request: Request,
  adapter: MockAdapter | null,
  now: () => Date,
  store: (input: VerifiedEvent) => Promise<Disposition>,
) {
  const result = (status: number) =>
    Response.json(
      { ok: status < 300 },
      {
        status,
        headers: { "cache-control": "private, no-store", "x-content-type-options": "nosniff" },
      },
    );
  if (!adapter) return result(404);
  if (request.method !== "POST") return result(405);
  if (
    request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
  )
    return result(415);
  try {
    const bytes = await readLimited(request, maxBytes);
    if (!bytes) return result(413);
    const verification = adapter.verify(bytes, request.headers, now());
    if ("error" in verification) return result(verification.error);
    try {
      const outcome = await store(verification.verified);
      return result(
        outcome === "duplicate"
          ? 200
          : outcome === "conflict"
            ? 409
            : outcome === "review"
              ? 202
              : 201,
      );
    } catch {
      return result(503);
    }
  } catch {
    return result(400);
  }
}
