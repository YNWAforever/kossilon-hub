import { createHash, createHmac, randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import {
  COMMERCIAL_MIGRATION_ID,
  createCommercialRepository,
  handleCheckoutWebhook,
} from "./repository";
import type { UsageCounts } from "./entitlements";
import { estimateInfrastructureCost, estimateMargin } from "./usage";

const url = process.env.TEST_DATABASE_URL;
const database = url ? createSqlClient(url, { max: 2 }) : null;
afterAll(async () => {
  await database?.end();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const now = new Date("2026-12-16T04:00:00.000Z");
const unitNow = () => now;
const firm = "fictional-commercial";
const issuer = "https://issuer.example.invalid/auth";

type Fixture = {
  tx: TransactionSql;
  admin: AuthenticatedActor;
  reviewer: AuthenticatedActor;
  manager: AuthenticatedActor;
  teamId: string;
  baseline: UsageCounts;
  outboxRowsBefore: number;
};

async function withFixture(run: (fixture: Fixture) => Promise<void>) {
  const discard = new Error("discard fictional commercial fixture");
  try {
    await database!.begin(async (tx) => {
      await run(await prepareFixture(tx, true));
      throw discard;
    });
  } catch (error) {
    if (error !== discard) throw error;
  }
}

async function prepareFixture(tx: TransactionSql, withUsage: boolean): Promise<Fixture> {
  const [server] = await tx`
        select current_database() as db,current_setting('neon.branch_id',true) as branch
      `;
  const branch = server.branch || "br-h-commercial";
  if (!server.branch) await tx`select set_config('neon.branch_id',${branch},true)`;
  const workspaceId = randomUUID();
  const teamId = randomUUID();
  const adminId = randomUUID();
  const reviewerId = randomUUID();
  const managerId = randomUUID();
  const account = "c".repeat(32);
  const bucket = "h-commercial-rehearsal";
  const scope = createHash("sha256")
    .update(
      JSON.stringify([workspaceId, "preview", firm, server.db, branch, account, bucket, issuer]),
    )
    .digest("hex");
  await tx`
        insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours)
        values(${workspaceId},${scope},12,72)
      `;
  const env: Record<string, string | undefined> = {
    VERCEL_ENV: "preview",
    FIRM_ID: firm,
    TRUST_WORKSPACE_ID: workspaceId,
    R2_ACCOUNT_ID: account,
    R2_BUCKET_NAME: bucket,
    NEON_AUTH_URL: issuer,
    VITE_ENABLE_DEMO_AUTH: "false",
    VITE_PROVIDER_MODE: "live",
    DOCUMENTS_BUCKET: undefined,
    R2_ENDPOINT: undefined,
  };
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  await tx`insert into teams(id,name) values(${teamId},${"Commercial " + teamId})`;
  for (const [id, name, role] of [
    [adminId, "Admin One", "Admin"],
    [reviewerId, "Admin Reviewer", "Admin"],
    [managerId, "Operations Manager", "Manager"],
  ] as const) {
    await tx`
          insert into users(id,name,email,role,team_id,active)
          values(${id},${name},${id + "@example.invalid"},${role},${teamId},true)
        `;
    await tx`
          insert into staff_profiles(user_id,auth_user_id,role,team_id,active)
          values(${id},${"h:" + id},${role},${teamId},true)
        `;
  }
  const actor = (id: string, role: AuthenticatedActor["role"]): AuthenticatedActor => ({
    authUserId: "h:" + id,
    userId: id,
    role,
    teamId,
    active: true,
  });
  const baselineState = await createCommercialRepository({ sql: tx, now: unitNow }).status(
    actor(adminId, "Admin"),
  );
  const baseline: UsageCounts = {
    activeCompanies: baselineState.usage.activeCompanies,
    activeStaff: baselineState.usage.activeStaff,
    storageBytes: baselineState.usage.storageBytes,
    documentsScanned: baselineState.usage.documentsScanned,
    outboundMessages: baselineState.usage.outboundMessages,
  };
  const [beforeSeed] = await tx<{ count: number }[]>`
        select count(*)::int as count from notification_outbox
      `;
  if (withUsage) await seedUsage(tx, { adminId, teamId, now });
  return {
    tx,
    admin: actor(adminId, "Admin"),
    reviewer: actor(reviewerId, "Admin"),
    manager: actor(managerId, "Manager"),
    teamId,
    baseline,
    outboxRowsBefore: beforeSeed.count,
  };
}

async function seedUsage(
  tx: TransactionSql,
  input: { adminId: string; teamId: string; now: Date },
) {
  const activeOne = randomUUID();
  const activeTwo = randomUUID();
  const inactive = randomUUID();
  for (const [id, suffix, status] of [
    [activeOne, "One", "active"],
    [activeTwo, "Two", "active"],
    [inactive, "Inactive", "inactive"],
  ] as const) {
    const registration = `H${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    await tx`
      insert into companies(id,company_name,cr_number,br_number,incorporation_date,
        annual_return_basis_date,registered_office,company_secretary,status,
        assigned_owner_id,assigned_team_id)
      values(${id},${"Fictional Commercial " + suffix},${registration},${registration},
        '2020-01-01','2026-01-01','Fictional office','Fictional secretary',${status},
        ${input.adminId},${input.teamId})
    `;
  }
  const documentId = randomUUID();
  await tx`
    insert into documents(id,company_id,file_type,file_name,storage_url,upload_source,verification_status)
    values(${documentId},${activeOne},'registry','fictional.pdf',
      'r2://private/fictional.pdf','staff','verified')
  `;
  await tx`
    insert into document_versions(document_id,version_number,verified_checksum_sha256,
      verified_byte_size,verified_at,file_name,storage_url)
    values(${documentId},1,${"d".repeat(64)},${2 * 1024 ** 3},${input.now.toISOString()},
      'fictional.pdf','r2://private/fictional.pdf')
  `;
  const intentId = randomUUID();
  await tx`
    insert into document_upload_intents(id,company_id,requested_by_auth_user_id,category,
      file_name,content_type,expected_size_bytes,checksum_sha256,object_key,status,
      scan_verdict_source,expires_at,uploaded_at,scanned_at)
    values(${intentId},${activeOne},${"h:scan"},'registry','scan.pdf','application/pdf',1024,
      ${"e".repeat(64)},${"h-commercial/" + intentId},'available','provider',
      ${new Date(input.now.getTime() + 86_400_000).toISOString()},${input.now.toISOString()},${input.now.toISOString()})
  `;
  await tx`
    insert into notification_outbox(company_id,channel,notification_type,idempotency_key,
      recipient,payload,status,delivery,sent_at)
    values(${activeOne},'email','staff_deadline_alert',${"h-commercial-" + randomUUID()},
      'fictional-internal@example.test',${tx.json({ reference: "fictional usage" })},
      'sent','simulated',${input.now.toISOString()})
  `;
}

function repo(tx: TransactionSql) {
  return createCommercialRepository({ sql: tx, now: unitNow });
}

const mockSecret = randomUUID();
async function checkoutFixture(tx: TransactionSql, admin: AuthenticatedActor) {
  vi.stubEnv("BILLING_CHECKOUT_MODE", "mock");
  vi.stubEnv("BILLING_MOCK_SECRET", mockSecret);
  vi.stubEnv("VERCEL_TARGET_ENV", "test-preview");
  const repository = repo(tx);
  await repository.applySubscription(admin, {
    action: "initialize",
    planKey: "starter",
    status: "active",
    monthlyPriceCents: 8000,
    reason: "Simulated plan",
  });
  const invoice = await repository.applyCollection(admin, {
    action: "create-invoice",
    description: "Simulated invoice",
    idempotencyKey: randomUUID(),
    amountCents: 8000,
    currency: "HKD",
    dueDate: "2026-12-31",
  });
  const start = {
    action: "start" as const,
    invoiceId: invoice.id!,
    expectedCents: 8000,
    idempotencyKey: randomUUID(),
  };
  const state = await repository.status(admin);
  const event = (sessionId: string) => ({
    id: randomUUID(),
    provider: "mock",
    workspaceId: state.subscription!.workspaceId,
    account: `mock-${firm}`,
    sessionId,
    invoiceNumber: state.invoices[0].invoiceNumber,
    currency: "HKD",
    amountCents: 8000,
    occurredAt: now.toISOString(),
    kind: "payment.succeeded",
  });
  const send = (data: object, at = now) => {
    const body = JSON.stringify(data);
    const signature = createHmac("sha256", mockSecret)
      .update(`${at.getTime()}.${body}`)
      .digest("hex");
    return handleCheckoutWebhook(
      new Request("https://example.invalid/api/billing/mock", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-mock-signature": signature,
          "x-mock-time": String(at.getTime()),
        },
        body,
      }),
      { sql: tx, now: () => at },
    ).then((response) => response.status);
  };
  const manual = {
    action: "record-payment" as const,
    invoiceId: start.invoiceId,
    amountCents: 8000,
    method: "fps" as const,
    reference: "TEST-H4A",
    receivedOn: "2026-12-16",
  };
  return { repository, start, event, send, manual };
}

describe.skipIf(!database)("H4A commercial checkout", () => {
  it("serializes two PostgreSQL connections racing manual collection and mock settlement", async () => {
    // Both connections must see the same test invoice before they begin.
    const setup = await database!.begin(async (tx) => {
      const { admin, teamId } = await prepareFixture(tx, false);
      const { repository, start, manual } = await checkoutFixture(tx, admin);
      const checkout = await repository.checkout(admin, start);
      return {
        admin,
        teamId,
        manual,
        sessionId: checkout.id!,
        workspaceId: process.env.TRUST_WORKSPACE_ID!,
      };
    });
    const { admin, teamId, manual, sessionId, workspaceId } = setup;
    try {
      const pids = new Set<number>();
      let ready!: () => void;
      const barrier = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const attempt = (type: "manual" | "mock") =>
        database!.begin(async (tx) => {
          const [connection] =
            await tx`select pg_backend_pid() as pid,current_setting('neon.branch_id',true) as branch`;
          if (!connection.branch)
            await tx`select set_config('neon.branch_id','br-h-commercial',true)`;
          pids.add(connection.pid);
          if (pids.size === 2) ready();
          await barrier;
          return type === "manual"
            ? repo(tx).applyCollection(admin, manual)
            : repo(tx).checkout(admin, {
                action: "simulate",
                sessionId,
                kind: "payment.succeeded",
              });
        });
      const [payment, checkout] = await Promise.allSettled([attempt("manual"), attempt("mock")]);
      expect(pids.size).toBe(2);
      const [totals] = await database!`select
        (select sum(amount_cents)::int from commercial_payment_records where workspace_id=${workspaceId} and status='pending') as pending,
        (select sum(amount_cents)::int from commercial_checkout_sessions where workspace_id=${workspaceId} and status='settled') as settled`;
      if (payment.status === "fulfilled") {
        expect(payment.value.ok).toBe(true);
        expect(checkout).toMatchObject({ status: "fulfilled", value: { outcome: "mock-review" } });
        expect(totals).toEqual({ pending: 8000, settled: null });
      } else {
        expect(payment.reason.message).toMatch(/balance/);
        expect(checkout).toMatchObject({ status: "fulfilled", value: { outcome: "mock-settled" } });
        expect(totals).toEqual({ pending: null, settled: 8000 });
      }
    } finally {
      await database!.begin(async (tx) => {
        for (const table of [
          "commercial_checkout_reversals",
          "commercial_checkout_exceptions",
          "commercial_checkout_receipts",
          "commercial_checkout_sessions",
          "commercial_collection_events",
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
    }
  });

  it("requires the current verified Admin and correct workspace, and leaves 0095 manual actions usable", async () => {
    await withFixture(async ({ tx, admin, manager }) => {
      const { repository, start, manual } = await checkoutFixture(tx, admin);
      for (const actor of [
        manager,
        { ...admin, role: "Client" as const },
        { ...admin, active: false },
        { ...admin, authUserId: "stale" },
      ]) {
        await expect(repository.checkout(actor, start)).rejects.toThrow(/Forbidden/);
        await expect(repository.status(actor)).rejects.toThrow(/Forbidden/);
      }
      vi.stubEnv("FIRM_ID", "other-firm");
      await expect(repository.checkout(admin, start)).rejects.toThrow(/workspace/i);
      vi.stubEnv("FIRM_ID", firm);
      vi.stubEnv("BILLING_CHECKOUT_MODE", undefined);
      await expect(repository.checkout(admin, start)).rejects.toThrow(/unavailable/i);
      vi.stubEnv("BILLING_CHECKOUT_MODE", "mock");
      await tx`delete from schema_migrations where id='0096_mock_checkout.sql'`;
      expect((await repository.status(admin)).checkout).toBeNull();
      await expect(repository.checkout(admin, start)).rejects.toThrow(/unavailable/i);
      expect((await repository.applyCollection(admin, manual)).ok).toBe(true);
    });
  });
  it("settles once, keeps the original receipt and sends conflicting reuse to review", async () => {
    await withFixture(async ({ tx, admin, reviewer, outboxRowsBefore }) => {
      const { repository, start, event, send, manual } = await checkoutFixture(tx, admin);
      const session = await repository.checkout(admin, start);
      expect(await repository.checkout(admin, start)).toMatchObject({
        id: session.id,
        idempotent: true,
      });
      await expect(repository.checkout(admin, { ...start, expectedCents: 7000 })).rejects.toThrow();
      await expect(
        repository.checkout(reviewer, { ...start, idempotencyKey: randomUUID() }),
      ).rejects.toThrow();
      const payment = event(session.id!);
      expect(await send(payment)).toBe(201);
      expect(await send(payment)).toBe(200);
      expect(await send({ ...payment, amountCents: 1 })).toBe(409);
      expect(await send({ ...payment, amountCents: 1 })).toBe(409);
      const state = await repository.status(admin);
      expect(state.invoices[0]).toMatchObject({
        payments: [],
        summary: { status: "paid", simulatedCents: 8000, approvedCents: 0, outstandingCents: 0 },
      });
      expect(state.checkout?.sessions).toMatchObject([{ id: session.id, status: "settled" }]);
      expect(state.checkout?.receipts).toHaveLength(2);
      expect(state.checkout?.exceptions).toMatchObject([
        { reason: "conflict", acknowledgedAt: null },
      ]);
      await repository.checkout(reviewer, {
        action: "acknowledge",
        exceptionId: state.checkout!.exceptions[0].id,
      });
      expect((await repository.status(admin)).checkout?.exceptions[0].acknowledgedBy).toBe(
        "Admin Reviewer",
      );
      await expect(repository.applyCollection(admin, manual)).rejects.toThrow(/balance/);
      await expect(
        repository.applyCollection(admin, {
          action: "issue-credit",
          invoiceId: start.invoiceId,
          idempotencyKey: randomUUID(),
          amountCents: 1,
          reason: "Test credit",
        }),
      ).rejects.toThrow(/balance/);
      await expect(
        repository.applyCollection(admin, {
          action: "void-invoice",
          invoiceId: start.invoiceId,
          reason: "Test void",
        }),
      ).rejects.toThrow(/active payments/i);
      await expect(
        repository.checkout(admin, { ...start, idempotencyKey: randomUUID() }),
      ).rejects.toThrow();
      const [safety] = await tx`select (select count(*)::int from company_contacts) contacts,
        (select count(*)::int from notification_outbox) outbox,
        (select count(*)::int from companies where reminder_activation_id is not null) reminders`;
      expect(safety).toEqual({ contacts: 0, outbox: outboxRowsBefore + 1, reminders: 0 });
    });
  });
  it("retires an attempt on manual activity even if the reservation is later released", async () => {
    await withFixture(async ({ tx, admin, reviewer }) => {
      const { repository, start, manual, send, event } = await checkoutFixture(tx, admin);
      const first = await repository.checkout(admin, start);
      const pending = await repository.applyCollection(admin, { ...manual, amountCents: 3000 });
      await expect(
        repository.checkout(admin, { ...start, expectedCents: 5000, idempotencyKey: randomUUID() }),
      ).rejects.toThrow(/balance/);
      await repository.applyCollection(reviewer, {
        action: "review-payment",
        paymentId: pending.id!,
        decision: "rejected",
        reason: "Test rejected",
      });
      expect(await send(event(first.id!))).toBe(202);
      expect((await repository.status(admin)).checkout?.sessions[0].status).toBe("superseded");
      const replacement = await repository.checkout(admin, {
        ...start,
        idempotencyKey: randomUUID(),
      });
      await repository.applyCollection(admin, {
        action: "issue-credit",
        invoiceId: start.invoiceId,
        idempotencyKey: randomUUID(),
        amountCents: 2000,
        reason: "Test allowance",
      });
      expect(await send(event(replacement.id!))).toBe(202);
      const last = await repository.checkout(admin, {
        ...start,
        idempotencyKey: randomUUID(),
        expectedCents: 6000,
      });
      expect(await send({ ...event(last.id!), amountCents: 6000 })).toBe(201);
      vi.stubEnv("BILLING_CHECKOUT_MODE", undefined);
      const state = await repository.status(admin);
      expect(state.checkout?.enabled).toBe(false);
      expect(state.invoices[0].summary).toMatchObject({
        simulatedCents: 6000,
        approvedCents: 0,
        creditedCents: 2000,
        outstandingCents: 0,
      });
      await expect(
        repository.applyCollection(admin, { ...manual, reference: "TEST-H4A-2" }),
      ).rejects.toThrow(/balance/);
    });
  });
  it("quarantines signed mismatches, stale events and impossible ordering without consuming money", async () => {
    await withFixture(async ({ tx, admin }) => {
      const { repository, start, event, send } = await checkoutFixture(tx, admin);
      const session = await repository.checkout(admin, start);
      const changes: Record<string, object> = {
        workspace: { workspaceId: randomUUID() },
        account: { account: "mock-other" },
        session: { sessionId: randomUUID() },
        invoice: { invoiceNumber: "INV-20261216-FEEDAAAA" },
        currency: { currency: "USD" },
        amount: { amountCents: 7999 },
        chronology: { occurredAt: new Date(+now + 1).toISOString() },
        stale: { occurredAt: new Date(+now - 1).toISOString() },
        ordering: { kind: "refund.succeeded" },
      };
      for (const patch of Object.values(changes))
        expect(await send({ ...event(session.id!), ...patch })).toBe(202);
      const state = await repository.status(admin);
      expect(state.checkout?.exceptions.map((item) => item.reason).sort()).toEqual(
        Object.keys(changes).sort(),
      );
      expect(state.invoices[0].summary.outstandingCents).toBe(8000);
      const later = new Date(+now + 31 * 60_000);
      expect(await send({ ...event(session.id!), occurredAt: later.toISOString() }, later)).toBe(
        202,
      );
      expect(
        (await createCommercialRepository({ sql: tx, now: () => later }).status(admin)).checkout
          ?.sessions[0].status,
      ).toBe("expired");
    });
  });
  it("honors pending reservations before a signed success and keeps the independent manual review", async () => {
    await withFixture(async ({ tx, admin, reviewer }) => {
      const { repository, start, event, send, manual } = await checkoutFixture(tx, admin);
      const session = await repository.checkout(admin, start);
      const pending = await repository.applyCollection(admin, manual);
      expect(await send(event(session.id!))).toBe(202);
      await repository.applyCollection(reviewer, {
        action: "review-payment",
        paymentId: pending.id!,
        decision: "approved",
        reason: "Verified test record",
      });
      const state = await repository.status(admin);
      expect(state.checkout?.exceptions[0].reason).toBe("balance");
      expect(state.invoices[0].summary).toMatchObject({
        approvedCents: 8000,
        simulatedCents: 0,
        outstandingCents: 0,
      });
    });
  });
  it("keeps failures terminal, flags refunds and chargebacks and reverses them in the ledger", async () => {
    await withFixture(async ({ tx, admin }) => {
      const { repository, start, event, send } = await checkoutFixture(tx, admin);
      const failure = await repository.checkout(admin, start);
      await repository.checkout(admin, {
        action: "simulate",
        kind: "payment.failed",
        sessionId: failure.id!,
      });
      expect(await send(event(failure.id!))).toBe(202);
      const success = await repository.checkout(admin, { ...start, idempotencyKey: randomUUID() });
      for (const kind of ["payment.succeeded", "refund.succeeded", "chargeback"] as const) {
        await repository.checkout(admin, { action: "simulate", kind, sessionId: success.id! });
      }
      const state = await repository.status(admin);
      // Refund and chargeback both reverse the one 8000 settlement: capped, not doubled.
      expect(state.invoices[0].summary).toMatchObject({
        outstandingCents: 8000,
        simulatedCents: 8000,
        reversedCents: 8000,
        status: "refunded",
      });
      expect(state.checkout?.exceptions.map((item) => item.reason).sort()).toEqual([
        "chargeback",
        "failed",
        "ordering",
        "refund",
      ]);
      expect(state.entitlement.blocksWrites).toBe(false);

      // The reversed balance can be collected again, and both settlements count.
      const again = await repository.checkout(admin, { ...start, idempotencyKey: randomUUID() });
      await repository.checkout(admin, {
        action: "simulate",
        kind: "payment.succeeded",
        sessionId: again.id!,
      });
      expect((await repository.status(admin)).invoices[0].summary).toMatchObject({
        outstandingCents: 0,
        simulatedCents: 16000,
        reversedCents: 8000,
        status: "paid",
      });
    });
  });
});

describe.skipIf(!database)("Phase H commercial control-plane repository", () => {
  it("migrates and remains observe-only through an audited subscription lifecycle", async () => {
    await withFixture(async ({ tx, admin, manager, baseline }) => {
      expect(COMMERCIAL_MIGRATION_ID).toBe("0095_commercial_control_plane.sql");
      const repository = repo(tx);
      const initial = await repository.status(admin);
      expect(initial.subscription).toBeNull();
      expect(initial.entitlement).toMatchObject({
        configured: false,
        enforcement: "observe-only",
        blocksWrites: false,
        attention: ["subscription-unconfigured"],
      });
      expect(initial.usage).toMatchObject({
        activeCompanies: baseline.activeCompanies + 2,
        activeStaff: baseline.activeStaff,
        storageBytes: baseline.storageBytes + 2 * 1024 ** 3,
        documentsScanned: baseline.documentsScanned + 1,
        outboundMessages: baseline.outboundMessages + 1,
      });
      await expect(repository.status(manager)).rejects.toThrow(/Forbidden/i);
      await expect(
        repository.applySubscription(manager, {
          action: "initialize",
          planKey: "starter",
          status: "trial",
          trialDays: 30,
          monthlyPriceCents: 180_000,
          reason: "Signed fictional pilot agreement",
        }),
      ).rejects.toThrow(/Forbidden/i);

      expect(
        await repository.applySubscription(admin, {
          action: "initialize",
          planKey: "starter",
          status: "trial",
          trialDays: 30,
          monthlyPriceCents: 180_000,
          reason: "Signed fictional pilot agreement",
        }),
      ).toMatchObject({ ok: true, outcome: "subscription-initialized" });
      const trial = await repository.status(admin);
      expect(trial.subscription).toMatchObject({
        planKey: "starter",
        status: "trial",
        currency: "HKD",
        monthlyPriceCents: 180_000,
        trialEndsAt: new Date(now.getTime() + 30 * 86_400_000).toISOString(),
        graceEndsAt: null,
        revision: 1,
      });
      expect(trial.subscription?.overrides).toEqual({
        activeCompanies: null,
        staffSeats: null,
        storageBytes: null,
        monthlyScans: null,
        monthlyOutboundMessages: null,
      });
      expect(trial.entitlement).toMatchObject({
        configured: true,
        enforcement: "observe-only",
        blocksWrites: false,
        attention: [],
      });
      expect(trial.subscriptionEvents[0]).toMatchObject({
        eventType: "initialized",
        actor: "Admin One",
        reason: "Signed fictional pilot agreement",
        before: {},
      });

      await expect(
        repository.applySubscription(admin, {
          action: "initialize",
          planKey: "starter",
          status: "active",
          monthlyPriceCents: null,
          reason: "Duplicate subscription",
        }),
      ).rejects.toThrow(/already exists/i);
      await expect(
        repository.applySubscription(admin, {
          action: "change-plan",
          expectedRevision: 99,
          planKey: "professional",
          reason: "Stale update",
        }),
      ).rejects.toThrow(/revision changed/i);

      await repository.applySubscription(admin, {
        action: "change-plan",
        expectedRevision: 1,
        planKey: "professional",
        reason: "Upgraded for fictional volume",
      });
      await repository.applySubscription(admin, {
        action: "override-limits",
        expectedRevision: 2,
        overrides: { activeCompanies: 25, staffSeats: 8 },
        reason: "Fictional negotiated capacity",
      });
      await repository.applySubscription(admin, {
        action: "set-price",
        expectedRevision: 3,
        monthlyPriceCents: 220_000,
        reason: "Fictional contracted price",
      });
      await repository.applySubscription(admin, {
        action: "change-status",
        expectedRevision: 4,
        status: "grace",
        termDays: 7,
        reason: "Fictional grace period",
      });
      const final = await repository.status(admin);
      expect(final.subscription).toMatchObject({
        planKey: "professional",
        status: "grace",
        monthlyPriceCents: 220_000,
        trialEndsAt: null,
        graceEndsAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
        revision: 5,
      });
      expect(final.subscription?.overrides).toMatchObject({
        activeCompanies: 25,
        staffSeats: 8,
        storageBytes: null,
      });
      expect(final.subscriptionEvents.map((event) => event.eventType)).toEqual([
        "status-changed",
        "price-updated",
        "limits-overridden",
        "plan-changed",
        "initialized",
      ]);
      expect(final.subscriptionEvents.every((event) => event.actor === "Admin One")).toBe(true);
      const [sideEffects] = await tx`
        select (select count(*)::int from company_contacts) contacts,
          (select count(*)::int from companies where reminder_activation_id is not null) reminders
      `;
      expect(sideEffects).toEqual({ contacts: 0, reminders: 0 });
    });
  });

  it("records real usage with a planning cost estimate and an idempotent monthly snapshot", async () => {
    await withFixture(async ({ tx, admin, baseline }) => {
      const repository = repo(tx);
      await repository.applySubscription(admin, {
        action: "initialize",
        planKey: "starter",
        status: "active",
        monthlyPriceCents: 180_000,
        reason: "Fictional monthly subscription",
      });
      const live = await repository.status(admin);
      const expectedUsage: UsageCounts = {
        activeCompanies: baseline.activeCompanies + 2,
        activeStaff: baseline.activeStaff,
        storageBytes: baseline.storageBytes + 2 * 1024 ** 3,
        documentsScanned: baseline.documentsScanned + 1,
        outboundMessages: baseline.outboundMessages + 1,
      };
      const cost = estimateInfrastructureCost(expectedUsage);
      const margin = estimateMargin(180_000, cost.totalCents);
      expect(live.usage).toMatchObject({
        ...expectedUsage,
        periodStart: "2026-12-01",
        periodEnd: "2027-01-01",
        costEstimateCents: cost.totalCents,
        revenueEstimateCents: 180_000,
        grossMarginCents: margin.grossMarginCents,
      });
      expect(live.usage.costEstimate).toEqual(cost);
      const first = await repository.recordUsageSnapshot(admin);
      expect(first).toMatchObject({ ok: true, outcome: "snapshot-recorded", idempotent: false });
      const repeat = await repository.recordUsageSnapshot(admin);
      expect(repeat).toMatchObject({ ok: true, outcome: "snapshot-recorded", idempotent: true });
      expect(repeat.id).toBe(first.id);
      const state = await repository.status(admin);
      expect(state.snapshots).toHaveLength(1);
      expect(state.snapshots[0]).toMatchObject({
        id: first.id,
        periodStart: "2026-12-01",
        periodEnd: "2027-01-01",
        planKey: "starter",
        subscriptionStatus: "active",
        costEstimateCents: cost.totalCents,
        revenueEstimateCents: 180_000,
        grossMarginCents: margin.grossMarginCents,
        costModelVersion: "planning-2026-12-hkd-v1",
        recordedBy: "Admin One",
      });
    });
  });

  it("records invoices, maker-checker payments and credits without touching client delivery", async () => {
    await withFixture(async ({ tx, admin, reviewer, outboxRowsBefore }) => {
      const repository = repo(tx);
      await repository.applySubscription(admin, {
        action: "initialize",
        planKey: "starter",
        status: "active",
        monthlyPriceCents: 180_000,
        reason: "Fictional paid pilot",
      });
      const invoiceKey = randomUUID();
      const created = await repository.applyCollection(admin, {
        action: "create-invoice",
        idempotencyKey: invoiceKey,
        description: "Fictional January SaaS subscription",
        amountCents: 180_000,
        currency: "HKD",
        dueDate: "2026-12-31",
        periodStart: "2027-01-01",
        periodEnd: "2027-02-01",
      });
      expect(created).toMatchObject({ ok: true, outcome: "invoice-created", idempotent: false });
      const repeated = await repository.applyCollection(admin, {
        action: "create-invoice",
        idempotencyKey: invoiceKey,
        description: "Fictional January SaaS subscription",
        amountCents: 180_000,
        currency: "HKD",
        dueDate: "2026-12-31",
        periodStart: "2027-01-01",
        periodEnd: "2027-02-01",
      });
      expect(repeated).toMatchObject({ ok: true, idempotent: true, id: created.id });
      let state = await repository.status(admin);
      expect(state.invoices).toHaveLength(1);
      const invoice = state.invoices[0];
      expect(invoice.invoiceNumber).toMatch(/^INV-20261216-[A-F0-9]{8}$/);
      expect(invoice.summary).toMatchObject({
        approvedCents: 0,
        pendingCents: 0,
        outstandingCents: 180_000,
        availableToRecordCents: 180_000,
        status: "open",
        overdue: false,
      });

      const paid = await repository.applyCollection(admin, {
        action: "record-payment",
        invoiceId: invoice.id,
        amountCents: 180_000,
        method: "fps",
        reference: "FPS-H-0001",
        receivedOn: "2026-12-16",
      });
      expect(paid).toMatchObject({ ok: true, outcome: "payment-recorded" });
      const ownReview = await repository.status(admin);
      expect(ownReview.invoices[0].payments[0]).toMatchObject({
        status: "pending",
        canReview: false,
        submittedBy: "Admin One",
      });
      const reviewerState = await repository.status(reviewer);
      expect(reviewerState.invoices[0].payments[0]).toMatchObject({
        status: "pending",
        canReview: true,
      });
      await expect(
        repository.applyCollection(admin, {
          action: "review-payment",
          paymentId: paid.id!,
          decision: "approved",
          reason: "Self approval must fail",
        }),
      ).rejects.toThrow(/different Admin/i);
      await expect(
        repository.applyCollection(admin, {
          action: "record-payment",
          invoiceId: invoice.id,
          amountCents: 1,
          method: "bank_transfer",
          reference: "BANK-H-OVER",
          receivedOn: "2026-12-16",
        }),
      ).rejects.toThrow(/available invoice balance/i);
      await repository.applyCollection(reviewer, {
        action: "review-payment",
        paymentId: paid.id!,
        decision: "approved",
        reason: "Fictional FPS statement checked",
      });
      const duplicateRef = await repository.applyCollection(admin, {
        action: "record-payment",
        invoiceId: invoice.id,
        amountCents: 180_000,
        method: "fps",
        reference: "FPS-H-0001",
        receivedOn: "2026-12-16",
      });
      expect(duplicateRef).toMatchObject({ ok: true, idempotent: true, id: paid.id });
      state = await repository.status(admin);
      expect(state.invoices[0].summary).toMatchObject({
        status: "paid",
        approvedCents: 180_000,
        outstandingCents: 0,
        availableToRecordCents: 0,
      });

      const secondKey = randomUUID();
      const second = await repository.applyCollection(admin, {
        action: "create-invoice",
        idempotencyKey: secondKey,
        description: "Fictional February SaaS subscription",
        amountCents: 100_000,
        currency: "HKD",
        dueDate: "2027-01-31",
      });
      const partial = await repository.applyCollection(admin, {
        action: "record-payment",
        invoiceId: second.id!,
        amountCents: 40_000,
        method: "bank_transfer",
        reference: "BANK-H-0002",
        receivedOn: "2026-12-16",
      });
      await repository.applyCollection(reviewer, {
        action: "review-payment",
        paymentId: partial.id!,
        decision: "approved",
        reason: "Fictional bank statement checked",
      });
      await repository.applyCollection(admin, {
        action: "issue-credit",
        idempotencyKey: randomUUID(),
        invoiceId: second.id!,
        amountCents: 10_000,
        reason: "Fictional service adjustment",
      });
      await expect(
        repository.applyCollection(admin, {
          action: "issue-credit",
          idempotencyKey: randomUUID(),
          invoiceId: second.id!,
          amountCents: 50_001,
          reason: "Fictional over-credit",
        }),
      ).rejects.toThrow(/credit exceeds/i);
      await expect(
        repository.applyCollection(admin, {
          action: "void-invoice",
          invoiceId: second.id!,
          reason: "Cannot void with payments",
        }),
      ).rejects.toThrow(/active payments or credit notes/i);
      const third = await repository.applyCollection(admin, {
        action: "create-invoice",
        idempotencyKey: randomUUID(),
        description: "Fictional cancelled invoice",
        amountCents: 50_000,
        currency: "HKD",
        dueDate: "2027-02-28",
      });
      const rejected = await repository.applyCollection(admin, {
        action: "record-payment",
        invoiceId: third.id!,
        amountCents: 50_000,
        method: "cheque",
        reference: "CHEQUE-H-0003",
        receivedOn: "2026-12-16",
      });
      await repository.applyCollection(reviewer, {
        action: "review-payment",
        paymentId: rejected.id!,
        decision: "rejected",
        reason: "Fictional cheque not received",
      });
      await repository.applyCollection(admin, {
        action: "void-invoice",
        invoiceId: third.id!,
        reason: "Fictional invoice issued in error",
      });
      state = await repository.status(admin);
      expect(state.invoices).toHaveLength(3);
      expect(state.invoices.find((item) => item.id === second.id)).toMatchObject({
        summary: {
          status: "partial",
          approvedCents: 40_000,
          creditedCents: 10_000,
          outstandingCents: 50_000,
          availableToRecordCents: 50_000,
        },
      });
      expect(state.invoices.find((item) => item.id === third.id)?.summary.status).toBe("void");
      expect(state.collectionEvents.map((event) => event.eventType)).toEqual(
        expect.arrayContaining([
          "invoice-created",
          "payment-recorded",
          "payment-approved",
          "payment-rejected",
          "credit-note-issued",
          "invoice-voided",
        ]),
      );
      const [safety] = await tx`
        select (select count(*)::int from company_contacts) as contacts,
          (select count(*)::int from notification_outbox) as outbox,
          (select count(*)::int from companies where reminder_activation_id is not null) as reminders
      `;
      expect(safety).toEqual({ contacts: 0, outbox: outboxRowsBefore + 1, reminders: 0 });
    });
  });
});
