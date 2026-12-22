import { createHmac, randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  billingRuntime,
  createStripeCheckoutAdapter,
  stripeWebhook,
  type StripeCheckoutAdapter,
} from "./provider-checkout";

const now = new Date("2026-12-17T04:00:00.000Z");
const nowSeconds = Math.floor(now.getTime() / 1000);
const secretKey = ["sk", "test"].join("_") + "_offline_fixture_0123456789";
const restrictedKey = ["rk", "test"].join("_") + "_offline_fixture_0123456789";
const claimableSandboxKey = ["rkcs", "test"].join("_") + "_offline_fixture_0123456789";
const liveKey = ["sk", "live"].join("_") + "_offline_fixture_0123456789";
const restrictedLiveKey = ["rk", "live"].join("_") + "_offline_fixture_0123456789";
const webhookSecret = "whsec_" + "offline_fixture_0123456789";
const otherWebhookSecret = "whsec_" + "other_fixture_0123456789";
const account = "acct_offline_test_1234";
const origin = "https://alpha-staging.example.invalid";
const baseEnv: Record<string, string | undefined> = {
  VERCEL_ENV: "preview",
  VERCEL_TARGET_ENV: undefined,
  BILLING_CHECKOUT_MODE: "stripe_test",
  BILLING_STRIPE_SECRET_KEY: secretKey,
  BILLING_STRIPE_WEBHOOK_SECRET: webhookSecret,
  BILLING_STRIPE_ACCOUNT_ID: account,
  BILLING_PUBLIC_ORIGIN: origin,
};
const sessionId = randomUUID();
const workspaceId = randomUUID();
const invoiceId = randomUUID();
const providerSessionId = "cs_test_offline_0123456789";
const providerPaymentId = "pi_test_offline_0123456789";
const metadata = {
  kossilon_session_id: sessionId,
  kossilon_workspace_id: workspaceId,
  kossilon_invoice_id: invoiceId,
  kossilon_provider_account: account,
};

function adapterWith(
  fetchImpl: typeof fetch,
  env: Record<string, string | undefined> = baseEnv,
): StripeCheckoutAdapter {
  const adapter = createStripeCheckoutAdapter({
    env,
    fetch: fetchImpl,
    apiBase: "https://api.stripe.test/v1",
    now: () => now,
  });
  expect(adapter).not.toBeNull();
  return adapter!;
}

function checkoutSession(overrides: Record<string, unknown> = {}) {
  return {
    id: providerSessionId,
    object: "checkout.session",
    livemode: false,
    mode: "payment",
    status: "open",
    payment_status: "unpaid",
    amount_total: 50000,
    currency: "hkd",
    client_reference_id: sessionId,
    metadata,
    payment_intent: null,
    expires_at: nowSeconds + 1800,
    url: "https://checkout.stripe.com/c/pay/cs_test_offline_0123456789",
    ...overrides,
  };
}

function signedHeader(body: string, timestamp = nowSeconds, secret = webhookSecret) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return `t=${timestamp},v1=${signature}`;
}

function stripeEvent(
  type: string,
  object: Record<string, unknown>,
  overrides: Record<string, unknown> = {},
) {
  return JSON.stringify({
    id: "evt_offline_0123456789",
    object: "event",
    api_version: "2025-12-15.clover",
    created: nowSeconds,
    livemode: false,
    type,
    data: { object },
    ...overrides,
  });
}

describe("H4B.1 offline Stripe test-mode runtime", () => {
  it("accepts only preview stripe_test with test-prefixed provider credentials", () => {
    expect(
      createStripeCheckoutAdapter({
        env: { ...baseEnv, BILLING_STRIPE_SECRET_KEY: restrictedKey },
        now: () => now,
      }),
    ).not.toBeNull();
    expect(
      createStripeCheckoutAdapter({
        env: { ...baseEnv, BILLING_STRIPE_SECRET_KEY: claimableSandboxKey },
        now: () => now,
      }),
    ).not.toBeNull();
    for (const patch of [
      { VERCEL_ENV: "production" },
      { VERCEL_TARGET_ENV: "production" },
      { VERCEL_ENV: undefined },
      { BILLING_CHECKOUT_MODE: "mock" },
      { BILLING_CHECKOUT_MODE: "live" },
      { BILLING_CHECKOUT_MODE: undefined },
      { BILLING_STRIPE_SECRET_KEY: undefined },
      { BILLING_STRIPE_SECRET_KEY: liveKey },
      { BILLING_STRIPE_SECRET_KEY: restrictedLiveKey },
      { BILLING_STRIPE_SECRET_KEY: "short" },
      { BILLING_STRIPE_WEBHOOK_SECRET: undefined },
      { BILLING_STRIPE_WEBHOOK_SECRET: "not-a-webhook-secret" },
      { BILLING_STRIPE_ACCOUNT_ID: "not-an-account" },
      { BILLING_PUBLIC_ORIGIN: "http://alpha-staging.example.invalid" },
      { BILLING_PUBLIC_ORIGIN: "https://kossilon-hub.vercel.app" },
      {
        BILLING_PUBLIC_ORIGIN: "https://user:" + "staginguser" + "@alpha-staging.example.invalid",
      },
      { BILLING_PUBLIC_ORIGIN: `${origin}/nested` },
    ]) {
      expect(
        createStripeCheckoutAdapter({ env: { ...baseEnv, ...patch }, now: () => now }),
      ).toBeNull();
    }
  });

  it("fails closed in stripe_test mode instead of falling back to an enabled mock", () => {
    const env = {
      ...baseEnv,
      BILLING_MOCK_SECRET: "m".repeat(48),
      BILLING_STRIPE_SECRET_KEY: liveKey,
    };
    expect(billingRuntime(env)).toEqual({ mode: "disabled", adapter: null });
    expect(
      billingRuntime({
        ...baseEnv,
        BILLING_CHECKOUT_MODE: "mock",
        BILLING_MOCK_SECRET: "m".repeat(48),
      }).mode,
    ).toBe("mock");
  });

  it("creates a hosted Stripe test Checkout Session with bound metadata and idempotency", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Response.json(checkoutSession());
    }) as unknown as typeof fetch;
    const adapter = adapterWith(fetchImpl);
    const result = await adapter.createHostedCheckout({
      sessionId,
      workspaceId,
      invoiceId,
      invoiceNumber: "INV-20261217-ABCD1234",
      amountCents: 50000,
    });
    expect(result).toEqual({
      providerSessionId,
      redirectUrl: "https://checkout.stripe.com/c/pay/cs_test_offline_0123456789",
      expiresAt: new Date((nowSeconds + 1800) * 1000),
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.stripe.test/v1/checkout/sessions");
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.redirect).toBe("error");
    expect(new Headers(calls[0].init?.headers).get("idempotency-key")).toBe(
      `kossilon-checkout-${sessionId}`,
    );
    expect(new Headers(calls[0].init?.headers).get("authorization")).toBe(`Bearer ${secretKey}`);
    const body = new URLSearchParams(String(calls[0].init?.body));
    expect(body.get("mode")).toBe("payment");
    expect(body.get("client_reference_id")).toBe(sessionId);
    expect(body.get("line_items[0][price_data][currency]")).toBe("hkd");
    expect(body.get("line_items[0][price_data][unit_amount]")).toBe("50000");
    expect(body.get("line_items[0][price_data][product_data][name]")).toContain(
      "INV-20261217-ABCD1234",
    );
    expect(body.get("success_url")).toBe(`${origin}/admin?billing=return`);
    expect(body.get("cancel_url")).toBe(`${origin}/admin?billing=cancel`);
    for (const [key, value] of Object.entries(metadata)) {
      expect(body.get(`metadata[${key}]`)).toBe(value);
      expect(body.get(`payment_intent_data[metadata][${key}]`)).toBe(value);
    }
  });

  it("refuses provider responses that leave test mode or change the bound amount", async () => {
    for (const response of [
      checkoutSession({ livemode: true }),
      checkoutSession({ amount_total: 49999 }),
      checkoutSession({ currency: "usd" }),
      checkoutSession({ metadata: { ...metadata, kossilon_session_id: randomUUID() } }),
      checkoutSession({ id: "cs_" + "live_0123456789" }),
      checkoutSession({ url: "https://evil.example.invalid/pay" }),
      checkoutSession({ status: "complete" }),
    ]) {
      const adapter = adapterWith(
        vi.fn(async () => Response.json(response)) as unknown as typeof fetch,
      );
      await expect(
        adapter.createHostedCheckout({
          sessionId,
          workspaceId,
          invoiceId,
          invoiceNumber: "INV-20261217-ABCD1234",
          amountCents: 50000,
        }),
      ).rejects.toThrow(/Stripe/);
    }
    const unavailable = adapterWith(
      vi.fn(async () => new Response("error", { status: 502 })) as unknown as typeof fetch,
    );
    await expect(
      unavailable.createHostedCheckout({
        sessionId,
        workspaceId,
        invoiceId,
        invoiceNumber: "INV-20261217-ABCD1234",
        amountCents: 50000,
      }),
    ).rejects.toThrow(/HTTP 502/);
  });

  it("retrieves authoritative test-mode state without accepting a mismatched object", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request) => {
      calls.push(String(url));
      return Response.json(
        checkoutSession({
          status: "complete",
          payment_status: "paid",
          payment_intent: providerPaymentId,
        }),
      );
    }) as unknown as typeof fetch;
    const adapter = adapterWith(fetchImpl);
    const expected = { sessionId, workspaceId, invoiceId, amountCents: 50000, account };
    const snapshot = await adapter.retrieveHostedCheckout({
      providerSessionId,
      expected,
    });
    expect(snapshot).toMatchObject({
      state: "paid",
      providerPaymentId,
      amountCents: 50000,
      currency: "HKD",
      account,
      internalSessionId: sessionId,
      redirectUrl: null,
    });
    expect(calls).toEqual([`https://api.stripe.test/v1/checkout/sessions/${providerSessionId}`]);
    const mismatched = adapterWith(
      vi.fn(async () =>
        Response.json(checkoutSession({ amount_total: 1 })),
      ) as unknown as typeof fetch,
    );
    await expect(
      mismatched.retrieveHostedCheckout({ providerSessionId, expected }),
    ).rejects.toThrow(/Stripe/);
  });

  it("expires a superseded hosted session at Stripe with a bound, idempotent request", async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return Response.json(checkoutSession({ status: "expired", url: null }));
    }) as unknown as typeof fetch;
    const adapter = adapterWith(fetchImpl);
    const expected = { sessionId, workspaceId, invoiceId, amountCents: 50000, account };

    await expect(adapter.expireHostedCheckout({ providerSessionId, expected })).resolves.toEqual({
      state: "expired",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      `https://api.stripe.test/v1/checkout/sessions/${providerSessionId}/expire`,
    );
    expect(calls[0].init?.method).toBe("POST");
    const headers = new Headers(calls[0].init?.headers);
    expect(headers.get("idempotency-key")).toBe(`kossilon-expire-${sessionId}`);
    expect(headers.get("authorization")).toBe(`Bearer ${secretKey}`);
  });

  it("refuses to treat a failed or mismatched expiry as done", async () => {
    const expected = { sessionId, workspaceId, invoiceId, amountCents: 50000, account };
    const rejected = adapterWith(
      vi.fn(async () => new Response("{}", { status: 400 })) as unknown as typeof fetch,
    );
    await expect(rejected.expireHostedCheckout({ providerSessionId, expected })).rejects.toThrow(
      /HTTP 400/,
    );
    const stillOpen = adapterWith(
      vi.fn(async () => Response.json(checkoutSession())) as unknown as typeof fetch,
    );
    await expect(stillOpen.expireHostedCheckout({ providerSessionId, expected })).rejects.toThrow(
      /did not expire/,
    );
  });

  it("verifies the exact signed bytes and normalizes paid checkout success", () => {
    const adapter = adapterWith(vi.fn() as unknown as typeof fetch);
    const object = {
      id: providerSessionId,
      object: "checkout.session",
      status: "complete",
      payment_status: "paid",
      amount_total: 50000,
      currency: "hkd",
      payment_intent: providerPaymentId,
      metadata,
    };
    const body = stripeEvent("checkout.session.completed", object);
    const result = adapter.verifyWebhook(
      new TextEncoder().encode(body),
      new Headers({ "stripe-signature": signedHeader(body) }),
      now,
    );
    expect(result).toMatchObject({
      verified: {
        kind: "payment.succeeded",
        eventId: "evt_offline_0123456789",
        eventType: "checkout.session.completed",
        providerSessionId,
        providerPaymentId,
        internalSessionId: sessionId,
        workspaceId,
        invoiceId,
        account,
        amountCents: 50000,
        currency: "HKD",
        occurredAt: now.toISOString(),
        signedAt: now.getTime(),
      },
    });
    if ("verified" in result) expect(result.verified.digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects tampered, stale, malformed and livemode events before persistence", () => {
    const adapter = adapterWith(vi.fn() as unknown as typeof fetch);
    const body = stripeEvent("checkout.session.completed", {
      id: providerSessionId,
      object: "checkout.session",
      status: "complete",
      payment_status: "paid",
      amount_total: 50000,
      currency: "hkd",
      payment_intent: providerPaymentId,
      metadata,
    });
    const bytes = new TextEncoder().encode(body);
    const check = (raw: Uint8Array, header: string) =>
      adapter.verifyWebhook(raw, new Headers({ "stripe-signature": header }), now);
    expect(check(new TextEncoder().encode(body + " "), signedHeader(body))).toEqual({ error: 401 });
    expect(check(bytes, signedHeader(body, nowSeconds - 301))).toEqual({ error: 401 });
    expect(check(bytes, signedHeader(body, nowSeconds + 6))).toEqual({ error: 401 });
    expect(check(bytes, "t=not-a-number,v1=abc")).toEqual({ error: 401 });
    expect(check(bytes, signedHeader(body, nowSeconds, otherWebhookSecret))).toEqual({
      error: 401,
    });
    const live = stripeEvent(
      "checkout.session.completed",
      {
        id: providerSessionId,
        object: "checkout.session",
        status: "complete",
        payment_status: "paid",
        amount_total: 50000,
        currency: "hkd",
        payment_intent: providerPaymentId,
        metadata,
      },
      { livemode: true },
    );
    expect(check(new TextEncoder().encode(live), signedHeader(live))).toEqual({ error: 400 });
    expect(check(new TextEncoder().encode("{bad"), signedHeader("{bad"))).toEqual({ error: 400 });
  });

  it("normalizes async failure, partial refund, dispute and ignored provider events", () => {
    const adapter = adapterWith(vi.fn() as unknown as typeof fetch);
    const verify = (body: string) =>
      adapter.verifyWebhook(
        new TextEncoder().encode(body),
        new Headers({ "stripe-signature": signedHeader(body) }),
        now,
      );
    const failed = verify(
      stripeEvent("checkout.session.async_payment_failed", {
        id: providerSessionId,
        object: "checkout.session",
        status: "complete",
        payment_status: "unpaid",
        amount_total: 50000,
        currency: "hkd",
        metadata,
      }),
    );
    expect(failed).toMatchObject({
      verified: { kind: "payment.failed", amountCents: 50000, internalSessionId: sessionId },
    });
    const refund = verify(
      stripeEvent("charge.refunded", {
        id: "ch_test_offline_1234",
        object: "charge",
        payment_intent: providerPaymentId,
        amount_refunded: 12000,
        currency: "hkd",
      }),
    );
    expect(refund).toMatchObject({
      verified: {
        kind: "refund.succeeded",
        eventType: "charge.refunded",
        providerPaymentId,
        internalSessionId: null,
        amountCents: 12000,
        currency: "HKD",
        account,
      },
    });
    const dispute = verify(
      stripeEvent("charge.dispute.created", {
        id: "dp_test_offline_1234",
        object: "dispute",
        payment_intent: providerPaymentId,
        amount: 50000,
        currency: "hkd",
      }),
    );
    expect(dispute).toMatchObject({
      verified: {
        kind: "chargeback",
        eventType: "charge.dispute.created",
        providerPaymentId,
        amountCents: 50000,
      },
    });
    const closedDispute = (overrides: Record<string, unknown>) =>
      verify(
        stripeEvent("charge.dispute.closed", {
          id: "dp_test_offline_1234",
          object: "dispute",
          payment_intent: providerPaymentId,
          amount: 50000,
          currency: "hkd",
          status: "won",
          ...overrides,
        }),
      );
    expect(closedDispute({})).toMatchObject({
      verified: {
        kind: "chargeback.won",
        eventType: "charge.dispute.closed",
        providerPaymentId,
        providerObjectId: "dp_test_offline_1234",
        amountCents: 50000,
        currency: "HKD",
        account,
      },
    });
    // Only a win gives the money back. Every other ending changes nothing here.
    for (const status of ["lost", "warning_closed", "charge_refunded", "WON", null, undefined])
      expect(closedDispute({ status })).toMatchObject({ verified: { kind: "ignored" } });
    // Without the dispute id there is no telling which chargeback to restore.
    for (const id of [undefined, "", "dp bad id"])
      expect(closedDispute({ id })).toEqual({ error: 400 });
    expect(closedDispute({ amount: "50000" })).toEqual({ error: 400 });
    const ignored = verify(stripeEvent("payment_intent.succeeded", { id: providerPaymentId }));
    expect(ignored).toMatchObject({
      verified: { kind: "ignored", eventId: "evt_offline_0123456789" },
    });
  });

  it("maps Stripe webhook transport and disposition outcomes without calling storage for ignored or invalid requests", async () => {
    const adapter = adapterWith(vi.fn() as unknown as typeof fetch);
    const store = vi.fn();
    const request = (body: string, contentType = "application/json") =>
      new Request(`${origin}/api/billing/providers/stripe/webhook`, {
        method: "POST",
        headers: { "content-type": contentType, "stripe-signature": signedHeader(body) },
        body,
      });
    const paidBody = stripeEvent("checkout.session.completed", {
      id: providerSessionId,
      object: "checkout.session",
      status: "complete",
      payment_status: "paid",
      amount_total: 50000,
      currency: "hkd",
      payment_intent: providerPaymentId,
      metadata,
    });
    expect((await stripeWebhook(request(paidBody), null, () => now, store)).status).toBe(404);
    expect(
      (
        await stripeWebhook(
          new Request(`${origin}/api/billing/providers/stripe/webhook`, { method: "GET" }),
          adapter,
          () => now,
          store,
        )
      ).status,
    ).toBe(405);
    expect(
      (await stripeWebhook(request(paidBody, "text/plain"), adapter, () => now, store)).status,
    ).toBe(415);
    expect(
      (await stripeWebhook(request("x".repeat(262145)), adapter, () => now, store)).status,
    ).toBe(413);
    const badSignature = new Request(`${origin}/api/billing/providers/stripe/webhook`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "stripe-signature": "t=1,v1=" + "0".repeat(64),
      },
      body: paidBody,
    });
    expect((await stripeWebhook(badSignature, adapter, () => now, store)).status).toBe(401);
    expect(store).not.toHaveBeenCalled();
    const ignored = stripeEvent("payment_intent.succeeded", { id: providerPaymentId });
    expect((await stripeWebhook(request(ignored), adapter, () => now, store)).status).toBe(200);
    expect(store).not.toHaveBeenCalled();
    for (const [outcome, status] of [
      ["settled", 201],
      ["failed", 201],
      ["duplicate", 200],
      ["review", 202],
      ["conflict", 409],
    ] as const) {
      store.mockResolvedValueOnce(outcome);
      expect((await stripeWebhook(request(paidBody), adapter, () => now, store)).status).toBe(
        status,
      );
    }
    store.mockRejectedValueOnce(new Error("database unavailable"));
    expect((await stripeWebhook(request(paidBody), adapter, () => now, store)).status).toBe(503);
  });
});
