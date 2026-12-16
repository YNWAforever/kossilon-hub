import { createHash, randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { createSqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { COMMERCIAL_MIGRATION_ID, createCommercialRepository } from "./repository";
import type { UsageCounts } from "./entitlements";
import { estimateInfrastructureCost, estimateMargin } from "./usage";

const url = process.env.TEST_DATABASE_URL;
const database = url ? createSqlClient(url) : null;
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
  await expect(
    database!.begin(async (tx) => {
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
          JSON.stringify([
            workspaceId,
            "preview",
            firm,
            server.db,
            branch,
            account,
            bucket,
            issuer,
          ]),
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
      await seedUsage(tx, { adminId, teamId, now });
      await run({
        tx,
        admin: actor(adminId, "Admin"),
        reviewer: actor(reviewerId, "Admin"),
        manager: actor(managerId, "Manager"),
        teamId,
        baseline,
        outboxRowsBefore: beforeSeed.count,
      });
      throw discard;
    }),
  ).rejects.toBe(discard);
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
