import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { mockCheckout } from "./mock-checkout";
import { readLimited } from "@/server/read-limited";

const testSecretKey = /^(?:(?:sk|rk)_test_|rkcs_test_)[A-Za-z0-9_]{10,}$/;
const webhookSecretPattern = /^whsec_[A-Za-z0-9_+/=-]{16,}$/;
const accountPattern = /^acct_[A-Za-z0-9_]{4,}$/;
const sessionPattern = /^cs_test_[A-Za-z0-9_]+$/;
const paymentPattern = /^pi_[A-Za-z0-9_]+$/;
const eventPattern = /^evt_[A-Za-z0-9_]+$/;
const currencyPattern = /^[A-Z]{3}$/;
const maxAmountCents = 1_000_000_000_000;
const signatureToleranceSeconds = 300;
const futureSignatureToleranceSeconds = 5;
const requestTimeoutMs = 15_000;
const webhookBodyLimit = 256 * 1024;

type Environment = Record<string, string | undefined>;
export type StripeRuntimeOptions = {
  fetch?: typeof fetch;
  apiBase?: string;
  now?: () => Date;
};
export type StripeSessionBinding = {
  sessionId: string;
  workspaceId: string;
  invoiceId: string;
  amountCents: number;
  account: string;
};
export type StripeHostedSessionInput = {
  sessionId: string;
  workspaceId: string;
  invoiceId: string;
  invoiceNumber: string;
  amountCents: number;
};
export type StripeHostedSessionCreated = {
  providerSessionId: string;
  redirectUrl: string;
  expiresAt: Date;
};
export type StripeSessionSnapshot = {
  state: "open" | "paid" | "expired" | "failed";
  providerSessionId: string;
  providerPaymentId: string | null;
  internalSessionId: string;
  workspaceId: string;
  invoiceId: string;
  amountCents: number;
  currency: "HKD";
  account: string;
  redirectUrl: string | null;
};
export type StripeFinancialEventKind =
  | "payment.succeeded"
  | "payment.failed"
  | "refund.succeeded"
  | "chargeback"
  | "chargeback.won";
export type StripeVerifiedEvent =
  | {
      kind: "ignored";
      eventId: string;
      eventType: string;
      signedAt: number;
      digest: string;
    }
  | {
      kind: StripeFinancialEventKind;
      eventId: string;
      eventType: string;
      providerSessionId: string | null;
      providerPaymentId: string | null;
      /**
       * The charge (refund) or dispute (chargeback) the event describes. Keys
       * reversal amounts, because charge.refunded reports a running total.
       */
      providerObjectId?: string | null;
      internalSessionId: string | null;
      workspaceId: string | null;
      invoiceId: string | null;
      account: string | null;
      amountCents: number;
      currency: string;
      occurredAt: string;
      signedAt: number;
      digest: string;
      livemode: false;
    };
export type StripeVerification = { verified: StripeVerifiedEvent } | { error: 400 | 401 };
export type StripeWebhookOutcome = "settled" | "failed" | "review" | "duplicate" | "conflict";
export type StripeCheckoutAdapter = {
  readonly provider: "stripe";
  readonly mode: "stripe_test";
  readonly account: string;
  createHostedCheckout(input: StripeHostedSessionInput): Promise<StripeHostedSessionCreated>;
  retrieveHostedCheckout(input: {
    providerSessionId: string;
    expected: StripeSessionBinding;
  }): Promise<StripeSessionSnapshot>;
  /**
   * Expires an open hosted session at Stripe so a superseded quote can no
   * longer be paid. Resolves only when Stripe reports the session expired.
   */
  expireHostedCheckout(input: {
    providerSessionId: string;
    expected: StripeSessionBinding;
  }): Promise<{ state: "expired" }>;
  verifyWebhook(bytes: Uint8Array, headers: Headers, now: Date): StripeVerification;
};
type MockAdapter = NonNullable<ReturnType<typeof mockCheckout>>;
export type BillingRuntime =
  | { mode: "mock"; adapter: MockAdapter }
  | { mode: "stripe_test"; adapter: StripeCheckoutAdapter }
  | { mode: "disabled"; adapter: null };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safePublicOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== "/" ||
      url.hostname === "kossilon-hub.vercel.app" ||
      !url.hostname.includes(".")
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function stripeCheckoutUrl(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.hostname !== "checkout.stripe.com" ||
      url.username ||
      url.password
    )
      return null;
    return url.href;
  } catch {
    return null;
  }
}

function metadataValue(metadata: unknown, key: string): string | null {
  if (!record(metadata)) return null;
  const value = metadata[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= 120 ? trimmed : null;
}

function optionalPaymentId(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string" || !paymentPattern.test(value)) return null;
  return value;
}

function amount(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= maxAmountCents
    ? value
    : null;
}

function normalizedCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const upper = value.toUpperCase();
  return currencyPattern.test(upper) ? upper : null;
}

function parseStripeSignature(
  header: string | null,
): { timestamp: number; signatures: Buffer[] } | null {
  if (!header || header.length > 2048) return null;
  let timestamp: number | null = null;
  const signatures: Buffer[] = [];
  for (const part of header.split(",")) {
    const separator = part.indexOf("=");
    if (separator <= 0) continue;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (key === "t") {
      if (!/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) {
      signatures.push(Buffer.from(value, "hex"));
    }
  }
  if (timestamp === null || !Number.isSafeInteger(timestamp) || signatures.length === 0)
    return null;
  return { timestamp, signatures };
}

function signedEvent(input: {
  event: Record<string, unknown>;
  digest: string;
  signedAt: number;
  eventType: string;
}): StripeVerifiedEvent {
  return {
    kind: "ignored",
    eventId: String(input.event.id),
    eventType: input.eventType,
    signedAt: input.signedAt,
    digest: input.digest,
  };
}

export function createStripeCheckoutAdapter(
  input: { env: Environment } & StripeRuntimeOptions,
): StripeCheckoutAdapter | null {
  const env = input.env;
  const secretKey = env.BILLING_STRIPE_SECRET_KEY?.trim() ?? "";
  const webhookSecret = env.BILLING_STRIPE_WEBHOOK_SECRET?.trim() ?? "";
  const account = env.BILLING_STRIPE_ACCOUNT_ID?.trim() ?? "";
  if (
    env.VERCEL_ENV !== "preview" ||
    env.VERCEL_TARGET_ENV === "production" ||
    env.BILLING_CHECKOUT_MODE !== "stripe_test" ||
    !testSecretKey.test(secretKey) ||
    !webhookSecretPattern.test(webhookSecret) ||
    !accountPattern.test(account) ||
    !safePublicOrigin(env.BILLING_PUBLIC_ORIGIN)
  )
    return null;
  const publicOrigin = safePublicOrigin(env.BILLING_PUBLIC_ORIGIN)!;
  const shared = [
    env.BILLING_MOCK_SECRET,
    env.TRUST_RECOVERY_SECRET,
    env.NEON_AUTH_COOKIE_SECRET,
    env.CRON_SECRET,
    env.DOCUMENT_SCANNER_API_KEY,
    env.R2_SECRET_ACCESS_KEY,
    env.KOSSILON_LIVE_EMAIL_API_KEY,
    env.RESEND_API_KEY,
  ].some((value) => value?.trim() === secretKey || value?.trim() === webhookSecret);
  if (shared) return null;
  const fetchImpl = input.fetch ?? fetch;
  const apiBase = (input.apiBase ?? "https://api.stripe.com/v1").replace(/\/+$/, "");
  const now = input.now ?? (() => new Date());

  async function requestJson(path: string, init: RequestInit): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await fetchImpl(`${apiBase}${path}`, {
        ...init,
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
    } catch {
      throw new Error("Stripe API transport failed");
    }
    if (!response.ok) throw new Error(`Stripe API returned HTTP ${response.status}`);
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new Error("Stripe API returned invalid JSON");
    }
    if (!record(body)) throw new Error("Stripe API returned invalid object");
    return body;
  }

  function validateSession(
    raw: Record<string, unknown>,
    expected: StripeSessionBinding,
    requestedId?: string,
  ) {
    if (raw.object !== "checkout.session" || raw.livemode !== false || raw.mode !== "payment")
      throw new Error("Stripe returned an invalid test-mode Checkout Session");
    if (typeof raw.id !== "string" || !sessionPattern.test(raw.id))
      throw new Error("Stripe returned an invalid test-mode Checkout Session");
    if (requestedId && raw.id !== requestedId)
      throw new Error("Stripe returned a different Checkout Session");
    if (raw.client_reference_id !== expected.sessionId)
      throw new Error("Stripe Checkout Session binding mismatch");
    if (
      amount(raw.amount_total) !== expected.amountCents ||
      normalizedCurrency(raw.currency) !== "HKD"
    )
      throw new Error("Stripe Checkout Session amount or currency mismatch");
    const metadata = raw.metadata;
    if (
      !record(metadata) ||
      metadata.kossilon_session_id !== expected.sessionId ||
      metadata.kossilon_workspace_id !== expected.workspaceId ||
      metadata.kossilon_invoice_id !== expected.invoiceId ||
      metadata.kossilon_provider_account !== expected.account
    )
      throw new Error("Stripe Checkout Session metadata mismatch");
    if (raw.status !== "open" && raw.status !== "complete" && raw.status !== "expired")
      throw new Error("Stripe returned an unknown Checkout Session state");
    if (raw.payment_status !== "paid" && raw.payment_status !== "unpaid")
      throw new Error("Stripe returned an unsupported Checkout Session payment status");
    if (
      typeof raw.expires_at !== "number" ||
      !Number.isSafeInteger(raw.expires_at) ||
      raw.expires_at <= 0
    )
      throw new Error("Stripe returned an invalid Checkout Session expiry");
    const redirectUrl = stripeCheckoutUrl(raw.url);
    const providerPaymentId = optionalPaymentId(raw.payment_intent);
    if (raw.payment_intent != null && !providerPaymentId)
      throw new Error("Stripe returned an invalid payment reference");
    return {
      providerSessionId: raw.id,
      status: raw.status,
      paymentStatus: raw.payment_status,
      redirectUrl,
      providerPaymentId,
      expiresAt: new Date(raw.expires_at * 1000),
    };
  }

  return {
    provider: "stripe",
    mode: "stripe_test",
    account,
    async createHostedCheckout(session) {
      const params = new URLSearchParams();
      params.set("mode", "payment");
      params.set("client_reference_id", session.sessionId);
      params.set("success_url", `${publicOrigin}/admin?billing=return`);
      params.set("cancel_url", `${publicOrigin}/admin?billing=cancel`);
      params.set("line_items[0][quantity]", "1");
      params.set("line_items[0][price_data][currency]", "hkd");
      params.set("line_items[0][price_data][unit_amount]", String(session.amountCents));
      params.set(
        "line_items[0][price_data][product_data][name]",
        `Kossilon invoice ${session.invoiceNumber}`,
      );
      const metadata = {
        kossilon_session_id: session.sessionId,
        kossilon_workspace_id: session.workspaceId,
        kossilon_invoice_id: session.invoiceId,
        kossilon_provider_account: account,
      };
      for (const [key, value] of Object.entries(metadata)) {
        params.set(`metadata[${key}]`, value);
        params.set(`payment_intent_data[metadata][${key}]`, value);
      }
      const raw = await requestJson("/checkout/sessions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${secretKey}`,
          "Content-Type": "application/x-www-form-urlencoded",
          "Idempotency-Key": `kossilon-checkout-${session.sessionId}`,
        },
        body: params.toString(),
      });
      const expected = {
        sessionId: session.sessionId,
        workspaceId: session.workspaceId,
        invoiceId: session.invoiceId,
        amountCents: session.amountCents,
        account,
      };
      const validated = validateSession(raw, expected);
      if (
        validated.status !== "open" ||
        validated.paymentStatus !== "unpaid" ||
        !validated.redirectUrl ||
        validated.expiresAt.getTime() <= now().getTime() ||
        validated.expiresAt.getTime() > now().getTime() + 24 * 60 * 60_000 + 120_000
      )
        throw new Error("Stripe returned an unusable Checkout Session");
      return {
        providerSessionId: validated.providerSessionId,
        redirectUrl: validated.redirectUrl,
        expiresAt: validated.expiresAt,
      };
    },
    async retrieveHostedCheckout({ providerSessionId, expected }) {
      if (!sessionPattern.test(providerSessionId))
        throw new Error("Stripe Checkout Session reference is invalid");
      const raw = await requestJson(`/checkout/sessions/${encodeURIComponent(providerSessionId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${secretKey}` },
      });
      const validated = validateSession(raw, expected, providerSessionId);
      const state: StripeSessionSnapshot["state"] =
        validated.status === "open"
          ? "open"
          : validated.status === "expired"
            ? "expired"
            : validated.paymentStatus === "paid"
              ? "paid"
              : "open";
      if (state === "open" && validated.status === "open" && !validated.redirectUrl)
        throw new Error("Stripe returned no hosted Checkout URL");
      return {
        state,
        providerSessionId: validated.providerSessionId,
        providerPaymentId: validated.providerPaymentId,
        internalSessionId: expected.sessionId,
        workspaceId: expected.workspaceId,
        invoiceId: expected.invoiceId,
        amountCents: expected.amountCents,
        currency: "HKD",
        account: expected.account,
        redirectUrl: validated.status === "open" ? validated.redirectUrl : null,
      };
    },
    async expireHostedCheckout({ providerSessionId, expected }) {
      if (!sessionPattern.test(providerSessionId))
        throw new Error("Stripe Checkout Session reference is invalid");
      const raw = await requestJson(
        `/checkout/sessions/${encodeURIComponent(providerSessionId)}/expire`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${secretKey}`,
            "Content-Type": "application/x-www-form-urlencoded",
            "Idempotency-Key": `kossilon-expire-${expected.sessionId}`,
          },
          body: "",
        },
      );
      const validated = validateSession(raw, expected, providerSessionId);
      if (validated.status !== "expired") throw new Error("Stripe Checkout Session did not expire");
      return { state: "expired" };
    },
    verifyWebhook(bytes, headers, checkedAt) {
      const signature = parseStripeSignature(headers.get("stripe-signature"));
      if (!signature) return { error: 401 };
      const checkedSeconds = Math.floor(checkedAt.getTime() / 1000);
      const age = checkedSeconds - signature.timestamp;
      if (age > signatureToleranceSeconds || age < -futureSignatureToleranceSeconds)
        return { error: 401 };
      const expected = createHmac("sha256", webhookSecret)
        .update(`${signature.timestamp}.`)
        .update(bytes)
        .digest();
      if (!signature.signatures.some((candidate) => timingSafeEqual(candidate, expected)))
        return { error: 401 };
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        return { error: 400 };
      }
      if (
        !record(raw) ||
        raw.object !== "event" ||
        typeof raw.id !== "string" ||
        !eventPattern.test(raw.id) ||
        raw.id.length > 100 ||
        typeof raw.type !== "string" ||
        raw.type.length === 0 ||
        raw.type.length > 120 ||
        typeof raw.created !== "number" ||
        !Number.isSafeInteger(raw.created) ||
        raw.created <= 0 ||
        raw.livemode !== false ||
        !record(raw.data) ||
        !record(raw.data.object)
      )
        return { error: 400 };
      const eventType = raw.type;
      const digest = createHash("sha256").update(bytes).digest("hex");
      const signedAt = signature.timestamp * 1000;
      const occurredAt = new Date(raw.created * 1000).toISOString();
      const eventId = raw.id;
      const ignored = () => ({
        verified: signedEvent({ event: raw, digest, signedAt, eventType }),
      });
      if (eventType === "checkout.session.expired" || eventType === "payment_intent.succeeded") {
        return ignored();
      }
      let kind: StripeFinancialEventKind;
      let providerSessionId: string | null = null;
      let providerPaymentId: string | null = null;
      let providerObjectId: string | null = null;
      let internalSessionId: string | null = null;
      let workspaceId: string | null = null;
      let invoiceId: string | null = null;
      let eventAccount: string | null = null;
      let eventAmount: number | null = null;
      let eventCurrency: string | null = null;
      const obj = raw.data.object;
      if (
        eventType === "checkout.session.completed" ||
        eventType === "checkout.session.async_payment_succeeded" ||
        eventType === "checkout.session.async_payment_failed"
      ) {
        if (
          obj.object !== "checkout.session" ||
          typeof obj.id !== "string" ||
          !sessionPattern.test(obj.id)
        )
          return { error: 400 };
        if (eventType === "checkout.session.completed" && obj.payment_status !== "paid") {
          if (obj.payment_status === "unpaid") return ignored();
          return { error: 400 };
        }
        if (
          eventType === "checkout.session.async_payment_succeeded" &&
          obj.payment_status !== "paid"
        )
          return { error: 400 };
        if (obj.payment_intent != null && optionalPaymentId(obj.payment_intent) === null)
          return { error: 400 };
        kind =
          eventType === "checkout.session.async_payment_failed"
            ? "payment.failed"
            : "payment.succeeded";
        providerSessionId = obj.id;
        providerPaymentId = optionalPaymentId(obj.payment_intent);
        eventAmount = amount(obj.amount_total);
        eventCurrency = normalizedCurrency(obj.currency);
        internalSessionId = metadataValue(obj.metadata, "kossilon_session_id");
        workspaceId = metadataValue(obj.metadata, "kossilon_workspace_id");
        invoiceId = metadataValue(obj.metadata, "kossilon_invoice_id");
        eventAccount = metadataValue(obj.metadata, "kossilon_provider_account");
      } else if (eventType === "payment_intent.payment_failed") {
        if (
          obj.object !== "payment_intent" ||
          typeof obj.id !== "string" ||
          !paymentPattern.test(obj.id)
        )
          return { error: 400 };
        kind = "payment.failed";
        providerPaymentId = obj.id;
        eventAmount = amount(obj.amount);
        eventCurrency = normalizedCurrency(obj.currency);
        internalSessionId = metadataValue(obj.metadata, "kossilon_session_id");
        workspaceId = metadataValue(obj.metadata, "kossilon_workspace_id");
        invoiceId = metadataValue(obj.metadata, "kossilon_invoice_id");
        eventAccount = metadataValue(obj.metadata, "kossilon_provider_account");
      } else if (
        eventType === "charge.refunded" ||
        eventType === "charge.dispute.created" ||
        eventType === "charge.dispute.closed"
      ) {
        // Only a win returns the money. A lost dispute stays reversed, and a
        // closed inquiry (warning_closed) never took anything.
        if (eventType === "charge.dispute.closed" && obj.status !== "won") return ignored();
        kind =
          eventType === "charge.refunded"
            ? "refund.succeeded"
            : eventType === "charge.dispute.created"
              ? "chargeback"
              : "chargeback.won";
        providerPaymentId = optionalPaymentId(obj.payment_intent);
        providerObjectId =
          typeof obj.id === "string" && /^[A-Za-z0-9_]{1,200}$/.test(obj.id) ? obj.id : null;
        // The dispute id is what says which chargeback to restore.
        if (kind === "chargeback.won" && !providerObjectId) return { error: 400 };
        eventAmount = amount(eventType === "charge.refunded" ? obj.amount_refunded : obj.amount);
        eventCurrency = normalizedCurrency(obj.currency);
        internalSessionId = metadataValue(obj.metadata, "kossilon_session_id");
        workspaceId = metadataValue(obj.metadata, "kossilon_workspace_id");
        invoiceId = metadataValue(obj.metadata, "kossilon_invoice_id");
        eventAccount = metadataValue(obj.metadata, "kossilon_provider_account") ?? account;
      } else {
        return ignored();
      }
      if (eventAmount === null || eventCurrency === null) return { error: 400 };
      return {
        verified: {
          kind,
          eventId,
          eventType,
          providerSessionId,
          providerPaymentId,
          ...(providerObjectId ? { providerObjectId } : {}),
          internalSessionId,
          workspaceId,
          invoiceId,
          account: eventAccount,
          amountCents: eventAmount,
          currency: eventCurrency,
          occurredAt,
          signedAt,
          digest,
          livemode: false,
        },
      };
    },
  };
}

export function billingRuntime(
  env: Environment = process.env,
  options: StripeRuntimeOptions = {},
): BillingRuntime {
  if (env.BILLING_CHECKOUT_MODE === "stripe_test") {
    const adapter = createStripeCheckoutAdapter({ env, ...options });
    return adapter ? { mode: "stripe_test", adapter } : { mode: "disabled", adapter: null };
  }
  if (env.BILLING_CHECKOUT_MODE === "mock") {
    const adapter = mockCheckout(env);
    return adapter ? { mode: "mock", adapter } : { mode: "disabled", adapter: null };
  }
  return { mode: "disabled", adapter: null };
}

export async function stripeWebhook(
  request: Request,
  adapter: StripeCheckoutAdapter | null,
  now: () => Date,
  store: (
    event: Extract<StripeVerifiedEvent, { kind: StripeFinancialEventKind }>,
  ) => Promise<StripeWebhookOutcome>,
): Promise<Response> {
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
    const bytes = await readLimited(request, webhookBodyLimit);
    if (!bytes) return result(413);
    const verification = adapter.verifyWebhook(bytes, request.headers, now());
    if ("error" in verification) return result(verification.error);
    if (verification.verified.kind === "ignored") return result(200);
    let outcome: StripeWebhookOutcome;
    try {
      outcome = await store(verification.verified);
    } catch {
      return result(503);
    }
    return result(
      outcome === "settled" || outcome === "failed"
        ? 201
        : outcome === "review"
          ? 202
          : outcome === "conflict"
            ? 409
            : 200,
    );
  } catch {
    return result(400);
  }
}
