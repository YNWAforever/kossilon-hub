import { createHash, randomBytes } from "node:crypto";
import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import { boundWorkspace, recoveryRuntime } from "@/features/trust/workspace";
import {
  acknowledgeCheckoutException,
  activateStripeCheckout,
  applyCheckout,
  checkoutInstalled,
  expireStripeCheckout,
  listStripeExpiryTargets,
  loadStripeResumeTarget,
  providerCheckoutInstalled,
  readCheckout,
  readInvoiceLedger,
  recordStripeExpiryOutcome,
  recordVerifiedCheckout,
  recordVerifiedStripeEvent,
  reserveStripeCheckout,
  supersedeCheckout,
  touchStripeCheckoutSync,
  type StripeFinancialEvent,
  type StripeCheckoutReservation,
} from "./checkout-repository";
import { mockCheckout, mockWebhook, type Disposition } from "./mock-checkout";
import {
  billingRuntime,
  stripeWebhook,
  type StripeCheckoutAdapter,
  type StripeRuntimeOptions,
  type StripeSessionSnapshot,
} from "./provider-checkout";
import {
  checkoutCommand,
  type CheckoutCommand,
  collectionCommand,
  subscriptionCommand,
  type CollectionCommand,
  type SubscriptionCommand,
} from "./commands";
import {
  assessEntitlements,
  type CommercialSubscription,
  type EntitlementAssessment,
  type SubscriptionOverrides,
  type SubscriptionStatus,
  type UsageCounts,
} from "./entitlements";
import {
  summarizeInvoice,
  type InvoiceSummary,
  type PaymentMethod,
  type PaymentStatus,
} from "./collections";
import {
  COST_MODEL,
  HKD,
  hongKongDate,
  hongKongMonthWindow,
  estimateInfrastructureCost,
  estimateMargin,
  type CostEstimate,
} from "./usage";
import { DIMENSION_KEYS, PLAN_CATALOG, type PlanKey } from "./plans";

export const COMMERCIAL_MIGRATION_ID = "0095_commercial_control_plane.sql";
const ALLOWED_CURRENCY = HKD;

type Tx = postgres.TransactionSql;
type Query = SqlClient | Tx;
type RepositoryOptions = {
  sql?: Query;
  env?: Record<string, string | undefined>;
  now?: () => Date;
  stripe?: StripeRuntimeOptions;
};
type AdminContext = { tx: Tx; workspaceId: string; adminId: string; firm: string };

type SubscriptionRow = {
  id: string;
  workspace_id: string;
  plan_key: PlanKey;
  status: SubscriptionStatus;
  currency: typeof ALLOWED_CURRENCY;
  monthly_price_cents: string | number | null;
  trial_ends_at: Date | string | null;
  grace_ends_at: Date | string | null;
  active_companies_limit: number | null;
  staff_seats_limit: number | null;
  storage_bytes_limit: string | number | null;
  monthly_scans_limit: number | null;
  monthly_outbound_limit: number | null;
  revision: number;
  updated_at: Date | string;
};
type InvoiceRow = {
  id: string;
  invoice_number: string;
  plan_key: PlanKey;
  currency: typeof ALLOWED_CURRENCY;
  amount_cents: string | number;
  description: string;
  due_date: string;
  period_start: string | null;
  period_end: string | null;
  voided_at: Date | string | null;
  void_reason: string | null;
  created_by: string;
  creator_name: string;
  created_at: Date | string;
};
type PaymentRow = {
  id: string;
  invoice_id: string;
  amount_cents: string | number;
  method: PaymentMethod;
  reference: string;
  received_on: string;
  status: PaymentStatus;
  submitted_by: string;
  submitter_name: string;
  submitted_at: Date | string;
  reviewed_by: string | null;
  reviewer_name: string | null;
  reviewed_at: Date | string | null;
  review_reason: string | null;
};
type CreditRow = {
  id: string;
  invoice_id: string;
  amount_cents: string | number;
  reason: string;
  issued_by: string;
  issuer_name: string;
  created_at: Date | string;
};
type SnapshotRow = {
  id: string;
  period_start: string;
  period_end: string;
  plan_key: PlanKey;
  subscription_status: SubscriptionStatus;
  active_companies: number;
  active_staff: number;
  storage_bytes: string | number;
  documents_scanned: number;
  outbound_messages: number;
  cost_model_version: string;
  cost_estimate_cents: string | number;
  revenue_estimate_cents: string | number | null;
  gross_margin_cents: string | number | null;
  recorded_by: string;
  recorder_name: string;
  observed_at: Date | string;
};

export type CommercialPaymentView = {
  id: string;
  invoiceId: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string;
  receivedOn: string;
  status: PaymentStatus;
  submittedById: string;
  submittedBy: string;
  submittedAt: string;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  canReview: boolean;
};
export type SubscriptionSnapshotView = {
  id: string;
  planKey: PlanKey;
  status: SubscriptionStatus;
  currency: typeof ALLOWED_CURRENCY;
  monthlyPriceCents: number | null;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  overrides: SubscriptionOverrides;
  revision: number;
};
export type CollectionMetadata = Record<string, string | number | boolean | null>;
export type CommercialCreditView = {
  id: string;
  invoiceId: string;
  amountCents: number;
  reason: string;
  issuedBy: string;
  createdAt: string;
};
export type CommercialInvoiceView = {
  id: string;
  invoiceNumber: string;
  planKey: PlanKey;
  currency: typeof ALLOWED_CURRENCY;
  amountCents: number;
  description: string;
  dueDate: string;
  periodStart: string | null;
  periodEnd: string | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdBy: string;
  createdAt: string;
  summary: InvoiceSummary;
  payments: CommercialPaymentView[];
  credits: CommercialCreditView[];
};
export type CommercialSubscriptionEventView = {
  seq: string;
  eventType: string;
  actor: string;
  reason: string;
  before: Partial<SubscriptionSnapshotView>;
  after: SubscriptionSnapshotView;
  createdAt: string;
};
export type CommercialCollectionEventView = {
  seq: string;
  eventType: string;
  invoiceNumber: string;
  actor: string;
  metadata: CollectionMetadata;
  createdAt: string;
};
export type CommercialUsageSnapshotView = {
  id: string;
  periodStart: string;
  periodEnd: string;
  planKey: PlanKey;
  subscriptionStatus: SubscriptionStatus;
  usage: UsageCounts;
  costEstimateCents: number;
  revenueEstimateCents: number | null;
  grossMarginCents: number | null;
  costModelVersion: string;
  recordedBy: string;
  observedAt: string;
};
export type CommercialUsageView = UsageCounts & {
  periodStart: string;
  periodEnd: string;
  costEstimate: CostEstimate;
  costEstimateCents: number;
  revenueEstimateCents: number | null;
  grossMarginCents: number | null;
  marginBps: number | null;
};
export type CommercialStatus = {
  checkout: Awaited<ReturnType<typeof readCheckout>>;
  subscription: CommercialSubscription | null;
  entitlement: EntitlementAssessment;
  usage: CommercialUsageView;
  invoices: CommercialInvoiceView[];
  snapshots: CommercialUsageSnapshotView[];
  subscriptionEvents: CommercialSubscriptionEventView[];
  collectionEvents: CommercialCollectionEventView[];
  plans: typeof PLAN_CATALOG;
  costModel: typeof COST_MODEL;
};
export type CommercialActionResult = {
  ok: boolean;
  outcome:
    | "subscription-initialized"
    | "subscription-updated"
    | "invoice-created"
    | "payment-recorded"
    | "payment-reviewed"
    | "credit-note-issued"
    | "invoice-voided"
    | "snapshot-recorded"
    | "checkout-started"
    | "mock-settled"
    | "mock-review"
    | "exception-acknowledged"
    | "not-found"
    | "unchanged";
  id?: string;
  redirectUrl?: string;
  idempotent?: boolean;
  error?: string;
};

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}
const num = (value: string | number | null | undefined): number =>
  value == null ? 0 : Number(value);
const nullableNum = (value: string | number | null | undefined): number | null =>
  value == null ? null : Number(value);

function overridesFromRow(row: SubscriptionRow): SubscriptionOverrides {
  return {
    activeCompanies: row.active_companies_limit,
    staffSeats: row.staff_seats_limit,
    storageBytes: nullableNum(row.storage_bytes_limit),
    monthlyScans: row.monthly_scans_limit,
    monthlyOutboundMessages: row.monthly_outbound_limit,
  };
}

function mapSubscription(row: SubscriptionRow): CommercialSubscription {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    planKey: row.plan_key,
    status: row.status,
    currency: row.currency,
    monthlyPriceCents: nullableNum(row.monthly_price_cents),
    trialEndsAt: iso(row.trial_ends_at),
    graceEndsAt: iso(row.grace_ends_at),
    overrides: overridesFromRow(row),
    revision: row.revision,
    updatedAt: iso(row.updated_at) ?? new Date(0).toISOString(),
  };
}

function subscriptionSnapshot(row: SubscriptionRow): SubscriptionSnapshotView {
  const subscription = mapSubscription(row);
  return {
    id: subscription.id,
    planKey: subscription.planKey,
    status: subscription.status,
    currency: subscription.currency,
    monthlyPriceCents: subscription.monthlyPriceCents,
    trialEndsAt: subscription.trialEndsAt,
    graceEndsAt: subscription.graceEndsAt,
    overrides: subscription.overrides,
    revision: subscription.revision,
  };
}

function mapSnapshot(row: SnapshotRow): CommercialUsageSnapshotView {
  return {
    id: row.id,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    planKey: row.plan_key,
    subscriptionStatus: row.subscription_status,
    usage: {
      activeCompanies: row.active_companies,
      activeStaff: row.active_staff,
      storageBytes: num(row.storage_bytes),
      documentsScanned: row.documents_scanned,
      outboundMessages: row.outbound_messages,
    },
    costEstimateCents: num(row.cost_estimate_cents),
    revenueEstimateCents: nullableNum(row.revenue_estimate_cents),
    grossMarginCents: nullableNum(row.gross_margin_cents),
    costModelVersion: row.cost_model_version,
    recordedBy: row.recorder_name,
    observedAt: iso(row.observed_at) ?? new Date(0).toISOString(),
  };
}

function paymentView(row: PaymentRow, adminId: string): CommercialPaymentView {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    amountCents: num(row.amount_cents),
    method: row.method,
    reference: row.reference,
    receivedOn: row.received_on,
    status: row.status,
    submittedById: row.submitted_by,
    submittedBy: row.submitter_name,
    submittedAt: iso(row.submitted_at) ?? new Date(0).toISOString(),
    reviewedBy: row.reviewer_name,
    reviewedAt: iso(row.reviewed_at),
    reviewReason: row.review_reason,
    canReview: row.status === "pending" && row.submitted_by !== adminId,
  };
}

function mapCredit(row: CreditRow): CommercialCreditView {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    amountCents: num(row.amount_cents),
    reason: row.reason,
    issuedBy: row.issuer_name,
    createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
  };
}

async function withCommercialAdmin<T>(
  database: Query,
  actor: AuthenticatedActor,
  write: boolean,
  run: (ctx: AdminContext) => Promise<T>,
): Promise<T> {
  async function execute(tx: Tx) {
    if (!actor.active || actor.role !== "Admin" || !actor.userId)
      throw new Error("Forbidden: Admin access required.");
    if (write) await assertApplicationWriteSchema(tx);
    const runtime = recoveryRuntime();
    if (!runtime) throw new Error("Commercial control unavailable");
    const admin = await requireCurrentNarAdmin(tx, actor, write);
    const binding = await boundWorkspace(tx, runtime.workspace, write);
    if (!binding) throw new Error("Unverified commercial workspace");
    const [installed] =
      await tx`select 1 as installed from schema_migrations where id=${COMMERCIAL_MIGRATION_ID}`;
    if (!installed) throw new Error("Commercial control unavailable");
    return run({
      tx,
      workspaceId: runtime.workspace.id,
      adminId: admin.userId,
      firm: runtime.workspace.firm,
    });
  }
  return (
    "begin" in database ? database.begin(execute) : database.savepoint(execute)
  ) as Promise<T>;
}

async function readSubscription(
  tx: Query,
  workspaceId: string,
  lock = false,
): Promise<SubscriptionRow | null> {
  const [row] = await tx<SubscriptionRow[]>`
    select id,workspace_id,plan_key,status,currency,monthly_price_cents,
      trial_ends_at,grace_ends_at,active_companies_limit,staff_seats_limit,
      storage_bytes_limit,monthly_scans_limit,monthly_outbound_limit,revision,updated_at
    from commercial_subscriptions where workspace_id=${workspaceId}
    ${lock ? tx`for update` : tx``}
  `;
  return row ?? null;
}

async function readUsage(
  tx: Query,
  month: ReturnType<typeof hongKongMonthWindow>,
): Promise<UsageCounts> {
  const [row] = await tx<
    {
      active_companies: number;
      active_staff: number;
      storage_bytes: string;
      documents_scanned: number;
      outbound_messages: number;
    }[]
  >`
    select
      (select count(*)::int from companies where status='active') as active_companies,
      (select count(*)::int from users u join staff_profiles sp on sp.user_id=u.id
        where u.active and sp.active and sp.role=u.role and u.role in ('Admin','Manager','Staff'))
        as active_staff,
      (select coalesce(sum(coalesce(v.verified_byte_size,v.declared_byte_size,0)),0)::text
        from document_versions v where v.superseded_by_version_id is null) as storage_bytes,
      (select count(*)::int from document_upload_intents
        where scanned_at is not null and scanned_at>=${month.start}::timestamptz and scanned_at<${month.end}::timestamptz)
        as documents_scanned,
      ((
        select count(*)::int from notification_outbox
        where status='sent' and sent_at is not null and sent_at>=${month.start}::timestamptz and sent_at<${month.end}::timestamptz
      ) + (
        select count(*)::int from pilot_live_email_messages
        where status<>'cancelled' and created_at>=${month.start}::timestamptz and created_at<${month.end}::timestamptz
      ))::int as outbound_messages
  `;
  return {
    activeCompanies: row?.active_companies ?? 0,
    activeStaff: row?.active_staff ?? 0,
    storageBytes: num(row?.storage_bytes),
    documentsScanned: row?.documents_scanned ?? 0,
    outboundMessages: row?.outbound_messages ?? 0,
  };
}

export function handleCheckoutWebhook(request: Request, options: RepositoryOptions = {}) {
  const adapter = mockCheckout();
  const now = options.now ?? (() => new Date());
  return mockWebhook(request, adapter, now, async (input) => {
    const database = options.sql ?? getSqlClient();
    const runtime = recoveryRuntime();
    if (!adapter || !runtime || runtime.workspace.environment !== "preview")
      throw new Error("Checkout unavailable");
    const { workspace } = runtime;
    const execute = async (tx: Tx) => {
      await assertApplicationWriteSchema(tx);
      if (!(await boundWorkspace(tx, workspace, true)) || !(await checkoutInstalled(tx)))
        throw new Error("Checkout unavailable");
      return recordVerifiedCheckout(
        { tx, workspaceId: workspace.id, account: `mock-${workspace.firm}`, adapter, now: now() },
        input,
        null,
      );
    };
    return (
      "begin" in database ? database.begin(execute) : database.savepoint(execute)
    ) as Promise<Disposition>;
  });
}

export function handleStripeCheckoutWebhook(request: Request, options: RepositoryOptions = {}) {
  const runtimeEnv = options.env ?? process.env;
  const billing = billingRuntime(runtimeEnv, options.stripe);
  const adapter = billing.mode === "stripe_test" ? billing.adapter : null;
  const now = options.now ?? (() => new Date());
  return stripeWebhook(request, adapter, now, async (event) => {
    const database = options.sql ?? getSqlClient();
    const runtime = recoveryRuntime(runtimeEnv);
    if (!adapter || !runtime || runtime.workspace.environment !== "preview")
      throw new Error("Stripe checkout unavailable");
    const execute = async (tx: Tx) => {
      await assertApplicationWriteSchema(tx);
      if (
        !(await boundWorkspace(tx, runtime.workspace, true)) ||
        !(await checkoutInstalled(tx)) ||
        !(await providerCheckoutInstalled(tx))
      )
        throw new Error("Stripe checkout unavailable");
      return recordVerifiedStripeEvent(
        {
          tx,
          workspaceId: runtime.workspace.id,
          account: adapter.account,
          now: now(),
        },
        event,
        "provider_signature",
      );
    };
    return (
      "begin" in database ? database.begin(execute) : database.savepoint(execute)
    ) as Promise<Disposition>;
  });
}

async function insertSubscriptionEvent(
  tx: Tx,
  workspaceId: string,
  row: SubscriptionRow,
  eventType: string,
  actorId: string,
  reason: string,
  before: Partial<SubscriptionSnapshotView>,
) {
  await tx`
    insert into commercial_subscription_events(
      workspace_id,subscription_id,event_type,actor_user_id,reason,before_state,after_state
    ) values(
      ${workspaceId},${row.id},${eventType},${actorId},${reason},
      ${tx.json(before as postgres.JSONValue)},${tx.json(subscriptionSnapshot(row) as postgres.JSONValue)}
    )
  `;
}

async function insertCollectionEvent(
  tx: Tx,
  workspaceId: string,
  invoiceId: string,
  eventType: string,
  actorId: string,
  metadata: CollectionMetadata,
  paymentId: string | null = null,
  creditNoteId: string | null = null,
) {
  await tx`
    insert into commercial_collection_events(
      workspace_id,invoice_id,payment_id,credit_note_id,event_type,actor_user_id,metadata
    ) values(
      ${workspaceId},${invoiceId},${paymentId},${creditNoteId},${eventType},${actorId},${tx.json(metadata as postgres.JSONValue)}
    )
  `;
}

function invoiceNumber(now: Date): string {
  const date = hongKongDate(now).replaceAll("-", "");
  return `INV-${date}-${randomBytes(4).toString("hex").toUpperCase()}`;
}

function paidLookupEvent(
  snapshot: StripeSessionSnapshot,
  internalSessionId: string,
  binding: { workspaceId: string; invoiceId: string },
  current: Date,
): StripeFinancialEvent {
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "stripe_test_status_lookup",
        snapshot.providerSessionId,
        snapshot.providerPaymentId,
        snapshot.amountCents,
        snapshot.currency,
        "paid",
      ]),
    )
    .digest("hex");
  return {
    kind: "payment.succeeded",
    eventId:
      `lookup:${snapshot.providerSessionId}:paid`.length <= 100
        ? `lookup:${snapshot.providerSessionId}:paid`
        : `lookup:${digest.slice(0, 64)}`,
    eventType: "status.lookup",
    providerSessionId: snapshot.providerSessionId,
    providerPaymentId: snapshot.providerPaymentId,
    internalSessionId,
    workspaceId: binding.workspaceId,
    invoiceId: binding.invoiceId,
    account: snapshot.account,
    amountCents: snapshot.amountCents,
    currency: snapshot.currency,
    occurredAt: current.toISOString(),
    signedAt: current.getTime(),
    digest,
    livemode: false,
  };
}

export function createCommercialRepository(options: RepositoryOptions = {}) {
  const database = options.sql ?? getSqlClient();
  const now = options.now ?? (() => new Date());
  const runtimeEnv = options.env ?? process.env;

  /**
   * Expires, at Stripe, every superseded hosted session the local ledger has
   * retired (M6). Runs after the transaction that superseded them commits.
   *
   * Never silent: each outcome is written to the session row, and a failure
   * stays 'failed' (shown on the billing panel) and is retried on the next
   * commercial action. If Stripe says the session was paid in the meantime,
   * the payment is recorded through the status-lookup path, which files it
   * for review against the superseded quote instead of letting it vanish.
   */
  async function expireSupersededStripeSessions(
    actor: AuthenticatedActor,
    adapter: StripeCheckoutAdapter,
  ): Promise<{ expired: number; failed: number }> {
    const targets = await withCommercialAdmin(database, actor, false, ({ tx, workspaceId }) =>
      listStripeExpiryTargets(tx, workspaceId),
    );
    let expired = 0;
    let failed = 0;
    for (const target of targets) {
      let outcome: "expired" | "failed" | "paid" = "failed";
      let error: string | null = null;
      try {
        await adapter.expireHostedCheckout({
          providerSessionId: target.providerSessionId,
          expected: target.binding,
        });
        outcome = "expired";
      } catch (expireError) {
        error = expireError instanceof Error ? expireError.message : "Stripe expiry failed";
        try {
          const snapshot = await adapter.retrieveHostedCheckout({
            providerSessionId: target.providerSessionId,
            expected: target.binding,
          });
          if (snapshot.state === "expired") {
            outcome = "expired";
          } else if (snapshot.state === "paid" && snapshot.providerPaymentId) {
            const current = now();
            const disposition = await withCommercialAdmin(
              database,
              actor,
              true,
              ({ tx, workspaceId }) =>
                recordVerifiedStripeEvent(
                  { tx, workspaceId, account: adapter.account, now: current },
                  paidLookupEvent(snapshot, target.id, target.binding, current),
                  "provider_status_lookup",
                ),
            );
            // Terminal only once the payment is on file (a review receipt, or a
            // replay of one). Nothing is left to expire, so it is never retried.
            if (disposition !== "conflict") {
              outcome = "paid";
              error = null;
            } else {
              error = "Paid at Stripe before it could be expired; the receipt conflicts.";
            }
          }
        } catch {
          // The expiry error above is the one worth keeping.
        }
      }
      if (outcome === "failed")
        console.error("stripe checkout expiry failed", { sessionId: target.id, error });
      await withCommercialAdmin(database, actor, true, ({ tx, workspaceId }) =>
        recordStripeExpiryOutcome(tx, { workspaceId, id: target.id, outcome, error, now: now() }),
      );
      if (outcome === "expired") expired += 1;
      else if (outcome === "failed") failed += 1;
    }
    return { expired, failed };
  }

  async function withStripeExpirySweep<T>(
    actor: AuthenticatedActor,
    run: () => Promise<T>,
  ): Promise<T> {
    const result = await run();
    const billing = billingRuntime(runtimeEnv, options.stripe);
    if (billing.mode === "stripe_test") {
      // The command above has committed; a sweep failure must not report it
      // as failed. Rows stay 'pending' (shown on the panel) and are retried.
      try {
        await expireSupersededStripeSessions(actor, billing.adapter);
      } catch (sweepError) {
        console.error("stripe checkout expiry sweep failed", {
          message: sweepError instanceof Error ? sweepError.message : "unknown",
        });
      }
    }
    return result;
  }

  async function finishStripeReservation(
    actor: AuthenticatedActor,
    adapter: StripeCheckoutAdapter,
    reservation: StripeCheckoutReservation,
  ): Promise<CommercialActionResult> {
    if (reservation.kind === "closed")
      return { ok: true, outcome: "checkout-started", id: reservation.id, idempotent: true };
    if (reservation.kind === "create") {
      const created = await adapter.createHostedCheckout({
        sessionId: reservation.id,
        workspaceId: reservation.binding.workspaceId,
        invoiceId: reservation.binding.invoiceId,
        invoiceNumber: reservation.invoiceNumber,
        amountCents: reservation.binding.amountCents,
      });
      let activated: Awaited<ReturnType<typeof activateStripeCheckout>>;
      try {
        activated = await withCommercialAdmin(database, actor, true, ({ tx, workspaceId }) =>
          activateStripeCheckout(tx, {
            workspaceId,
            id: reservation.id,
            providerSessionId: created.providerSessionId,
            expiresAt: created.expiresAt,
            now: now(),
          }),
        );
      } catch (activationError) {
        // The reservation was superseded while Stripe was creating the session,
        // so nothing local points at it. Expire it now or it stays payable.
        try {
          await adapter.expireHostedCheckout({
            providerSessionId: created.providerSessionId,
            expected: reservation.binding,
          });
        } catch {
          throw new Error(
            `Stripe checkout ${created.providerSessionId} was created for a superseded reservation and could not be expired; expire it in the Stripe dashboard.`,
          );
        }
        throw activationError;
      }
      return activated.status === "open"
        ? {
            ok: true,
            outcome: "checkout-started",
            id: activated.id,
            redirectUrl: created.redirectUrl,
          }
        : { ok: true, outcome: "checkout-started", id: activated.id, idempotent: true };
    }
    const snapshot = await adapter.retrieveHostedCheckout({
      providerSessionId: reservation.providerSessionId,
      expected: reservation.binding,
    });
    if (snapshot.state === "paid") {
      if (!snapshot.providerPaymentId) throw new Error("Stripe payment reference missing");
      const current = now();
      const event = paidLookupEvent(snapshot, reservation.id, reservation.binding, current);
      const outcome = await withCommercialAdmin(
        database,
        actor,
        true,
        async ({ tx, workspaceId }) => {
          if (!(await providerCheckoutInstalled(tx)))
            throw new Error("Stripe checkout unavailable");
          return recordVerifiedStripeEvent(
            { tx, workspaceId, account: adapter.account, now: current },
            event,
            "provider_status_lookup",
          );
        },
      );
      return {
        ok: outcome === "settled" || outcome === "duplicate",
        outcome: "checkout-started",
        id: reservation.id,
        idempotent: true,
      };
    }
    await withCommercialAdmin(database, actor, true, async ({ tx, workspaceId }) => {
      if (snapshot.state === "expired")
        await expireStripeCheckout(tx, { workspaceId, id: reservation.id, now: now() });
      else if (snapshot.state === "open")
        await touchStripeCheckoutSync(tx, { workspaceId, id: reservation.id, now: now() });
    });
    return {
      ok: true,
      outcome: "checkout-started",
      id: reservation.id,
      idempotent: snapshot.redirectUrl === null,
      ...(snapshot.redirectUrl ? { redirectUrl: snapshot.redirectUrl } : {}),
    };
  }

  async function stripeCheckout(
    actor: AuthenticatedActor,
    adapter: StripeCheckoutAdapter,
    command: CheckoutCommand,
  ): Promise<CommercialActionResult> {
    if (command.action === "simulate") throw new Error("Checkout unavailable");
    if (command.action === "acknowledge")
      return withCommercialAdmin(database, actor, true, ({ tx, workspaceId, adminId }) =>
        acknowledgeCheckoutException(tx, workspaceId, adminId, now(), command.exceptionId),
      );
    const reservation = await withCommercialAdmin(
      database,
      actor,
      true,
      async ({ tx, workspaceId, adminId }) =>
        command.action === "start"
          ? reserveStripeCheckout(
              tx,
              { workspaceId, adminId, account: adapter.account, now: now() },
              command,
            )
          : loadStripeResumeTarget(tx, { workspaceId, now: now() }, command.sessionId),
    );
    return finishStripeReservation(actor, adapter, reservation);
  }

  return {
    async checkout(
      actor: AuthenticatedActor,
      raw: CheckoutCommand,
    ): Promise<CommercialActionResult> {
      const command = checkoutCommand.parse(raw);
      const billing = billingRuntime(runtimeEnv, options.stripe);
      if (billing.mode === "disabled") throw new Error("Checkout unavailable");
      if (billing.mode === "stripe_test")
        return withStripeExpirySweep(actor, () => stripeCheckout(actor, billing.adapter, command));
      return withCommercialAdmin(
        database,
        actor,
        true,
        async ({ tx, workspaceId, firm, adminId }) => {
          if (!(await checkoutInstalled(tx))) throw new Error("Checkout unavailable");
          return applyCheckout(
            { tx, workspaceId, account: `mock-${firm}`, adapter: billing.adapter, now: now() },
            adminId,
            command,
          );
        },
      );
    },
    async status(actor: AuthenticatedActor): Promise<CommercialStatus> {
      const billing = billingRuntime(runtimeEnv, options.stripe);
      return withCommercialAdmin(database, actor, false, async ({ tx, workspaceId, adminId }) => {
        const current = now();
        const month = hongKongMonthWindow(current);
        const subscriptionRow = await readSubscription(tx, workspaceId);
        const subscription = subscriptionRow ? mapSubscription(subscriptionRow) : null;
        const usage = await readUsage(tx, month);
        const entitlement = assessEntitlements({ subscription, usage, now: current });
        const costEstimate = estimateInfrastructureCost(usage);
        const margin = estimateMargin(
          subscription?.monthlyPriceCents ?? null,
          costEstimate.totalCents,
        );
        const invoiceRows = await tx<InvoiceRow[]>`
          select i.id,i.invoice_number,i.plan_key,i.currency,i.amount_cents,i.description,
            to_char(i.due_date,'YYYY-MM-DD') due_date,
            to_char(i.period_start,'YYYY-MM-DD') period_start,
            to_char(i.period_end,'YYYY-MM-DD') period_end,
            i.voided_at,i.void_reason,i.created_by,u.name creator_name,i.created_at
          from commercial_invoices i join users u on u.id=i.created_by
          where i.workspace_id=${workspaceId}
          order by i.created_at desc,i.id desc limit 100
        `;
        const invoiceIds = invoiceRows.map((row) => row.id);
        const checkout = await readCheckout(tx, workspaceId, invoiceIds, billing.mode, current);
        // Added up: an invoice reopened by a refund can have settled more than once.
        const settled = new Map<string, number>();
        const providerTestSettled = new Map<string, number>();
        for (const session of checkout?.sessions ?? []) {
          if (session.status !== "settled") continue;
          const totals = session.provider === "stripe" ? providerTestSettled : settled;
          totals.set(session.invoiceId, (totals.get(session.invoiceId) ?? 0) + session.amountCents);
        }
        // Refunds and chargebacks, capped per session at what it settled.
        const reversedSettled = new Map<string, number>();
        for (const session of checkout?.sessions ?? []) {
          if (session.status !== "settled" || session.reversedCents <= 0) continue;
          reversedSettled.set(
            session.invoiceId,
            (reversedSettled.get(session.invoiceId) ?? 0) +
              Math.min(session.reversedCents, session.amountCents),
          );
        }
        const paymentRows = invoiceIds.length
          ? await tx<PaymentRow[]>`
              select p.id,p.invoice_id,p.amount_cents,p.method,p.reference,
                to_char(p.received_on,'YYYY-MM-DD') received_on,p.status,
                p.submitted_by,su.name submitter_name,p.submitted_at,
                p.reviewed_by,ru.name reviewer_name,p.reviewed_at,p.review_reason
              from commercial_payment_records p
              join users su on su.id=p.submitted_by
              left join users ru on ru.id=p.reviewed_by
              where p.workspace_id=${workspaceId} and p.invoice_id=any(${invoiceIds}::uuid[])
              order by p.submitted_at desc,p.id desc
            `
          : [];
        const creditRows = invoiceIds.length
          ? await tx<CreditRow[]>`
              select c.id,c.invoice_id,c.amount_cents,c.reason,c.issued_by,u.name issuer_name,c.created_at
              from commercial_credit_notes c join users u on u.id=c.issued_by
              where c.workspace_id=${workspaceId} and c.invoice_id=any(${invoiceIds}::uuid[])
              order by c.created_at desc,c.id desc
            `
          : [];
        const paymentsByInvoice = new Map<string, CommercialPaymentView[]>();
        for (const row of paymentRows) {
          const view = paymentView(row, adminId);
          paymentsByInvoice.set(row.invoice_id, [
            ...(paymentsByInvoice.get(row.invoice_id) ?? []),
            view,
          ]);
        }
        const creditsByInvoice = new Map<string, CommercialCreditView[]>();
        for (const row of creditRows) {
          const view = mapCredit(row);
          creditsByInvoice.set(row.invoice_id, [
            ...(creditsByInvoice.get(row.invoice_id) ?? []),
            view,
          ]);
        }
        const today = hongKongDate(current);
        const invoices: CommercialInvoiceView[] = invoiceRows.map((row) => {
          const payments = paymentsByInvoice.get(row.id) ?? [];
          const credits = creditsByInvoice.get(row.id) ?? [];
          const voidedAt = iso(row.voided_at);
          const summary = summarizeInvoice(
            { amountCents: num(row.amount_cents), dueDate: row.due_date, voidedAt },
            payments.map((payment) => ({
              amountCents: payment.amountCents,
              status: payment.status,
            })),
            credits.map((credit) => ({ amountCents: credit.amountCents })),
            today,
            settled.get(row.id) ?? 0,
            providerTestSettled.get(row.id) ?? 0,
            reversedSettled.get(row.id) ?? 0,
          );
          return {
            id: row.id,
            invoiceNumber: row.invoice_number,
            planKey: row.plan_key,
            currency: row.currency,
            amountCents: num(row.amount_cents),
            description: row.description,
            dueDate: row.due_date,
            periodStart: row.period_start,
            periodEnd: row.period_end,
            voidedAt,
            voidReason: row.void_reason,
            createdBy: row.creator_name,
            createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
            summary,
            payments,
            credits,
          };
        });
        const snapshotRows = await tx<SnapshotRow[]>`
          select s.id,to_char(s.period_start,'YYYY-MM-DD') period_start,
            to_char(s.period_end,'YYYY-MM-DD') period_end,s.plan_key,s.subscription_status,
            s.active_companies,s.active_staff,s.storage_bytes::text,s.documents_scanned,s.outbound_messages,
            s.cost_model_version,s.cost_estimate_cents,s.revenue_estimate_cents,s.gross_margin_cents,
            s.recorded_by,u.name recorder_name,s.observed_at
          from commercial_usage_snapshots s join users u on u.id=s.recorded_by
          where s.workspace_id=${workspaceId}
          order by s.period_start desc limit 12
        `;
        const subscriptionEvents = await tx<
          {
            seq: string;
            event_type: string;
            actor_name: string;
            reason: string;
            before_state: Partial<SubscriptionSnapshotView>;
            after_state: SubscriptionSnapshotView;
            created_at: Date | string;
          }[]
        >`
          select e.seq::text,e.event_type,u.name actor_name,e.reason,e.before_state,e.after_state,e.created_at
          from commercial_subscription_events e join users u on u.id=e.actor_user_id
          where e.workspace_id=${workspaceId} order by e.seq desc limit 30
        `;
        const collectionEvents = await tx<
          {
            seq: string;
            event_type: string;
            invoice_number: string;
            actor_name: string;
            metadata: CollectionMetadata;
            created_at: Date | string;
          }[]
        >`
          select e.seq::text,e.event_type,i.invoice_number,u.name actor_name,e.metadata,e.created_at
          from commercial_collection_events e
          join commercial_invoices i on i.id=e.invoice_id
          join users u on u.id=e.actor_user_id
          where e.workspace_id=${workspaceId} order by e.seq desc limit 50
        `;
        return {
          checkout,
          subscription,
          entitlement,
          usage: {
            ...usage,
            periodStart: month.periodStart,
            periodEnd: month.periodEnd,
            costEstimate,
            costEstimateCents: costEstimate.totalCents,
            revenueEstimateCents: margin.revenueCents,
            grossMarginCents: margin.grossMarginCents,
            marginBps: margin.marginBps,
          },
          invoices,
          snapshots: snapshotRows.map(mapSnapshot),
          subscriptionEvents: subscriptionEvents.map((row) => ({
            seq: row.seq,
            eventType: row.event_type,
            actor: row.actor_name,
            reason: row.reason,
            before: row.before_state,
            after: row.after_state,
            createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
          })),
          collectionEvents: collectionEvents.map((row) => ({
            seq: row.seq,
            eventType: row.event_type,
            invoiceNumber: row.invoice_number,
            actor: row.actor_name,
            metadata: row.metadata,
            createdAt: iso(row.created_at) ?? new Date(0).toISOString(),
          })),
          plans: PLAN_CATALOG,
          costModel: COST_MODEL,
        };
      });
    },

    async applySubscription(
      actor: AuthenticatedActor,
      raw: SubscriptionCommand,
    ): Promise<CommercialActionResult> {
      const command = subscriptionCommand.parse(raw);
      return withCommercialAdmin(database, actor, true, async ({ tx, workspaceId, adminId }) => {
        const current = now();
        if (command.action === "initialize") {
          const existing = await readSubscription(tx, workspaceId, true);
          if (existing) throw new Error("Subscription already exists");
          const trialEndsAt =
            command.status === "trial" && command.trialDays != null
              ? new Date(current.getTime() + command.trialDays * 86_400_000).toISOString()
              : null;
          const [row] = await tx<SubscriptionRow[]>`
            insert into commercial_subscriptions(
              workspace_id,plan_key,status,currency,monthly_price_cents,trial_ends_at,grace_ends_at
            ) values(
              ${workspaceId},${command.planKey},${command.status},${ALLOWED_CURRENCY},
              ${command.monthlyPriceCents ?? null},${trialEndsAt},null
            ) returning *
          `;
          await insertSubscriptionEvent(
            tx,
            workspaceId,
            row,
            "initialized",
            adminId,
            command.reason,
            {},
          );
          return { ok: true, outcome: "subscription-initialized", id: row.id };
        }
        const row = await readSubscription(tx, workspaceId, true);
        if (!row) return { ok: false, outcome: "not-found" };
        if (row.revision !== command.expectedRevision)
          throw new Error("Commercial revision changed");
        const before = subscriptionSnapshot(row);
        let next = { ...mapSubscription(row) };
        let eventType: string;
        if (command.action === "change-plan") {
          next = { ...next, planKey: command.planKey };
          eventType = "plan-changed";
        } else if (command.action === "change-status") {
          const termEnd = (days: number | null | undefined) =>
            days == null ? null : new Date(current.getTime() + days * 86_400_000).toISOString();
          next = {
            ...next,
            status: command.status,
            trialEndsAt: command.status === "trial" ? termEnd(command.termDays) : null,
            graceEndsAt: command.status === "grace" ? termEnd(command.termDays) : null,
          };
          eventType = "status-changed";
        } else if (command.action === "override-limits") {
          const overrides = { ...next.overrides } as SubscriptionOverrides;
          for (const dimension of DIMENSION_KEYS) {
            if (Object.prototype.hasOwnProperty.call(command.overrides, dimension)) {
              const value = command.overrides[dimension];
              if (value !== undefined) overrides[dimension] = value as never;
            }
          }
          next = { ...next, overrides };
          eventType = "limits-overridden";
        } else {
          next = { ...next, monthlyPriceCents: command.monthlyPriceCents };
          eventType = "price-updated";
        }
        const [updated] = await tx<SubscriptionRow[]>`
          update commercial_subscriptions set
            plan_key=${next.planKey},status=${next.status},currency=${next.currency},
            monthly_price_cents=${next.monthlyPriceCents},trial_ends_at=${next.trialEndsAt},
            grace_ends_at=${next.graceEndsAt},
            active_companies_limit=${next.overrides.activeCompanies},
            staff_seats_limit=${next.overrides.staffSeats},
            storage_bytes_limit=${next.overrides.storageBytes},
            monthly_scans_limit=${next.overrides.monthlyScans},
            monthly_outbound_limit=${next.overrides.monthlyOutboundMessages},
            revision=revision+1,updated_at=clock_timestamp()
          where id=${row.id} and workspace_id=${workspaceId} and revision=${command.expectedRevision}
          returning *
        `;
        if (!updated) throw new Error("Commercial revision changed");
        await insertSubscriptionEvent(
          tx,
          workspaceId,
          updated,
          eventType,
          adminId,
          command.reason,
          before,
        );
        return { ok: true, outcome: "subscription-updated", id: updated.id };
      });
    },

    async applyCollection(
      actor: AuthenticatedActor,
      raw: CollectionCommand,
    ): Promise<CommercialActionResult> {
      const command = collectionCommand.parse(raw);
      return withStripeExpirySweep(actor, () =>
        withCommercialAdmin(database, actor, true, async ({ tx, workspaceId, adminId }) => {
          const current = now();
          const today = hongKongDate(current);
          if (command.action === "create-invoice") {
            const [existing] = await tx<{ id: string; invoice_number: string }[]>`
            select id,invoice_number from commercial_invoices where workspace_id=${workspaceId} and idempotency_key=${command.idempotencyKey}
          `;
            if (existing)
              return { ok: true, outcome: "invoice-created", id: existing.id, idempotent: true };
            const subscription = await readSubscription(tx, workspaceId);
            if (!subscription) throw new Error("Subscription required");
            const number = invoiceNumber(current);
            const [row] = await tx<{ id: string }[]>`
            insert into commercial_invoices(
              workspace_id,idempotency_key,invoice_number,plan_key,currency,amount_cents,
              description,due_date,period_start,period_end,created_by
            ) values(
              ${workspaceId},${command.idempotencyKey},${number},${subscription.plan_key},
              ${subscription.currency},${command.amountCents},${command.description},
              ${command.dueDate},${command.periodStart ?? null},${command.periodEnd ?? null},${adminId}
            ) returning id
          `;
            await insertCollectionEvent(tx, workspaceId, row.id, "invoice-created", adminId, {
              invoiceNumber: number,
              amountCents: command.amountCents,
            });
            return { ok: true, outcome: "invoice-created", id: row.id, idempotent: false };
          }
          if (command.action === "review-payment") {
            const [payment] = await tx<
              {
                id: string;
                invoice_id: string;
                amount_cents: string;
                method: PaymentMethod;
                reference: string;
                status: PaymentStatus;
                submitted_by: string;
                voided_at: Date | string | null;
              }[]
            >`
            select p.id,p.invoice_id,p.amount_cents,p.method,p.reference,p.status,p.submitted_by,i.voided_at
            from commercial_payment_records p join commercial_invoices i on i.id=p.invoice_id
            where p.id=${command.paymentId} and p.workspace_id=${workspaceId} and i.workspace_id=p.workspace_id
            for update of p,i
          `;
            if (!payment) return { ok: false, outcome: "not-found" };
            if (payment.status !== "pending") throw new Error("Payment already reviewed");
            if (payment.submitted_by === adminId)
              throw new Error("A different Admin must review the payment");
            if (command.decision === "approved") {
              if (payment.voided_at !== null) throw new Error("Invoice is void");
              const [invoice] = await tx<
                { amount_cents: string; due_date: string; voided_at: Date | string | null }[]
              >`
              select amount_cents,to_char(due_date,'YYYY-MM-DD') due_date,voided_at
              from commercial_invoices where id=${payment.invoice_id} and workspace_id=${workspaceId}
            `;
              const ledger = await readInvoiceLedger(tx, workspaceId, payment.invoice_id);
              const summary = summarizeInvoice(
                {
                  amountCents: num(invoice.amount_cents),
                  dueDate: invoice.due_date,
                  voidedAt: iso(invoice.voided_at),
                },
                ledger.payments,
                ledger.credits,
                today,
                ledger.simulatedCents,
                ledger.providerTestCents,
                ledger.reversedCents,
              );
              if (num(payment.amount_cents) > summary.outstandingCents)
                throw new Error("Payment exceeds available invoice balance");
            }
            await tx`
            update commercial_payment_records set
              status=${command.decision},reviewed_by=${adminId},reviewed_at=clock_timestamp(),review_reason=${command.reason}
            where id=${payment.id} and status='pending'
          `;
            await insertCollectionEvent(
              tx,
              workspaceId,
              payment.invoice_id,
              command.decision === "approved" ? "payment-approved" : "payment-rejected",
              adminId,
              {
                amountCents: num(payment.amount_cents),
                reference: payment.reference,
                reason: command.reason,
              },
              payment.id,
            );
            return { ok: true, outcome: "payment-reviewed", id: payment.id };
          }
          if (command.action === "void-invoice") {
            const [invoice] = await tx<{ id: string; voided_at: Date | string | null }[]>`
            select i.id,i.voided_at
            from commercial_invoices i where i.id=${command.invoiceId} and i.workspace_id=${workspaceId}
            for update of i
          `;
            if (!invoice) return { ok: false, outcome: "not-found" };
            if (invoice.voided_at !== null)
              return { ok: true, outcome: "invoice-voided", id: invoice.id, idempotent: true };
            const ledger = await readInvoiceLedger(tx, workspaceId, invoice.id);
            if (
              ledger.simulatedCents ||
              ledger.providerTestCents ||
              ledger.credits.length ||
              ledger.payments.some((item) => item.status !== "rejected")
            )
              throw new Error("Invoice has active payments or credit notes");
            await tx`
            update commercial_invoices set voided_at=clock_timestamp(),voided_by=${adminId},void_reason=${command.reason}
            where id=${invoice.id}
          `;
            await supersedeCheckout(tx, workspaceId, invoice.id, current);
            await insertCollectionEvent(tx, workspaceId, invoice.id, "invoice-voided", adminId, {
              reason: command.reason,
            });
            return { ok: true, outcome: "invoice-voided", id: invoice.id };
          }
          if (command.action === "issue-credit") {
            const [existing] = await tx<{ id: string }[]>`
            select id from commercial_credit_notes where workspace_id=${workspaceId} and idempotency_key=${command.idempotencyKey}
          `;
            if (existing)
              return { ok: true, outcome: "credit-note-issued", id: existing.id, idempotent: true };
            const [invoice] = await tx<
              {
                id: string;
                amount_cents: string;
                due_date: string;
                voided_at: Date | string | null;
              }[]
            >`
            select id,amount_cents,to_char(due_date,'YYYY-MM-DD') due_date,voided_at
            from commercial_invoices where id=${command.invoiceId} and workspace_id=${workspaceId}
            for update
          `;
            if (!invoice) return { ok: false, outcome: "not-found" };
            if (invoice.voided_at !== null) throw new Error("Invoice is void");
            const ledger = await readInvoiceLedger(tx, workspaceId, invoice.id);
            const summary = summarizeInvoice(
              { amountCents: num(invoice.amount_cents), dueDate: invoice.due_date, voidedAt: null },
              ledger.payments,
              ledger.credits,
              today,
              ledger.simulatedCents,
              ledger.providerTestCents,
              ledger.reversedCents,
            );
            if (command.amountCents > summary.availableToRecordCents)
              throw new Error("Credit exceeds available invoice balance");
            const [credit] = await tx<{ id: string }[]>`
            insert into commercial_credit_notes(
              workspace_id,invoice_id,idempotency_key,amount_cents,currency,reason,issued_by
            ) values(
              ${workspaceId},${invoice.id},${command.idempotencyKey},${command.amountCents},
              ${ALLOWED_CURRENCY},${command.reason},${adminId}
            ) returning id
          `;
            await supersedeCheckout(tx, workspaceId, invoice.id, current);
            await insertCollectionEvent(
              tx,
              workspaceId,
              invoice.id,
              "credit-note-issued",
              adminId,
              { amountCents: command.amountCents, reason: command.reason },
              null,
              credit.id,
            );
            return {
              ok: true,
              outcome: "credit-note-issued",
              id: credit.id,
              idempotent: false,
            };
          }
          if (command.action === "record-payment") {
            if (command.receivedOn > today)
              throw new Error("Received date cannot be in the future");
            const [existing] = await tx<{ id: string; invoice_id: string; amount_cents: string }[]>`
            select id,invoice_id,amount_cents from commercial_payment_records
            where workspace_id=${workspaceId} and method=${command.method} and reference=${command.reference}
          `;
            if (existing) {
              if (
                existing.invoice_id === command.invoiceId &&
                num(existing.amount_cents) === command.amountCents
              )
                return { ok: true, outcome: "payment-recorded", id: existing.id, idempotent: true };
              throw new Error("Payment reference already used");
            }
            const [invoice] = await tx<
              {
                id: string;
                amount_cents: string;
                due_date: string;
                voided_at: Date | string | null;
              }[]
            >`
            select id,amount_cents,to_char(due_date,'YYYY-MM-DD') due_date,voided_at
            from commercial_invoices where id=${command.invoiceId} and workspace_id=${workspaceId}
            for update
          `;
            if (!invoice) return { ok: false, outcome: "not-found" };
            const ledger = await readInvoiceLedger(tx, workspaceId, invoice.id);
            const summary = summarizeInvoice(
              {
                amountCents: num(invoice.amount_cents),
                dueDate: invoice.due_date,
                voidedAt: iso(invoice.voided_at),
              },
              ledger.payments,
              ledger.credits,
              today,
              ledger.simulatedCents,
              ledger.providerTestCents,
              ledger.reversedCents,
            );
            if (invoice.voided_at !== null) throw new Error("Invoice is void");
            if (command.amountCents > summary.availableToRecordCents)
              throw new Error("Payment exceeds available invoice balance");
            const [payment] = await tx<{ id: string }[]>`
            insert into commercial_payment_records(
              workspace_id,invoice_id,amount_cents,currency,method,reference,received_on,submitted_by
            ) values(
              ${workspaceId},${invoice.id},${command.amountCents},${ALLOWED_CURRENCY},
              ${command.method},${command.reference},${command.receivedOn},${adminId}
            ) returning id
          `;
            await supersedeCheckout(tx, workspaceId, invoice.id, current);
            await insertCollectionEvent(
              tx,
              workspaceId,
              invoice.id,
              "payment-recorded",
              adminId,
              {
                amountCents: command.amountCents,
                method: command.method,
                reference: command.reference,
              },
              payment.id,
            );
            return { ok: true, outcome: "payment-recorded", id: payment.id, idempotent: false };
          }
          throw new Error("Unsupported collection command");
        }),
      );
    },

    /** Retries provider expiry for superseded Stripe sessions (M6). */
    async expireSupersededCheckouts(actor: AuthenticatedActor) {
      const billing = billingRuntime(runtimeEnv, options.stripe);
      if (billing.mode !== "stripe_test") return { expired: 0, failed: 0 };
      return expireSupersededStripeSessions(actor, billing.adapter);
    },

    async recordUsageSnapshot(actor: AuthenticatedActor): Promise<CommercialActionResult> {
      return withCommercialAdmin(database, actor, true, async ({ tx, workspaceId, adminId }) => {
        const current = now();
        const month = hongKongMonthWindow(current);
        const subscription = await readSubscription(tx, workspaceId, true);
        if (!subscription) return { ok: false, outcome: "not-found" };
        const [existing] = await tx<{ id: string }[]>`
          select id from commercial_usage_snapshots
          where workspace_id=${workspaceId} and period_start=${month.periodStart}
        `;
        if (existing)
          return { ok: true, outcome: "snapshot-recorded", id: existing.id, idempotent: true };
        const usage = await readUsage(tx, month);
        const cost = estimateInfrastructureCost(usage);
        const margin = estimateMargin(
          mapSubscription(subscription).monthlyPriceCents,
          cost.totalCents,
        );
        const [row] = await tx<{ id: string }[]>`
          insert into commercial_usage_snapshots(
            workspace_id,period_start,period_end,plan_key,subscription_status,currency,
            active_companies,active_staff,storage_bytes,documents_scanned,outbound_messages,
            cost_model_version,cost_estimate_cents,revenue_estimate_cents,gross_margin_cents,recorded_by
          ) values(
            ${workspaceId},${month.periodStart},${month.periodEnd},${subscription.plan_key},
            ${subscription.status},${ALLOWED_CURRENCY},${usage.activeCompanies},${usage.activeStaff},
            ${usage.storageBytes},${usage.documentsScanned},${usage.outboundMessages},
            ${cost.modelVersion},${cost.totalCents},${margin.revenueCents},${margin.grossMarginCents},${adminId}
          ) returning id
        `;
        return { ok: true, outcome: "snapshot-recorded", id: row.id, idempotent: false };
      });
    },
  };
}
