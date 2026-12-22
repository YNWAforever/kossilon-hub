import { createHash, createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  readCheckout,
  readInvoiceLedger,
  recordVerifiedStripeEvent,
  type StripeFinancialEvent,
} from "./checkout-repository";
import { createCommercialRepository, handleStripeCheckoutWebhook } from "./repository";

const url = process.env.TEST_DATABASE_URL;
const database = url ? createSqlClient(url, { max: 1 }) : null;
const now = new Date("2026-12-17T04:00:00.000Z");
const nowSeconds = Math.floor(now.getTime() / 1000);
const firm = "h4b1-provider";
const issuer = "https://issuer.example.invalid/auth";
const secretKey = ["sk", "test"].join("_") + "_offline_integration_0123456789";
const webhookSecret = "whsec_" + "offline_integration_0123456789";
const providerAccount = "acct_offline_integration_1234";
const publicOrigin = "https://alpha-staging.example.invalid";
const providerSessionId = "cs_test_integration_00000001";
const providerPaymentId = "pi_test_integration_00000001";

afterAll(async () => {
  await database?.end();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

type Fixture = {
  workspaceId: string;
  teamId: string;
  adminId: string;
  admin: AuthenticatedActor;
  invoiceId: string;
  invoiceNumber: string;
  branch: string;
  stripeEnv: Record<string, string | undefined>;
};

function stripeMetadata(fixture: Fixture, sessionId: string) {
  return {
    kossilon_session_id: sessionId,
    kossilon_workspace_id: fixture.workspaceId,
    kossilon_invoice_id: fixture.invoiceId,
    kossilon_provider_account: providerAccount,
  };
}

function stripeSessionResponse(
  fixture: Fixture,
  sessionId: string,
  overrides: Record<string, unknown> = {},
) {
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
    metadata: stripeMetadata(fixture, sessionId),
    payment_intent: null,
    expires_at: nowSeconds + 1800,
    url: `https://checkout.stripe.com/c/pay/${providerSessionId}`,
    ...overrides,
  };
}

function fakeStripeFetch(
  fixture: Fixture,
  options: {
    probe?: (sessionId: string) => Promise<void>;
    post?: (sessionId: string) => Promise<Response> | Response;
    retrieve?: (id: string, sessionId: string | undefined) => Promise<Response> | Response;
    expire?: (id: string, sessionId: string | undefined) => Promise<Response> | Response;
  } = {},
) {
  let lastSessionId: string | undefined;
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const target = new URL(String(input));
    if (target.origin !== "https://api.stripe.test") throw new Error("Unexpected provider network");
    if (init?.redirect !== "error") throw new Error("Stripe redirect following is forbidden");
    if (init?.method === "POST" && target.pathname === "/v1/checkout/sessions") {
      const form = new URLSearchParams(String(init.body));
      const internalId = form.get("client_reference_id") ?? "";
      lastSessionId = internalId;
      if (options.probe) await options.probe(internalId);
      if (options.post) return options.post(internalId);
      return Response.json(stripeSessionResponse(fixture, internalId));
    }
    if (
      init?.method === "POST" &&
      target.pathname.startsWith("/v1/checkout/sessions/") &&
      target.pathname.endsWith("/expire")
    ) {
      const id = decodeURIComponent(target.pathname.split("/").at(-2)!);
      if (options.expire) return options.expire(id, lastSessionId);
      return Response.json(
        stripeSessionResponse(fixture, lastSessionId ?? "unexpected", {
          status: "expired",
          url: null,
        }),
      );
    }
    if (init?.method === "GET" && target.pathname.startsWith("/v1/checkout/sessions/")) {
      if (options.retrieve)
        return options.retrieve(
          decodeURIComponent(target.pathname.split("/").at(-1)!),
          lastSessionId,
        );
      return Response.json(stripeSessionResponse(fixture, lastSessionId ?? "unexpected"));
    }
    throw new Error(`Unexpected Stripe request ${init?.method ?? "GET"} ${target.pathname}`);
  });
}

function signedEvent(
  type: string,
  object: Record<string, unknown>,
  options: {
    id?: string;
    timestamp?: number;
    secret?: string;
    livemode?: boolean;
    created?: number;
  } = {},
) {
  const body = JSON.stringify({
    id: options.id ?? "evt_integration_00000001",
    object: "event",
    api_version: "2025-12-15.clover",
    created: options.created ?? nowSeconds,
    livemode: options.livemode ?? false,
    type,
    data: { object },
  });
  const timestamp = options.timestamp ?? nowSeconds;
  const signature = createHmac("sha256", options.secret ?? webhookSecret)
    .update(`${timestamp}.${body}`)
    .digest("hex");
  return new Request(`${publicOrigin}/api/billing/providers/stripe/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      "stripe-signature": `t=${timestamp},v1=${signature}`,
    },
    body,
  });
}

function paidCheckoutObject(
  fixture: Fixture,
  sessionId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: providerSessionId,
    object: "checkout.session",
    status: "complete",
    payment_status: "paid",
    amount_total: 50000,
    currency: "hkd",
    payment_intent: providerPaymentId,
    metadata: stripeMetadata(fixture, sessionId),
    ...overrides,
  };
}

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  if (!database) throw new Error("TEST_DATABASE_URL is required");
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  const adminId = randomUUID();
  const invoiceId = randomUUID();
  const branch = `br-h4b1-${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const [server] = await database<{ db: string }[]>`select current_database() as db`;
  const account = "d".repeat(32);
  const bucket = "h4b1-provider-rehearsal";
  const scope = createHash("sha256")
    .update(
      JSON.stringify([workspaceId, "preview", firm, server.db, branch, account, bucket, issuer]),
    )
    .digest("hex");
  const invoiceNumber = `INV-20261217-${randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
  await database`select set_config('neon.branch_id',${branch},false)`;
  await database.begin(async (tx) => {
    await tx`insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours) values(${workspaceId},${scope},12,72)`;
    await tx`insert into teams(id,name) values(${teamId},${"H4B1 " + teamId})`;
    await tx`insert into users(id,name,email,role,team_id,active) values(${adminId},'H4B1 Admin',${adminId + "@example.invalid"},'Admin',${teamId},true)`;
    await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active) values(${adminId},${"h4b1:" + adminId},'Admin',${teamId},true)`;
    await tx`insert into commercial_subscriptions(workspace_id,plan_key,status,currency,monthly_price_cents) values(${workspaceId},'professional','active','HKD',220000)`;
    await tx`
      insert into commercial_invoices(workspace_id,id,idempotency_key,invoice_number,plan_key,currency,amount_cents,description,due_date,created_by)
      values(${workspaceId},${invoiceId},${randomUUID()},${invoiceNumber},'professional','HKD',50000,'H4B1 offline provider invoice','2027-01-31',${adminId})
    `;
  });
  const stripeEnv: Record<string, string | undefined> = {
    VERCEL_ENV: "preview",
    VERCEL_TARGET_ENV: undefined,
    FIRM_ID: firm,
    TRUST_WORKSPACE_ID: workspaceId,
    R2_ACCOUNT_ID: account,
    R2_BUCKET_NAME: bucket,
    NEON_AUTH_URL: issuer,
    VITE_ENABLE_DEMO_AUTH: "false",
    VITE_PROVIDER_MODE: "live",
    DOCUMENTS_BUCKET: undefined,
    R2_ENDPOINT: undefined,
    BILLING_CHECKOUT_MODE: "stripe_test",
    BILLING_MOCK_SECRET: undefined,
    BILLING_STRIPE_SECRET_KEY: secretKey,
    BILLING_STRIPE_WEBHOOK_SECRET: webhookSecret,
    BILLING_STRIPE_ACCOUNT_ID: providerAccount,
    BILLING_PUBLIC_ORIGIN: publicOrigin,
  };
  for (const [key, value] of Object.entries(stripeEnv)) vi.stubEnv(key, value);
  const fixture: Fixture = {
    workspaceId,
    teamId,
    adminId,
    admin: {
      authUserId: `h4b1:${adminId}`,
      userId: adminId,
      role: "Admin",
      teamId,
      active: true,
    },
    invoiceId,
    invoiceNumber,
    branch,
    stripeEnv,
  };
  try {
    await run(fixture);
  } finally {
    await database.begin(async (tx) => {
      for (const table of [
        "commercial_checkout_reversals",
        "commercial_checkout_exceptions",
        "commercial_checkout_receipts",
        "commercial_checkout_sessions",
        "commercial_collection_events",
        "commercial_credit_notes",
        "commercial_payment_records",
        "commercial_invoices",
        "commercial_subscription_events",
        "commercial_subscriptions",
      ]) {
        await tx`delete from ${tx(table)} where workspace_id=${workspaceId}`;
      }
      await tx`delete from trust_workspace where id=${workspaceId}`;
      await tx`delete from staff_profiles where team_id=${teamId}`;
      await tx`delete from users where team_id=${teamId}`;
      await tx`delete from teams where id=${teamId}`;
    });
    await database`select set_config('neon.branch_id','',false)`;
  }
}

function repository(fixture: Fixture, fetchImpl: typeof fetch) {
  return createCommercialRepository({
    sql: database!,
    env: fixture.stripeEnv,
    stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
    now: () => now,
  });
}

function startCommand(fixture: Fixture) {
  return {
    action: "start" as const,
    invoiceId: fixture.invoiceId,
    expectedCents: 50000,
    idempotencyKey: randomUUID(),
  } as const;
}

describe.skipIf(!database)("H4B1 offline provider checkout with PostgreSQL", () => {
  it("commits the reservation before calling Stripe and finalizes the hosted test session", async () => {
    await withFixture(async (fixture) => {
      const probeSql = createSqlClient(url!, { max: 1 });
      const observed: string[] = [];
      const fetchImpl = fakeStripeFetch(fixture, {
        probe: async (sessionId) => {
          const [row] = await probeSql`
            select status,provider,provider_mode,provider_account
            from commercial_checkout_sessions where id=${sessionId} and workspace_id=${fixture.workspaceId}
          `;
          if (!row || row.status !== "creating")
            throw new Error("Provider API call ran before the local reservation committed");
          if (
            row.provider !== "stripe" ||
            row.provider_mode !== "test" ||
            row.provider_account !== providerAccount
          )
            throw new Error("Local provider reservation binding is wrong");
          observed.push(sessionId);
        },
      });
      try {
        const repo = repository(fixture, fetchImpl);
        const command = startCommand(fixture);
        const result = await repo.checkout(fixture.admin, command);
        expect(result).toMatchObject({
          ok: true,
          outcome: "checkout-started",
          redirectUrl: `https://checkout.stripe.com/c/pay/${providerSessionId}`,
        });
        const sessionId = result.id!;
        expect(sessionId).toMatch(/^[0-9a-f-]{36}$/i);
        expect(observed).toEqual([sessionId]);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [row] = await database!`
          select id,provider,provider_mode,provider_account,provider_session_id,provider_payment_id,status,
            amount_cents::text,currency,closed_at
          from commercial_checkout_sessions where id=${sessionId}
        `;
        expect(row).toMatchObject({
          id: sessionId,
          provider: "stripe",
          provider_mode: "test",
          provider_account: providerAccount,
          provider_session_id: providerSessionId,
          provider_payment_id: null,
          status: "open",
          amount_cents: "50000",
          currency: "HKD",
          closed_at: null,
        });
        const state = await repo.status(fixture.admin);
        expect(state.checkout).toMatchObject({ enabled: true, mode: "stripe_test" });
        expect(state.checkout?.sessions[0]).toMatchObject({
          id: sessionId,
          provider: "stripe",
          providerMode: "test",
          providerSessionId,
          status: "open",
        });
      } finally {
        await probeSql.end();
      }
    });
  });

  it("keeps the reservation retryable when provider creation fails, then reuses one session", async () => {
    await withFixture(async (fixture) => {
      let attempt = 0;
      const fetchImpl = fakeStripeFetch(fixture, {
        post: (sessionId) => {
          attempt += 1;
          return attempt === 1
            ? new Response("upstream failure", { status: 502 })
            : Response.json(stripeSessionResponse(fixture, sessionId));
        },
      });
      const repo = repository(fixture, fetchImpl);
      const command = startCommand(fixture);
      await expect(repo.checkout(fixture.admin, command)).rejects.toThrow(/HTTP 502/);
      const pending = await database!`
        select id,status,provider_session_id from commercial_checkout_sessions
        where workspace_id=${fixture.workspaceId} and idempotency_key=${command.idempotencyKey}
      `;
      expect(pending).toHaveLength(1);
      expect(pending[0]).toMatchObject({ status: "creating", provider_session_id: null });
      const retry = await repo.checkout(fixture.admin, command);
      expect(retry).toMatchObject({ ok: true, outcome: "checkout-started", id: pending[0].id });
      const rows = await database!`
        select id,status,provider_session_id from commercial_checkout_sessions where workspace_id=${fixture.workspaceId}
      `;
      expect(rows).toEqual([
        { id: pending[0].id, status: "open", provider_session_id: providerSessionId },
      ]);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      const firstHeaders = new Headers(fetchImpl.mock.calls[0]?.[1]?.headers);
      const secondHeaders = new Headers(fetchImpl.mock.calls[1]?.[1]?.headers);
      expect(firstHeaders.get("idempotency-key")).toBe(`kossilon-checkout-${pending[0].id}`);
      expect(secondHeaders.get("idempotency-key")).toBe(firstHeaders.get("idempotency-key"));
    });
  });

  it("records a verified test-mode webhook once, quarantines conflicts and rejects forged events", async () => {
    await withFixture(async (fixture) => {
      const fetchImpl = fakeStripeFetch(fixture);
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const sessionId = started.id!;
      const options = {
        sql: database!,
        env: fixture.stripeEnv,
        stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
        now: () => now,
      };
      const object = paidCheckoutObject(fixture, sessionId);
      const request = () => signedEvent("checkout.session.completed", object);
      expect((await handleStripeCheckoutWebhook(request(), options)).status).toBe(201);
      expect((await handleStripeCheckoutWebhook(request(), options)).status).toBe(200);
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent("checkout.session.completed", { ...object, amount_total: 40000 }),
            options,
          )
        ).status,
      ).toBe(409);
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent("checkout.session.completed", object, {
              secret: "whsec_" + "wrong_0123456789abcdef",
            }),
            options,
          )
        ).status,
      ).toBe(401);
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent("checkout.session.completed", object, { livemode: true }),
            options,
          )
        ).status,
      ).toBe(400);
      const receipts = await database!`
        select event_id,provider,provider_mode,verification_method,event_kind,disposition,
          amount_cents::text,session_id,simulated_by
        from commercial_checkout_receipts where workspace_id=${fixture.workspaceId} order by received_at,id
      `;
      expect(receipts).toHaveLength(2);
      expect(receipts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event_id: "evt_integration_00000001",
            provider: "stripe",
            provider_mode: "test",
            verification_method: "provider_signature",
            event_kind: "payment.succeeded",
            disposition: "settled",
            amount_cents: "50000",
            session_id: sessionId,
            simulated_by: null,
          }),
          expect.objectContaining({
            event_kind: "payment.succeeded",
            disposition: "conflict",
            amount_cents: "40000",
            simulated_by: null,
          }),
        ]),
      );
      const [session] = await database!`
        select status,provider_payment_id,closed_at from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(session).toMatchObject({
        status: "settled",
        provider_payment_id: providerPaymentId,
      });
      expect(session.closed_at).not.toBeNull();
      const [exception] = await database!`
        select reason from commercial_checkout_exceptions where workspace_id=${fixture.workspaceId}
      `;
      expect(exception).toEqual({ reason: "conflict" });
      const state = await repo.status(fixture.admin);
      expect(state.invoices[0].summary).toMatchObject({
        approvedCents: 0,
        simulatedCents: 0,
        providerTestCents: 50000,
        outstandingCents: 0,
        status: "paid",
      });
      await expect(
        repo.applyCollection(fixture.admin, {
          action: "record-payment",
          invoiceId: fixture.invoiceId,
          amountCents: 100,
          method: "fps",
          reference: "H4B1-MANUAL-BLOCKED",
          receivedOn: "2026-12-17",
        }),
      ).rejects.toThrow(/balance/);
    });
  });

  it("surfaces partial refunds and disputes for review and reverses them in the invoice ledger", async () => {
    await withFixture(async (fixture) => {
      const fetchImpl = fakeStripeFetch(fixture);
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const sessionId = started.id!;
      const options = {
        sql: database!,
        env: fixture.stripeEnv,
        stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
        now: () => now,
      };
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent("checkout.session.completed", paidCheckoutObject(fixture, sessionId)),
            options,
          )
        ).status,
      ).toBe(201);
      const refund = () =>
        signedEvent(
          "charge.refunded",
          {
            id: "ch_test_integration_0001",
            object: "charge",
            payment_intent: providerPaymentId,
            amount_refunded: 12000,
            currency: "hkd",
          },
          { id: "evt_integration_refund_01" },
        );
      expect((await handleStripeCheckoutWebhook(refund(), options)).status).toBe(202);
      expect((await handleStripeCheckoutWebhook(refund(), options)).status).toBe(200);
      // The ledger no longer reads the invoice as settled once money went back.
      const afterFirstRefund = await repo.status(fixture.admin);
      expect(afterFirstRefund.invoices[0].summary).toMatchObject({
        providerTestCents: 50000,
        reversedCents: 12000,
        outstandingCents: 12000,
        status: "partially_refunded",
      });
      // charge.refunded carries the CUMULATIVE amount_refunded: a second partial
      // refund of 8000 arrives as 20000 and must not be added to the 12000.
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent(
              "charge.refunded",
              {
                id: "ch_test_integration_0001",
                object: "charge",
                payment_intent: providerPaymentId,
                amount_refunded: 20000,
                currency: "hkd",
              },
              { id: "evt_integration_refund_02" },
            ),
            options,
          )
        ).status,
      ).toBe(202);
      const afterSecondRefund = await repo.status(fixture.admin);
      expect(afterSecondRefund.invoices[0].summary).toMatchObject({
        reversedCents: 20000,
        outstandingCents: 20000,
        status: "partially_refunded",
      });
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent(
              "charge.dispute.created",
              {
                id: "dp_test_integration_0001",
                object: "dispute",
                payment_intent: providerPaymentId,
                amount: 50000,
                currency: "hkd",
              },
              { id: "evt_integration_dispute_01", created: nowSeconds - 1 },
            ),
            options,
          )
        ).status,
      ).toBe(202);
      expect(
        (
          await handleStripeCheckoutWebhook(
            signedEvent(
              "charge.refunded",
              {
                id: "ch_test_unknown_0001",
                object: "charge",
                payment_intent: "pi_test_unknown_0001",
                amount_refunded: 50000,
                currency: "hkd",
              },
              { id: "evt_integration_refund_unknown" },
            ),
            options,
          )
        ).status,
      ).toBe(202);
      const receiptRows = await database!`
        select event_id,event_kind,disposition,amount_cents::text,session_id
        from commercial_checkout_receipts where workspace_id=${fixture.workspaceId} order by received_at,event_kind
      `;
      expect(receiptRows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            event_id: "evt_integration_refund_01",
            event_kind: "refund.succeeded",
            disposition: "review",
            amount_cents: "12000",
            session_id: sessionId,
          }),
          expect.objectContaining({
            event_id: "evt_integration_dispute_01",
            event_kind: "chargeback",
            disposition: "review",
            amount_cents: "50000",
            session_id: sessionId,
          }),
          expect.objectContaining({
            event_id: "evt_integration_refund_unknown",
            event_kind: "refund.succeeded",
            disposition: "review",
            session_id: null,
          }),
        ]),
      );
      expect(receiptRows).toHaveLength(5);
      const exceptions = await database!`
        select reason from commercial_checkout_exceptions where workspace_id=${fixture.workspaceId} order by reason
      `;
      expect(exceptions.map((row) => row.reason)).toEqual([
        "chargeback",
        "refund",
        "refund",
        "session",
      ]);
      // Refund 20000 plus a 50000 dispute can never reverse more than was paid.
      const state = await repo.status(fixture.admin);
      expect(state.invoices[0].summary).toMatchObject({
        providerTestCents: 50000,
        reversedCents: 50000,
        outstandingCents: 50000,
        status: "refunded",
      });
      const reversals = await database!`
        select kind,provider_reference,reversed_cents::text from commercial_checkout_reversals
        where workspace_id=${fixture.workspaceId} order by kind`;
      expect(reversals).toEqual([
        {
          kind: "chargeback",
          provider_reference: "dp_test_integration_0001",
          reversed_cents: "50000",
        },
        { kind: "refund", provider_reference: "ch_test_integration_0001", reversed_cents: "20000" },
      ]);
      const [session] = await database!`
        select status from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(session.status).toBe("settled");
    });
  });

  /** A settled 500.00 checkout, plus shorthand for signed charge and dispute events. */
  async function settledCheckout(fixture: Fixture) {
    const fetchImpl = fakeStripeFetch(fixture);
    const repo = repository(fixture, fetchImpl);
    const sessionId = (await repo.checkout(fixture.admin, startCommand(fixture))).id!;
    const options = {
      sql: database!,
      env: fixture.stripeEnv,
      stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
      now: () => now,
    };
    let sequence = 0;
    const send = async (
      type: string,
      object: Record<string, unknown>,
      id = `evt_dispute_outcome_${String(++sequence).padStart(3, "0")}`,
    ) => (await handleStripeCheckoutWebhook(signedEvent(type, object, { id }), options)).status;
    expect(await send("checkout.session.completed", paidCheckoutObject(fixture, sessionId))).toBe(
      201,
    );
    const dispute = (
      type: "created" | "closed",
      overrides: Record<string, unknown> = {},
      id?: string,
    ) =>
      send(
        `charge.dispute.${type}`,
        {
          id: "dp_outcome_0001",
          object: "dispute",
          payment_intent: providerPaymentId,
          amount: 50000,
          currency: "hkd",
          status: type === "closed" ? "won" : "needs_response",
          ...overrides,
        },
        id,
      );
    const summary = async () => (await repo.status(fixture.admin)).invoices[0].summary;
    const reversals = () => database!<
      { kind: string; provider_reference: string; reversed_cents: string; restored: boolean }[]
    >`select kind,provider_reference,reversed_cents::text,restored_at is not null as restored
      from commercial_checkout_reversals where workspace_id=${fixture.workspaceId}
      order by kind,provider_reference`;
    return { repo, sessionId, send, dispute, summary, reversals };
  }

  it("restores the invoice balance when a dispute is won, and only for that dispute", async () => {
    await withFixture(async (fixture) => {
      const { repo, sessionId, send, dispute, summary, reversals } = await settledCheckout(fixture);
      expect(
        await send("charge.refunded", {
          id: "ch_outcome_0001",
          object: "charge",
          payment_intent: providerPaymentId,
          amount_refunded: 10000,
          currency: "hkd",
        }),
      ).toBe(202);
      expect(await dispute("created", { amount: 30000 })).toBe(202);
      expect(await dispute("created", { id: "dp_outcome_0002", amount: 5000 })).toBe(202);
      expect(await summary()).toMatchObject({ reversedCents: 45000, outstandingCents: 45000 });

      expect(await dispute("closed", { amount: 30000 }, "evt_dispute_won_01")).toBe(202);
      const restored = await summary();
      expect(restored).toMatchObject({
        reversedCents: 15000,
        outstandingCents: 15000,
        status: "partially_refunded",
      });
      expect([...(await reversals())]).toEqual([
        {
          kind: "chargeback",
          provider_reference: "dp_outcome_0001",
          reversed_cents: "30000",
          restored: true,
        },
        {
          kind: "chargeback",
          provider_reference: "dp_outcome_0002",
          reversed_cents: "5000",
          restored: false,
        },
        {
          kind: "refund",
          provider_reference: "ch_outcome_0001",
          reversed_cents: "10000",
          restored: false,
        },
      ]);

      // The same event again, and the same outcome under a new event id.
      expect(await dispute("closed", { amount: 30000 }, "evt_dispute_won_01")).toBe(200);
      expect(await dispute("closed", { amount: 30000 }, "evt_dispute_won_02")).toBe(202);
      expect(await summary()).toEqual(restored);

      const state = await repo.status(fixture.admin);
      const session = state.checkout!.sessions.find((row) => row.id === sessionId);
      expect(session).toMatchObject({ status: "settled", reversedCents: 15000 });
      expect(state.checkout!.receipts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            eventId: "evt_dispute_won_01",
            kind: "chargeback.won",
            disposition: "review",
            sessionId,
          }),
        ]),
      );
      expect(state.checkout!.exceptions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ eventId: "evt_dispute_won_01", reason: "chargeback_won" }),
        ]),
      );
    });
  });

  it("keeps a won dispute restored when its opening event arrives afterwards", async () => {
    await withFixture(async (fixture) => {
      const { dispute, summary, reversals } = await settledCheckout(fixture);
      expect(await dispute("closed")).toBe(202);
      expect(await summary()).toMatchObject({
        reversedCents: 0,
        outstandingCents: 0,
        status: "paid",
      });
      const [first] = await database!`
        select restored_at from commercial_checkout_reversals where workspace_id=${fixture.workspaceId}`;
      expect(first.restored_at).toBeInstanceOf(Date);

      expect(await dispute("created")).toBe(202);
      expect(await summary()).toMatchObject({ reversedCents: 0, outstandingCents: 0 });
      expect([...(await reversals())]).toEqual([
        {
          kind: "chargeback",
          provider_reference: "dp_outcome_0001",
          reversed_cents: "50000",
          restored: true,
        },
      ]);
    });
  });

  it("restores nothing for a lost dispute or one that does not match the payment", async () => {
    await withFixture(async (fixture) => {
      const { dispute, summary, reversals } = await settledCheckout(fixture);
      expect(await dispute("created")).toBe(202);
      for (const status of ["lost", "warning_closed"])
        expect(await dispute("closed", { status })).toBe(200);
      expect(await dispute("closed", { payment_intent: "pi_test_unknown_0001" })).toBe(202);
      expect(await dispute("closed", { currency: "usd" })).toBe(202);
      expect(await dispute("closed", { amount: 50001 })).toBe(202);
      expect(
        await dispute("closed", { metadata: { kossilon_provider_account: "acct_someone_else_1" } }),
      ).toBe(202);

      expect(await summary()).toMatchObject({ reversedCents: 50000, outstandingCents: 50000 });
      expect((await reversals()).map((row) => row.restored)).toEqual([false]);
      const reasons = await database!<{ reason: string }[]>`
        select e.reason from commercial_checkout_exceptions e
        join commercial_checkout_receipts r on r.id=e.receipt_id and r.workspace_id=e.workspace_id
        where e.workspace_id=${fixture.workspaceId} and r.event_kind='chargeback.won' order by 1`;
      expect(reasons.map((row) => row.reason)).toEqual([
        "account",
        "amount",
        "currency",
        "session",
      ]);
    });
  });

  it("takes a second checkout payment for the part a refund reopened, and keeps the first", async () => {
    await withFixture(async (fixture) => {
      const { sessionId, send, dispute, summary } = await settledCheckout(fixture);
      await send("charge.refunded", {
        id: "ch_reopen_0001",
        object: "charge",
        payment_intent: providerPaymentId,
        amount_refunded: 20000,
        currency: "hkd",
      });
      const second = {
        id: "cs_test_integration_00000002",
        amount_total: 20000,
        url: "https://checkout.stripe.com/c/pay/cs_test_integration_00000002",
      };
      const repo = repository(
        fixture,
        fakeStripeFetch(fixture, {
          post: (id) => Response.json(stripeSessionResponse(fixture, id, second)),
        }),
      );
      const start = () => ({ ...startCommand(fixture), expectedCents: 20000 });
      const replacement = await repo.checkout(fixture.admin, start());
      expect(replacement.id).not.toBe(sessionId);
      await expect(repo.checkout(fixture.admin, start())).rejects.toThrow(/already open/);
      expect(
        await send(
          "checkout.session.completed",
          paidCheckoutObject(fixture, replacement.id!, {
            id: second.id,
            amount_total: 20000,
            payment_intent: "pi_test_integration_00000002",
          }),
        ),
      ).toBe(201);
      expect(await summary()).toMatchObject({
        providerTestCents: 70000,
        reversedCents: 20000,
        outstandingCents: 0,
        status: "paid",
      });
      await expect(repo.checkout(fixture.admin, start())).rejects.toThrow(/balance unavailable/);
      const sessions = (await repo.status(fixture.admin)).checkout!.sessions;
      expect(sessions.map((row) => [row.id, row.status, row.reversedCents])).toEqual(
        expect.arrayContaining([
          [sessionId, "settled", 20000],
          [replacement.id, "settled", 0],
        ]),
      );
      // A later dispute still belongs to the first payment only.
      expect(await dispute("created", { amount: 30000 })).toBe(202);
      expect(await summary()).toMatchObject({ reversedCents: 50000, outstandingCents: 30000 });
    });
  });

  it("keeps the ledger working before migration 0102 and leaves a win for Stripe to resend", async () => {
    await withFixture(async (fixture) => {
      const { dispute, sessionId } = await settledCheckout(fixture);
      expect(await dispute("created")).toBe(202);
      const rollback = new Error("owned pre-0102 rollback");
      await expect(
        database!.begin(async (tx) => {
          await tx`delete from schema_migrations where id='0102_dispute_won_restores_balance.sql'`;
          await tx`alter table commercial_checkout_reversals drop column restored_at`;
          const ledger = await readInvoiceLedger(tx, fixture.workspaceId, fixture.invoiceId);
          expect(ledger.reversedCents).toBe(50000);
          const checkout = await readCheckout(
            tx,
            fixture.workspaceId,
            [fixture.invoiceId],
            "stripe_test",
            now,
          );
          expect(checkout!.sessions[0]).toMatchObject({ id: sessionId, reversedCents: 50000 });

          const event = (
            kind: StripeFinancialEvent["kind"],
            objectId: string,
          ): StripeFinancialEvent => ({
            kind,
            eventId: `evt_pre_0102_${objectId}`,
            eventType: "charge.dispute.test",
            providerSessionId: null,
            providerPaymentId,
            providerObjectId: objectId,
            internalSessionId: null,
            workspaceId: null,
            invoiceId: null,
            account: providerAccount,
            amountCents: 50000,
            currency: "HKD",
            occurredAt: now.toISOString(),
            signedAt: now.getTime(),
            digest: createHash("sha256").update(objectId).digest("hex"),
            livemode: false,
          });
          const context = {
            tx,
            workspaceId: fixture.workspaceId,
            account: providerAccount,
            now,
          };
          await expect(
            recordVerifiedStripeEvent(
              context,
              event("chargeback.won", "dp_outcome_0001"),
              "provider_signature",
            ),
          ).rejects.toThrow("Dispute outcomes are not installed");
          // Refused before any write, so this transaction is still usable.
          expect(
            await recordVerifiedStripeEvent(
              context,
              event("chargeback", "dp_outcome_0009"),
              "provider_signature",
            ),
          ).toBe("review");
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    });
  });

  it("expires the Stripe session when a manual payment supersedes the open checkout", async () => {
    await withFixture(async (fixture) => {
      const fetchImpl = fakeStripeFetch(fixture);
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      await repo.applyCollection(fixture.admin, {
        action: "record-payment",
        invoiceId: fixture.invoiceId,
        amountCents: 50000,
        method: "fps",
        reference: "FPS-SUPERSEDES-CHECKOUT",
        receivedOn: "2026-12-17",
      });
      const expiries = fetchImpl.mock.calls.filter(([input]) =>
        String(input).endsWith(`/v1/checkout/sessions/${providerSessionId}/expire`),
      );
      expect(expiries).toHaveLength(1);
      const [row] = await database!`
        select status,provider_expiry_state,provider_expiry_error
        from commercial_checkout_sessions where id=${started.id!}`;
      expect(row).toEqual({
        status: "superseded",
        provider_expiry_state: "expired",
        provider_expiry_error: null,
      });
    });
  });

  it("records a failed Stripe expiry, surfaces it and retries it later", async () => {
    await withFixture(async (fixture) => {
      let stripeDown = true;
      const fetchImpl = fakeStripeFetch(fixture, {
        expire: (_id, sessionId) =>
          stripeDown
            ? new Response("upstream failure", { status: 502 })
            : Response.json(
                stripeSessionResponse(fixture, sessionId ?? "unexpected", {
                  status: "expired",
                  url: null,
                }),
              ),
      });
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const recorded = await repo.applyCollection(fixture.admin, {
        action: "record-payment",
        invoiceId: fixture.invoiceId,
        amountCents: 50000,
        method: "fps",
        reference: "FPS-SUPERSEDES-CHECKOUT",
        receivedOn: "2026-12-17",
      });
      // The manual payment itself committed; the provider failure is not hidden.
      expect(recorded).toMatchObject({ ok: true, outcome: "payment-recorded" });
      const state = await repo.status(fixture.admin);
      expect(state.checkout?.sessions[0]).toMatchObject({
        id: started.id,
        status: "superseded",
        providerExpiryState: "failed",
        providerExpiryError: expect.stringMatching(/HTTP 502/),
      });
      stripeDown = false;
      expect(await repo.expireSupersededCheckouts(fixture.admin)).toEqual({
        expired: 1,
        failed: 0,
      });
      const [row] = await database!`
        select provider_expiry_state from commercial_checkout_sessions where id=${started.id!}`;
      expect(row.provider_expiry_state).toBe("expired");
    });
  });

  it("files a payment made before expiry could land for review instead of losing it", async () => {
    await withFixture(async (fixture) => {
      const fetchImpl = fakeStripeFetch(fixture, {
        expire: () => new Response("{}", { status: 400 }),
        retrieve: (_id, sessionId) =>
          Response.json(
            stripeSessionResponse(fixture, sessionId ?? "unexpected", {
              status: "complete",
              payment_status: "paid",
              payment_intent: providerPaymentId,
              url: null,
            }),
          ),
      });
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      await repo.applyCollection(fixture.admin, {
        action: "record-payment",
        invoiceId: fixture.invoiceId,
        amountCents: 50000,
        method: "fps",
        reference: "FPS-SUPERSEDES-CHECKOUT",
        receivedOn: "2026-12-17",
      });
      const [row] = await database!`
        select provider_expiry_state,provider_expiry_error from commercial_checkout_sessions
        where id=${started.id!}`;
      // Terminal: the link is no longer payable and the payment is on file.
      expect(row).toEqual({ provider_expiry_state: "paid", provider_expiry_error: null });
      const exceptions = await database!`
        select e.reason,r.disposition from commercial_checkout_exceptions e
        join commercial_checkout_receipts r on r.id=e.receipt_id
        where e.workspace_id=${fixture.workspaceId}`;
      expect(exceptions).toEqual([{ reason: "balance", disposition: "review" }]);
      const callsBefore = fetchImpl.mock.calls.length;
      expect(await repo.expireSupersededCheckouts(fixture.admin)).toEqual({
        expired: 0,
        failed: 0,
      });
      expect(fetchImpl.mock.calls.length).toBe(callsBefore);
      const state = await repo.status(fixture.admin);
      expect(state.checkout?.sessions[0]).toMatchObject({ providerExpiryState: "paid" });
    });
  });

  it("does not let twenty permanently failing expiries starve a newer one", async () => {
    await withFixture(async (fixture) => {
      const internalByProvider = new Map<string, string>();
      const fetchImpl = fakeStripeFetch(fixture, {
        expire: (id) =>
          id.startsWith("cs_test_stuck_")
            ? new Response("{}", { status: 400 })
            : Response.json(
                stripeSessionResponse(fixture, internalByProvider.get(id) ?? "unexpected", {
                  id,
                  status: "expired",
                  url: null,
                }),
              ),
        retrieve: () => new Response("{}", { status: 502 }),
      });
      const repo = repository(fixture, fetchImpl);
      const insertSuperseded = async (
        providerId: string,
        state: string,
        attemptedAt: Date | null,
      ) => {
        const id = randomUUID();
        internalByProvider.set(providerId, id);
        await database!`
          insert into commercial_checkout_sessions(
            id,workspace_id,invoice_id,provider,provider_mode,provider_account,idempotency_key,
            amount_cents,currency,status,created_by,created_at,expires_at,closed_at,
            provider_session_id,provider_expiry_state,provider_expiry_error,provider_expiry_attempted_at
          ) values(
            ${id},${fixture.workspaceId},${fixture.invoiceId},'stripe','test',${providerAccount},${randomUUID()},
            50000,'HKD','superseded',${fixture.adminId},${new Date(now.getTime() - 3600_000)},
            ${new Date(now.getTime() + 3600_000)},${new Date(now.getTime() - (attemptedAt ? 1800_000 : 60_000))},
            ${providerId},${state},${state === "failed" ? "Stripe API returned HTTP 400" : null},${attemptedAt}
          )`;
        return id;
      };
      // The stuck rows were superseded earlier, so oldest-first ordering alone
      // would pick all twenty and never reach the newer session.
      for (let index = 0; index < 20; index += 1)
        await insertSuperseded(
          `cs_test_stuck_${String(index).padStart(4, "0")}`,
          "failed",
          new Date(now.getTime() - 60_000),
        );
      const fresh = await insertSuperseded("cs_test_fresh_0001", "pending", null);
      await repo.expireSupersededCheckouts(fixture.admin);
      const [row] = await database!`
        select provider_expiry_state from commercial_checkout_sessions where id=${fresh}`;
      expect(row.provider_expiry_state).toBe("expired");
    });
  });

  it("closes a failed test checkout without consuming the invoice balance", async () => {
    await withFixture(async (fixture) => {
      const failedProviderId = "cs_test_integration_failed_01";
      const fetchImpl = fakeStripeFetch(fixture, {
        post: (sessionId) =>
          Response.json(
            stripeSessionResponse(fixture, sessionId, {
              id: failedProviderId,
              url: `https://checkout.stripe.com/c/pay/${failedProviderId}`,
            }),
          ),
      });
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const sessionId = started.id!;
      const options = {
        sql: database!,
        env: fixture.stripeEnv,
        stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
        now: () => now,
      };
      const failed = await handleStripeCheckoutWebhook(
        signedEvent(
          "checkout.session.async_payment_failed",
          {
            id: failedProviderId,
            object: "checkout.session",
            status: "complete",
            payment_status: "unpaid",
            amount_total: 50000,
            currency: "hkd",
            payment_intent: null,
            metadata: stripeMetadata(fixture, sessionId),
          },
          { id: "evt_integration_failed_01" },
        ),
        options,
      );
      expect(failed.status).toBe(201);
      const [session] = await database!`
        select status,closed_at,provider_payment_id from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(session.status).toBe("failed");
      expect(session.closed_at).not.toBeNull();
      expect(session.provider_payment_id).toBeNull();
      const state = await repo.status(fixture.admin);
      expect(state.invoices[0].summary).toMatchObject({
        providerTestCents: 0,
        approvedCents: 0,
        outstandingCents: 50000,
        status: "open",
      });
      const recorded = await repo.applyCollection(fixture.admin, {
        action: "record-payment",
        invoiceId: fixture.invoiceId,
        amountCents: 1000,
        method: "fps",
        reference: "H4B1-AFTER-FAILED-TEST",
        receivedOn: "2026-12-17",
      });
      expect(recorded.ok).toBe(true);
    });
  });

  it("keeps an open hosted checkout retryable after a card decline and settles its successful retry", async () => {
    await withFixture(async (fixture) => {
      const declinedPaymentId = "pi_test_retry_declined_0001";
      const successfulPaymentId = "pi_test_retry_success_0002";
      const fetchImpl = fakeStripeFetch(fixture);
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const sessionId = started.id!;
      const options = {
        sql: database!,
        env: fixture.stripeEnv,
        stripe: { fetch: fetchImpl, apiBase: "https://api.stripe.test/v1", now: () => now },
        now: () => now,
      };

      const declined = await handleStripeCheckoutWebhook(
        signedEvent(
          "payment_intent.payment_failed",
          {
            id: declinedPaymentId,
            object: "payment_intent",
            amount: 50000,
            currency: "hkd",
            metadata: stripeMetadata(fixture, sessionId),
          },
          { id: "evt_integration_retry_decline_01" },
        ),
        options,
      );
      expect(declined.status).toBe(201);

      const [afterDecline] = await database!`
        select status,closed_at,provider_payment_id
        from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(afterDecline).toEqual({
        status: "open",
        closed_at: null,
        provider_payment_id: null,
      });
      const declinedReceipts = await database!`
        select event_id,event_kind,verification_method,disposition
        from commercial_checkout_receipts where workspace_id=${fixture.workspaceId}
      `;
      expect(declinedReceipts).toEqual([
        {
          event_id: "evt_integration_retry_decline_01",
          event_kind: "payment.failed",
          verification_method: "provider_signature",
          disposition: "failed",
        },
      ]);
      const [declinedExceptions] = await database!`
        select count(*)::int as count
        from commercial_checkout_exceptions where workspace_id=${fixture.workspaceId}
      `;
      expect(declinedExceptions.count).toBe(0);

      const retry = await handleStripeCheckoutWebhook(
        signedEvent(
          "checkout.session.completed",
          paidCheckoutObject(fixture, sessionId, {
            payment_intent: successfulPaymentId,
          }),
          { id: "evt_integration_retry_success_01" },
        ),
        options,
      );
      expect(retry.status).toBe(201);

      const [settled] = await database!`
        select status,provider_payment_id
        from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(settled).toEqual({
        status: "settled",
        provider_payment_id: successfulPaymentId,
      });
      const receipts = await database!`
        select event_kind,disposition
        from commercial_checkout_receipts
        where workspace_id=${fixture.workspaceId}
        order by received_at,event_kind
      `;
      expect(receipts).toEqual(
        expect.arrayContaining([
          { event_kind: "payment.failed", disposition: "failed" },
          { event_kind: "payment.succeeded", disposition: "settled" },
        ]),
      );
      expect(receipts).toHaveLength(2);
      const [exceptions] = await database!`
        select count(*)::int as count
        from commercial_checkout_exceptions where workspace_id=${fixture.workspaceId}
      `;
      expect(exceptions.count).toBe(0);
      const state = await repo.status(fixture.admin);
      expect(state.invoices[0].summary).toMatchObject({
        providerTestCents: 50000,
        outstandingCents: 0,
        status: "paid",
      });
    });
  });

  it("reconciles a missed webhook through authoritative Stripe retrieval and blocks simulation", async () => {
    await withFixture(async (fixture) => {
      const fetchImpl = fakeStripeFetch(fixture, {
        retrieve: (id, sessionId) =>
          Response.json(
            stripeSessionResponse(fixture, sessionId!, {
              id,
              status: "complete",
              payment_status: "paid",
              payment_intent: providerPaymentId,
            }),
          ),
      });
      const repo = repository(fixture, fetchImpl);
      const started = await repo.checkout(fixture.admin, startCommand(fixture));
      const sessionId = started.id!;
      await expect(
        repo.checkout(fixture.admin, {
          action: "simulate",
          sessionId,
          kind: "payment.succeeded",
        }),
      ).rejects.toThrow(/unavailable/i);
      const resumed = await repo.checkout(fixture.admin, {
        action: "resume",
        sessionId,
      });
      expect(resumed).toMatchObject({ ok: true, outcome: "checkout-started", id: sessionId });
      expect(resumed.redirectUrl).toBeUndefined();
      const receipts = await database!`
        select event_id,verification_method,event_kind,disposition,amount_cents::text,simulated_by
        from commercial_checkout_receipts where workspace_id=${fixture.workspaceId}
      `;
      expect(receipts).toHaveLength(1);
      expect(receipts[0]).toMatchObject({
        verification_method: "provider_status_lookup",
        event_kind: "payment.succeeded",
        disposition: "settled",
        amount_cents: "50000",
        simulated_by: null,
      });
      expect(receipts[0].event_id).toContain(providerSessionId);
      const [session] = await database!`
        select status,provider_payment_id from commercial_checkout_sessions where id=${sessionId}
      `;
      expect(session).toEqual({ status: "settled", provider_payment_id: providerPaymentId });
      const again = await repo.checkout(fixture.admin, {
        action: "resume",
        sessionId,
      });
      expect(again).toMatchObject({ ok: true, outcome: "checkout-started", idempotent: true });
      const [count] = await database!`
        select count(*)::int as count from commercial_checkout_receipts where workspace_id=${fixture.workspaceId}
      `;
      expect(count.count).toBe(1);
      const [safety] = await database!`
        select (select count(*)::int from company_contacts) as contacts,
          (select count(*)::int from notification_outbox) as outbox,
          (select count(*)::int from companies where reminder_activation_id is not null) as reminders
      `;
      expect(safety).toEqual({ contacts: 0, outbox: 0, reminders: 0 });
    });
  });
});
