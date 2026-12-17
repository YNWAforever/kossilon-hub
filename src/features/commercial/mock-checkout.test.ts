import { createHmac, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { summarizeInvoice } from "./collections";
import { checkoutCommand } from "./commands";
import { mockCheckout, mockWebhook } from "./mock-checkout";

const now = new Date("2026-12-17T02:00:00.000Z");
const secret = randomUUID();
const env = { VERCEL_ENV: "preview", BILLING_CHECKOUT_MODE: "mock", BILLING_MOCK_SECRET: secret };
const event = {
  provider: "mock",
  id: "event_abc",
  kind: "payment.succeeded",
  workspaceId: randomUUID(),
  account: "mock-firm-alpha",
  sessionId: randomUUID(),
  invoiceNumber: "INV-20261217-AAAA1111",
  amountCents: 8000,
  currency: "HKD",
  occurredAt: now.toISOString(),
};
const body = JSON.stringify(event);
function request(payload = body, timestamp = now.getTime(), signed = payload) {
  const signature = createHmac("sha256", secret).update(`${timestamp}.${signed}`).digest("hex");
  return new Request("https://billing.example.invalid/api/billing/mock", {
    method: "POST",
    body: payload,
    headers: {
      "content-type": "application/json",
      "x-mock-time": String(timestamp),
      "x-mock-signature": signature,
    },
  });
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("preview-only mock checkout", () => {
  it("separates mock settlement from reviewed manual payments in the same available balance", () => {
    expect(
      summarizeInvoice(
        { amountCents: 10000, dueDate: "2026-12-20", voidedAt: null },
        [{ status: "approved", amountCents: 1000 }],
        [{ amountCents: 1000 }],
        "2026-12-17",
        8000,
      ),
    ).toMatchObject({
      approvedCents: 1000,
      simulatedCents: 8000,
      availableToRecordCents: 0,
      outstandingCents: 0,
      status: "paid",
    });
  });
  it("refuses live targets, missing opt-in and secret reuse", () => {
    for (const patch of [
      { VERCEL_ENV: "production" },
      { VERCEL_TARGET_ENV: "production" },
      { VERCEL_ENV: undefined },
      { BILLING_CHECKOUT_MODE: "live" },
      { BILLING_CHECKOUT_MODE: undefined },
      { BILLING_MOCK_SECRET: "weak" },
      { TRUST_RECOVERY_SECRET: secret },
      { NEON_AUTH_COOKIE_SECRET: secret },
      { KOSSILON_LIVE_EMAIL_API_KEY: secret },
      { RESEND_API_KEY: secret },
    ]) {
      expect(mockCheckout({ ...env, ...patch })).toBeNull();
    }
  });
  it("keeps the HTTP route closed in production even with mock bindings", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("BILLING_CHECKOUT_MODE", "mock");
    vi.stubEnv("BILLING_MOCK_SECRET", secret);
    const server = (await import("@/server")).default;
    const response = await server.fetch(request(), {}, {});
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false });
  });
  it("only accepts the invoice and balance confirmation from the browser", () => {
    const data = {
      action: "start",
      invoiceId: randomUUID(),
      idempotencyKey: randomUUID(),
      expectedCents: 8000,
    };
    expect(checkoutCommand.safeParse(data).success).toBe(true);
    for (const extra of [
      { account: "other" },
      { cardNumber: "invalid" },
      { currency: "USD" },
      { redirect: "https://example.invalid" },
    ])
      expect(checkoutCommand.safeParse({ ...data, ...extra }).success).toBe(false);
  });
  it("verifies exact signed bytes and leaves no route to an external transport", async () => {
    const network = vi.fn(() => {
      throw new Error("Outbound request");
    });
    vi.stubGlobal("fetch", network);
    const store = vi.fn(async () => "settled" as const);
    const response = await mockWebhook(request(), mockCheckout(env), () => now, store);
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ ok: true });
    expect(store).toHaveBeenCalledWith(
      expect.objectContaining({ event, digest: expect.stringMatching(/^[0-9a-f]{64}$/) }),
    );
    expect(network).not.toHaveBeenCalled();
  });
  it("refuses malformed, oversized, altered, stale and future requests before persistence", async () => {
    const store = vi.fn();
    for (const [req, status] of [
      [request(body + " ", now.getTime(), body), 401],
      [request(body, now.getTime() - 300001), 401],
      [request(body, now.getTime() + 1), 401],
      [request("bad"), 400],
      [request("x".repeat(8193)), 413],
      [request(JSON.stringify({ ...event, provider: "stripe" })), 400],
      [request(JSON.stringify({ ...event, unexpected: true })), 400],
      [new Request("https://billing.example.invalid"), 405],
      [new Request("https://billing.example.invalid", { method: "POST", body: "text" }), 415],
    ] as const) {
      expect((await mockWebhook(req, mockCheckout(env), () => now, store)).status).toBe(status);
    }
    expect((await mockWebhook(request(), null, () => now, store)).status).toBe(404);
    expect(store).not.toHaveBeenCalled();
  });
});
