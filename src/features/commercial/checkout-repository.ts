import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import type { CheckoutCommand } from "./commands";
import { summarizeInvoice, type PaymentStatus } from "./collections";
import { hongKongDate } from "./usage";
import type { CommercialActionResult } from "./repository";
import type {
  StripeFinancialEventKind,
  StripeSessionBinding,
  StripeVerifiedEvent,
} from "./provider-checkout";
import type {
  Disposition,
  MockEvent,
  SessionStatus,
  VerifiedEvent,
  mockCheckout,
} from "./mock-checkout";

const migration = "0096_mock_checkout.sql";
const providerMigration = "0097_provider_checkout.sql";
const followThroughMigration = "0100_checkout_expiry_and_reversals.sql";
const disputeOutcomeMigration = "0102_dispute_won_restores_balance.sql";
type Adapter = NonNullable<ReturnType<typeof mockCheckout>>;
export type CheckoutMode = "mock" | "stripe_test" | "disabled";
export type StripeFinancialEvent = Extract<StripeVerifiedEvent, { kind: StripeFinancialEventKind }>;
type StripeVerificationMethod = "provider_signature" | "provider_status_lookup";
type StripeContext = {
  tx: TransactionSql;
  workspaceId: string;
  account: string;
  now: Date;
};
type Context = {
  tx: TransactionSql;
  workspaceId: string;
  account: string;
  adapter: Adapter;
  now: Date;
};
type SessionRow = {
  id: string;
  invoice_id: string;
  invoice_number: string;
  provider_account: string;
  amount_cents: string;
  currency: "HKD";
  status: SessionStatus;
  provider: "mock" | "stripe";
  provider_mode: "mock" | "test";
  provider_session_id: string | null;
  provider_payment_id: string | null;
  provider_synced_at: Date | null;
  created_by: string;
  created_at: Date;
  expires_at: Date;
  closed_at: Date | null;
};
type Reason =
  | "workspace"
  | "account"
  | "session"
  | "invoice"
  | "amount"
  | "currency"
  | "chronology"
  | "stale"
  | "ordering"
  | "balance"
  | "failed"
  | "refund"
  | "chargeback"
  | "chargeback_won"
  | "conflict";
type Result = Exclude<Disposition, "duplicate">;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function checkoutInstalled(tx: TransactionSql) {
  const [row] = await tx`select 1 from schema_migrations where id=${migration}`;
  return Boolean(row);
}

export async function providerCheckoutInstalled(tx: TransactionSql) {
  const [row] =
    await tx`select 1 as installed from schema_migrations where id=${providerMigration}`;
  return Boolean(row);
}

/** Provider expiry tracking (M6) and refund/chargeback reversals (M7). */
export async function checkoutFollowThroughInstalled(tx: TransactionSql) {
  const [row] =
    await tx`select 1 as installed from schema_migrations where id=${followThroughMigration}`;
  return Boolean(row);
}

/** `restored_at` on reversals, and the receipt and exception values for a won dispute. */
async function disputeOutcomeInstalled(tx: TransactionSql) {
  const [row] =
    await tx`select 1 as installed from schema_migrations where id=${disputeOutcomeMigration}`;
  return Boolean(row);
}

/**
 * Belongs in every sum of reversals (alias `r`): the chargeback of a won dispute
 * no longer counts. Before 0102 there is no such column and nothing is restored.
 */
function reversalStillCounts(tx: TransactionSql, outcomesInstalled: boolean) {
  return outcomesInstalled ? tx`r.restored_at is null` : tx`true`;
}

/**
 * Records money a refund or chargeback took back from a settled checkout.
 *
 * Stripe's charge.refunded carries the cumulative amount_refunded, so one row
 * per provider object keeps the largest amount seen: a replay, or a second
 * partial refund reported as the new running total, never double counts.
 */
export async function recordCheckoutReversal(
  tx: TransactionSql,
  input: {
    workspaceId: string;
    sessionId: string;
    kind: "refund" | "chargeback";
    providerReference: string;
    amountCents: number;
    receiptId: string;
    now: Date;
  },
) {
  if (!Number.isSafeInteger(input.amountCents) || input.amountCents < 1)
    throw new Error("Reversal amount must be whole cents");
  if (!(await checkoutFollowThroughInstalled(tx))) return;
  await tx`
    insert into commercial_checkout_reversals(
      workspace_id,session_id,kind,provider_reference,reversed_cents,first_receipt_id,created_at,updated_at
    ) values(
      ${input.workspaceId},${input.sessionId},${input.kind},${input.providerReference},
      ${input.amountCents},${input.receiptId},${input.now},${input.now}
    )
    on conflict (workspace_id,session_id,kind,provider_reference) do update
      set reversed_cents=greatest(commercial_checkout_reversals.reversed_cents,excluded.reversed_cents),
        updated_at=case when excluded.reversed_cents>commercial_checkout_reversals.reversed_cents
          then excluded.updated_at else commercial_checkout_reversals.updated_at end`;
}

/**
 * Undoes the chargeback of a dispute the firm won.
 *
 * Stripe does not order its events, so the win can arrive before
 * `charge.dispute.created`. The row is then inserted already restored, and the
 * upsert above leaves `restored_at` alone when the opening event turns up.
 */
async function restoreWonDispute(
  tx: TransactionSql,
  input: {
    workspaceId: string;
    sessionId: string;
    disputeId: string;
    amountCents: number;
    receiptId: string;
    now: Date;
  },
) {
  await tx`
    insert into commercial_checkout_reversals(
      workspace_id,session_id,kind,provider_reference,reversed_cents,first_receipt_id,
      created_at,updated_at,restored_at
    ) values(
      ${input.workspaceId},${input.sessionId},'chargeback',${input.disputeId},
      ${input.amountCents},${input.receiptId},${input.now},${input.now},${input.now}
    )
    on conflict (workspace_id,session_id,kind,provider_reference) do update
      set restored_at=excluded.restored_at,updated_at=excluded.updated_at
      where commercial_checkout_reversals.restored_at is null`;
}

// Retire the quote permanently, even if a later rejection restores the old
// balance. No action may turn a previously invalid checkout back into a payable one.
export async function supersedeCheckout(
  tx: TransactionSql,
  workspaceId: string,
  invoiceId: string,
  now: Date,
) {
  if (!(await checkoutInstalled(tx))) return;
  // A Stripe session retired here is still payable at Stripe until expired
  // there. Marked inside this transaction; the provider call runs after commit.
  if ((await providerCheckoutInstalled(tx)) && (await checkoutFollowThroughInstalled(tx)))
    await tx`update commercial_checkout_sessions set provider_expiry_state='pending',provider_expiry_error=null
      where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status='open'
        and provider='stripe' and provider_session_id is not null and expires_at>${now}`;
  await tx`update commercial_checkout_sessions set status=case when expires_at<=${now} then 'expired' else 'superseded' end,
      closed_at=${now}
    where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status in ('creating','open')`;
}

export type StripeExpiryTarget = {
  id: string;
  providerSessionId: string;
  binding: StripeSessionBinding;
};

/** Superseded Stripe sessions still to be expired at Stripe (new or previously failed). */
export async function listStripeExpiryTargets(
  tx: TransactionSql,
  workspaceId: string,
): Promise<StripeExpiryTarget[]> {
  if (!(await providerCheckoutInstalled(tx)) || !(await checkoutFollowThroughInstalled(tx)))
    return [];
  const rows = await tx<SessionRow[]>`
    select s.*,i.invoice_number from commercial_checkout_sessions s
    join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    where s.workspace_id=${workspaceId} and s.provider='stripe' and s.provider_mode='test'
      and s.provider_expiry_state in ('pending','failed') and s.provider_session_id is not null
    -- Never-attempted first, then the longest-waiting retry, so rows that fail
    -- every time rotate to the back instead of starving newer sessions.
    order by s.provider_expiry_attempted_at asc nulls first, s.closed_at nulls last, s.id
    limit 20`;
  return rows.map((row) => ({
    id: row.id,
    providerSessionId: row.provider_session_id!,
    binding: stripeBinding(row, workspaceId),
  }));
}

export async function recordStripeExpiryOutcome(
  tx: TransactionSql,
  input: {
    workspaceId: string;
    id: string;
    /** 'paid' is terminal: Stripe took the payment and it has been recorded for review. */
    outcome: "expired" | "failed" | "paid";
    error?: string | null;
    now: Date;
  },
) {
  const error =
    input.outcome === "failed" ? (input.error ?? "Stripe expiry failed").slice(0, 200) : null;
  await tx`
    update commercial_checkout_sessions
    set provider_expiry_state=${input.outcome},provider_expiry_error=${error},
      provider_expiry_attempted_at=${input.now},provider_synced_at=${input.now}
    where workspace_id=${input.workspaceId} and id=${input.id} and provider='stripe'
      and provider_expiry_state in ('pending','failed')`;
}

// The caller holds the verified workspace write lock, also used by manual collection commands.
export async function readInvoiceLedger(
  tx: TransactionSql,
  workspaceId: string,
  invoiceId: string,
) {
  const payments = await tx<{ amount_cents: string; status: PaymentStatus }[]>`
    select amount_cents,status from commercial_payment_records
    where workspace_id=${workspaceId} and invoice_id=${invoiceId}`;
  const credits = await tx<{ amount_cents: string }[]>`
    select amount_cents from commercial_credit_notes
    where workspace_id=${workspaceId} and invoice_id=${invoiceId}`;
  let simulatedCents = 0;
  let providerTestCents = 0;
  if (await checkoutInstalled(tx)) {
    if (await providerCheckoutInstalled(tx)) {
      const [settlement] = await tx<{ simulated_cents: string; provider_test_cents: string }[]>`
        select
          coalesce(sum(case when provider='mock' and provider_mode='mock' then amount_cents else 0 end),0)::text as simulated_cents,
          coalesce(sum(case when provider='stripe' and provider_mode='test' then amount_cents else 0 end),0)::text as provider_test_cents
        from commercial_checkout_sessions
        where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status='settled'`;
      simulatedCents = Number(settlement?.simulated_cents ?? 0);
      providerTestCents = Number(settlement?.provider_test_cents ?? 0);
    } else {
      const [settlement] = await tx<{ amount_cents: string }[]>`
        select coalesce(sum(amount_cents),0)::text as amount_cents from commercial_checkout_sessions
        where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status='settled'`;
      simulatedCents = Number(settlement?.amount_cents ?? 0);
    }
  }
  let reversedCents = 0;
  if ((await checkoutInstalled(tx)) && (await checkoutFollowThroughInstalled(tx))) {
    const outcomesInstalled = await disputeOutcomeInstalled(tx);
    const [reversal] = await tx<{ reversed_cents: string }[]>`
      select coalesce(sum(least(per_session.reversed, per_session.settled)),0)::text as reversed_cents
      from (
        select s.amount_cents as settled, sum(r.reversed_cents) as reversed
        from commercial_checkout_reversals r
        join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
        where r.workspace_id=${workspaceId} and s.invoice_id=${invoiceId} and s.status='settled'
          and ${reversalStillCounts(tx, outcomesInstalled)}
        group by s.id, s.amount_cents
      ) per_session`;
    reversedCents = Number(reversal?.reversed_cents ?? 0);
  }
  return {
    payments: payments.map((row) => ({
      amountCents: Number(row.amount_cents),
      status: row.status,
    })),
    credits: credits.map((row) => ({ amountCents: Number(row.amount_cents) })),
    simulatedCents,
    providerTestCents,
    reversedCents,
  };
}

async function lockedInvoice(
  { tx, workspaceId, now }: Pick<Context, "tx" | "workspaceId" | "now">,
  invoiceId: string,
) {
  const [row] = await tx<
    {
      invoice_number: string;
      amount_cents: string;
      due_date: string;
      voided_at: Date | null;
      currency: "HKD";
    }[]
  >`
    select invoice_number,amount_cents,to_char(due_date,'YYYY-MM-DD') due_date,voided_at,currency
    from commercial_invoices where workspace_id=${workspaceId} and id=${invoiceId} for update`;
  if (!row) throw new Error("Invoice unavailable");
  const ledger = await readInvoiceLedger(tx, workspaceId, invoiceId);
  const summary = summarizeInvoice(
    {
      amountCents: Number(row.amount_cents),
      dueDate: row.due_date,
      voidedAt: row.voided_at?.toISOString() ?? null,
    },
    ledger.payments,
    ledger.credits,
    hongKongDate(now),
    ledger.simulatedCents,
    ledger.providerTestCents,
    ledger.reversedCents,
  );
  return {
    number: row.invoice_number,
    currency: row.currency,
    payable: summary.pendingCents === 0 ? summary.availableToRecordCents : 0,
  };
}

async function sessionById({ tx, workspaceId }: Context, id: string) {
  const [session] = await tx<SessionRow[]>`
    select s.*,i.invoice_number from commercial_checkout_sessions s
    join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    where s.workspace_id=${workspaceId} and s.id=${id} for update of s`;
  return session;
}

async function start(
  ctx: Context,
  adminId: string,
  command: Extract<CheckoutCommand, { action: "start" }>,
): Promise<CommercialActionResult> {
  const { tx, workspaceId, account, adapter, now } = ctx;
  const [retry] =
    await tx`select id,invoice_id,amount_cents,created_by,provider_account from commercial_checkout_sessions
    where workspace_id=${workspaceId} and idempotency_key=${command.idempotencyKey}`;
  if (retry) {
    if (
      retry.invoice_id !== command.invoiceId ||
      Number(retry.amount_cents) !== command.expectedCents ||
      retry.created_by !== adminId ||
      retry.provider_account !== account
    )
      throw new Error("Conflicting checkout request");
    return { ok: true, id: retry.id, idempotent: true, outcome: "checkout-started" };
  }
  const invoice = await lockedInvoice(ctx, command.invoiceId);
  if (invoice.payable <= 0 || invoice.payable !== command.expectedCents)
    throw new Error("Invoice balance unavailable");
  await tx`update commercial_checkout_sessions set status=case when expires_at<=${now} then 'expired' else 'superseded' end,
      closed_at=${now}
    where workspace_id=${workspaceId} and invoice_id=${command.invoiceId} and status='open'
      and (expires_at<=${now} or amount_cents<>${invoice.payable})`;
  const [active] = await tx`select 1 from commercial_checkout_sessions
    where workspace_id=${workspaceId} and invoice_id=${command.invoiceId} and status='open'`;
  if (active) throw new Error("Checkout already open");
  const session = adapter.createCheckout({
    id: randomUUID(),
    account,
    now,
    invoiceNumber: invoice.number,
    currency: invoice.currency,
    amountCents: invoice.payable,
  });
  await tx`insert into commercial_checkout_sessions(id,workspace_id,invoice_id,provider_account,idempotency_key,
    amount_cents,currency,created_by,created_at,expires_at)
    values(${session.id},${workspaceId},${command.invoiceId},${account},${command.idempotencyKey},
      ${invoice.payable},${invoice.currency},${adminId},${now},${session.expiresAt})`;
  return { ok: true, id: session.id, idempotent: false, outcome: "checkout-started" };
}

async function assess(
  ctx: Context,
  input: VerifiedEvent,
  session: SessionRow | undefined,
): Promise<Reason | null> {
  const { event, signedAt } = input;
  if (event.workspaceId !== ctx.workspaceId) return "workspace";
  if (event.account !== ctx.account) return "account";
  if (!session) return "session";
  if (session.provider_account !== event.account) return "account";
  if (session.invoice_number !== event.invoiceNumber) return "invoice";
  if (session.currency !== event.currency) return "currency";
  if (Number(session.amount_cents) !== event.amountCents) return "amount";
  const when = Date.parse(event.occurredAt);
  if (when > signedAt || signedAt > ctx.now.getTime()) return "chronology";
  if (when < session.created_at.getTime() || ctx.now.getTime() - when > 300_000) return "stale";
  if (event.kind === "refund.succeeded" || event.kind === "chargeback") {
    if (session.status !== "settled" || !session.closed_at || when < session.closed_at.getTime())
      return "ordering";
    return event.kind === "chargeback" ? "chargeback" : "refund";
  }
  if (session.status === "expired" || session.expires_at <= ctx.now) return "stale";
  if (session.status === "superseded") return "balance";
  if (session.status !== "open") return "ordering";
  const invoice = await lockedInvoice(ctx, session.invoice_id);
  if (invoice.payable !== event.amountCents) return "balance";
  return event.kind === "payment.failed" ? "failed" : null;
}

// Only called after signature verification. Keep the first receipt, including a
// rejected one, authoritative even if the same event ID returns with new bytes.
export async function recordVerifiedCheckout(
  ctx: Context,
  input: VerifiedEvent,
  adminId: string | null,
): Promise<Disposition> {
  const { tx, workspaceId, now } = ctx;
  const { event, digest, signedAt } = input;
  const [prior] = await tx`select body_sha256,disposition from commercial_checkout_receipts
    where workspace_id=${workspaceId} and provider='mock' and event_id=${event.id}
    order by (body_sha256=${digest}) desc limit 1`;
  if (prior?.body_sha256 === digest)
    return prior.disposition === "conflict" ? "conflict" : "duplicate";
  const session =
    event.workspaceId === workspaceId && event.account === ctx.account
      ? await sessionById(ctx, event.sessionId)
      : undefined;
  const reason = prior ? "conflict" : await assess(ctx, input, session);
  const disposition: Result =
    reason === null
      ? "settled"
      : reason === "failed"
        ? "failed"
        : reason === "conflict"
          ? "conflict"
          : "review";
  const [receipt] =
    await tx`insert into commercial_checkout_receipts(workspace_id,event_id,event_kind,
    body_sha256,session_id,currency,amount_cents,occurred_at,signed_at,received_at,simulated_by,disposition)
    values(${workspaceId},${event.id},${event.kind},${digest},${session?.id ?? null},${event.currency},
      ${event.amountCents},${event.occurredAt},${new Date(signedAt)},${now},${adminId},${disposition}) returning id`;
  if (disposition === "settled" || disposition === "failed") {
    const [updated] =
      await tx`update commercial_checkout_sessions set status=${disposition},closed_at=${event.occurredAt}
      where workspace_id=${workspaceId} and id=${event.sessionId} and status='open' returning id`;
    if (!updated) throw new Error("Checkout state changed");
  }
  if (session && (reason === "refund" || reason === "chargeback"))
    await recordCheckoutReversal(tx, {
      workspaceId,
      sessionId: session.id,
      kind: reason,
      providerReference: event.id,
      amountCents: event.amountCents,
      receiptId: receipt.id,
      now,
    });
  if (reason)
    await tx`insert into commercial_checkout_exceptions(workspace_id,receipt_id,reason)
    values(${workspaceId},${receipt.id},${reason})`;
  return disposition;
}

export async function acknowledgeCheckoutException(
  tx: TransactionSql,
  workspaceId: string,
  adminId: string,
  now: Date,
  exceptionId: string,
): Promise<CommercialActionResult> {
  const [ack] =
    await tx`update commercial_checkout_exceptions set acknowledged_at=${now},acknowledged_by=${adminId}
    where id=${exceptionId} and workspace_id=${workspaceId} and acknowledged_at is null returning id`;
  return ack
    ? { ok: true, id: ack.id, outcome: "exception-acknowledged" }
    : { ok: false, outcome: "unchanged" };
}

export type StripeCheckoutReservation =
  | {
      kind: "create";
      id: string;
      invoiceNumber: string;
      binding: StripeSessionBinding;
    }
  | {
      kind: "retrieve";
      id: string;
      providerSessionId: string;
      binding: StripeSessionBinding;
    }
  | { kind: "closed"; id: string; status: SessionStatus };

function stripeBinding(row: SessionRow, workspaceId: string) {
  return {
    sessionId: row.id,
    workspaceId,
    invoiceId: row.invoice_id,
    amountCents: Number(row.amount_cents),
    account: row.provider_account,
  };
}

async function stripeSessionById(
  tx: TransactionSql,
  workspaceId: string,
  sessionId: string,
): Promise<SessionRow | undefined> {
  const [row] = await tx<SessionRow[]>`
    select s.*,i.invoice_number from commercial_checkout_sessions s
    join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    where s.workspace_id=${workspaceId} and s.id=${sessionId} and s.provider='stripe' and s.provider_mode='test'
    for update of s`;
  return row ?? undefined;
}

export async function reserveStripeCheckout(
  tx: TransactionSql,
  input: { workspaceId: string; adminId: string; account: string; now: Date },
  command: Extract<CheckoutCommand, { action: "start" }>,
): Promise<StripeCheckoutReservation> {
  if (!(await providerCheckoutInstalled(tx))) throw new Error("Stripe checkout unavailable");
  const { workspaceId, adminId, account, now } = input;
  const [retry] = await tx<SessionRow[]>`
    select s.*,i.invoice_number from commercial_checkout_sessions s
    join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    where s.workspace_id=${workspaceId} and s.idempotency_key=${command.idempotencyKey}
    for update of s`;
  if (retry) {
    if (
      retry.invoice_id !== command.invoiceId ||
      Number(retry.amount_cents) !== command.expectedCents ||
      retry.created_by !== adminId ||
      retry.provider !== "stripe" ||
      retry.provider_mode !== "test" ||
      retry.provider_account !== account
    )
      throw new Error("Conflicting checkout request");
    const binding = stripeBinding(retry, workspaceId);
    if (retry.status === "creating") {
      if (retry.expires_at.getTime() <= now.getTime()) {
        await tx`update commercial_checkout_sessions set status='superseded',closed_at=${now}
          where workspace_id=${workspaceId} and id=${retry.id} and status='creating'`;
        return { kind: "closed", id: retry.id, status: "superseded" };
      }
      return {
        kind: "create",
        id: retry.id,
        invoiceNumber: retry.invoice_number,
        binding,
      };
    }
    if (retry.status === "open" && retry.provider_session_id)
      return {
        kind: "retrieve",
        id: retry.id,
        providerSessionId: retry.provider_session_id,
        binding,
      };
    return { kind: "closed", id: retry.id, status: retry.status };
  }
  const invoice = await lockedInvoice({ tx, workspaceId, now }, command.invoiceId);
  if (invoice.payable <= 0 || invoice.payable !== command.expectedCents)
    throw new Error("Invoice balance unavailable");
  if (await checkoutFollowThroughInstalled(tx))
    await tx`
      update commercial_checkout_sessions set provider_expiry_state='pending',provider_expiry_error=null
      where workspace_id=${workspaceId} and invoice_id=${command.invoiceId}
        and status='open' and provider='stripe' and provider_session_id is not null
        and expires_at>${now} and amount_cents<>${invoice.payable}`;
  await tx`
    update commercial_checkout_sessions
    set status=case when expires_at<=${now} then 'expired' else 'superseded' end, closed_at=${now}
    where workspace_id=${workspaceId} and invoice_id=${command.invoiceId}
      and status in ('creating','open') and (expires_at<=${now} or amount_cents<>${invoice.payable})`;
  const [active] = await tx`
    select id from commercial_checkout_sessions
    where workspace_id=${workspaceId} and invoice_id=${command.invoiceId} and status in ('creating','open')`;
  if (active) throw new Error("Checkout already open");
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + 30 * 60_000);
  await tx`
    insert into commercial_checkout_sessions(
      id,workspace_id,invoice_id,provider,provider_mode,provider_account,idempotency_key,
      amount_cents,currency,status,created_by,created_at,expires_at
    ) values(
      ${id},${workspaceId},${command.invoiceId},'stripe','test',${account},${command.idempotencyKey},
      ${invoice.payable},${invoice.currency},'creating',${adminId},${now},${expiresAt}
    )`;
  return {
    kind: "create",
    id,
    invoiceNumber: invoice.number,
    binding: {
      sessionId: id,
      workspaceId,
      invoiceId: command.invoiceId,
      amountCents: invoice.payable,
      account,
    },
  };
}

export async function loadStripeResumeTarget(
  tx: TransactionSql,
  input: { workspaceId: string; now: Date },
  sessionId: string,
): Promise<StripeCheckoutReservation> {
  if (!(await providerCheckoutInstalled(tx))) throw new Error("Stripe checkout unavailable");
  const row = await stripeSessionById(tx, input.workspaceId, sessionId);
  if (!row) throw new Error("Checkout unavailable");
  const binding = stripeBinding(row, input.workspaceId);
  if (row.status === "creating") {
    if (row.expires_at.getTime() <= input.now.getTime()) {
      await tx`update commercial_checkout_sessions set status='superseded',closed_at=${input.now}
        where workspace_id=${input.workspaceId} and id=${row.id} and status='creating'`;
      return { kind: "closed", id: row.id, status: "superseded" };
    }
    return { kind: "create", id: row.id, invoiceNumber: row.invoice_number, binding };
  }
  if (row.status === "open" && row.provider_session_id)
    return {
      kind: "retrieve",
      id: row.id,
      providerSessionId: row.provider_session_id,
      binding,
    };
  return { kind: "closed", id: row.id, status: row.status };
}

export async function activateStripeCheckout(
  tx: TransactionSql,
  input: {
    workspaceId: string;
    id: string;
    providerSessionId: string;
    expiresAt: Date;
    now: Date;
  },
) {
  const [updated] = await tx<{ id: string; status: SessionStatus }[]>`
    update commercial_checkout_sessions
    set status='open',provider_session_id=${input.providerSessionId},
      expires_at=${input.expiresAt},provider_synced_at=${input.now}
    where workspace_id=${input.workspaceId} and id=${input.id}
      and provider='stripe' and provider_mode='test' and status='creating'
    returning id,status`;
  if (updated) return updated;
  const [existing] = await tx<
    { id: string; status: SessionStatus; provider_session_id: string | null }[]
  >`
    select id,status,provider_session_id from commercial_checkout_sessions
    where workspace_id=${input.workspaceId} and id=${input.id} and provider='stripe' and provider_mode='test'`;
  if (
    existing &&
    existing.provider_session_id === input.providerSessionId &&
    (existing.status === "open" || existing.status === "settled" || existing.status === "failed")
  )
    return { id: existing.id, status: existing.status };
  throw new Error("Stripe checkout reservation changed");
}

export async function expireStripeCheckout(
  tx: TransactionSql,
  input: { workspaceId: string; id: string; now: Date },
) {
  await tx`
    update commercial_checkout_sessions
    set status='expired',closed_at=${input.now},provider_synced_at=${input.now}
    where workspace_id=${input.workspaceId} and id=${input.id}
      and provider='stripe' and provider_mode='test' and status='open'`;
}

export async function touchStripeCheckoutSync(
  tx: TransactionSql,
  input: { workspaceId: string; id: string; now: Date },
) {
  await tx`
    update commercial_checkout_sessions set provider_synced_at=${input.now}
    where workspace_id=${input.workspaceId} and id=${input.id}
      and provider='stripe' and provider_mode='test'`;
}

async function resolveStripeSession(
  tx: TransactionSql,
  workspaceId: string,
  event: StripeFinancialEvent,
): Promise<SessionRow | undefined> {
  if (event.internalSessionId && uuidPattern.test(event.internalSessionId)) {
    const [row] = await tx<SessionRow[]>`
      select s.*,i.invoice_number from commercial_checkout_sessions s
      join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
      where s.workspace_id=${workspaceId} and s.id=${event.internalSessionId}
        and s.provider='stripe' and s.provider_mode='test'
      for update of s`;
    if (row) return row;
  }
  if (event.providerPaymentId) {
    const [row] = await tx<SessionRow[]>`
      select s.*,i.invoice_number from commercial_checkout_sessions s
      join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
      where s.workspace_id=${workspaceId} and s.provider='stripe' and s.provider_mode='test'
        and s.provider_payment_id=${event.providerPaymentId}
      for update of s`;
    if (row) return row;
  }
  return undefined;
}

async function assessStripeEvent(
  ctx: StripeContext,
  event: StripeFinancialEvent,
  session: SessionRow | undefined,
): Promise<Reason | null> {
  const paymentEvent = event.kind === "payment.succeeded" || event.kind === "payment.failed";
  if (event.account !== ctx.account) return "account";
  if (paymentEvent) {
    if (event.workspaceId !== ctx.workspaceId) return "workspace";
  } else if (event.workspaceId !== null && event.workspaceId !== ctx.workspaceId)
    return "workspace";
  if (!session) return "session";
  if (
    event.providerSessionId &&
    session.provider_session_id &&
    event.providerSessionId !== session.provider_session_id
  )
    return "session";
  if (event.internalSessionId && event.internalSessionId !== session.id) return "session";
  if (
    event.providerPaymentId &&
    session.provider_payment_id &&
    event.providerPaymentId !== session.provider_payment_id
  )
    return "session";
  if (paymentEvent) {
    if (event.invoiceId !== session.invoice_id) return "invoice";
  } else if (event.invoiceId !== null && event.invoiceId !== session.invoice_id) return "invoice";
  if (event.currency !== session.currency) return "currency";
  const sessionAmount = Number(session.amount_cents);
  if (paymentEvent) {
    if (event.amountCents !== sessionAmount) return "amount";
  } else if (event.amountCents > sessionAmount) return "amount";
  const when = Date.parse(event.occurredAt);
  if (!Number.isFinite(when)) return "chronology";
  if (when > event.signedAt + 5000 || event.signedAt > ctx.now.getTime() + 5000)
    return "chronology";
  if (when < session.created_at.getTime() - 5000) return "chronology";
  if (
    event.kind === "refund.succeeded" ||
    event.kind === "chargeback" ||
    event.kind === "chargeback.won"
  ) {
    // Stripe event timestamps have one-second resolution and a reversal event
    // can be stamped just before the settlement event. Signed events still
    // have to match the settled session and payment reference exactly.
    const reversalClockSkewMs = 5000;
    if (
      session.status !== "settled" ||
      !session.closed_at ||
      when < session.closed_at.getTime() - reversalClockSkewMs
    )
      return "ordering";
    if (!session.provider_payment_id || event.providerPaymentId !== session.provider_payment_id)
      return "session";
    if (event.kind === "chargeback.won") return "chargeback_won";
    return event.kind === "chargeback" ? "chargeback" : "refund";
  }
  if (session.status === "superseded") return "balance";
  if (session.status === "expired") return "stale";
  if (session.status !== "creating" && session.status !== "open") return "ordering";
  const invoice = await lockedInvoice(
    { tx: ctx.tx, workspaceId: ctx.workspaceId, now: ctx.now },
    session.invoice_id,
  );
  if (invoice.payable !== event.amountCents) return "balance";
  return event.kind === "payment.failed" ? "failed" : null;
}

export async function recordVerifiedStripeEvent(
  ctx: StripeContext,
  event: StripeFinancialEvent,
  verificationMethod: StripeVerificationMethod,
): Promise<Disposition> {
  const { tx, workspaceId, now } = ctx;
  // Refused before anything is written. The webhook answers 503, so Stripe keeps
  // resending the win until the migration is there; acknowledging it would lose it.
  if (event.kind === "chargeback.won" && !(await disputeOutcomeInstalled(tx)))
    throw new Error("Dispute outcomes are not installed");
  const [prior] = await tx`select body_sha256,disposition from commercial_checkout_receipts
    where workspace_id=${workspaceId} and provider='stripe' and event_id=${event.eventId}
    order by (body_sha256=${event.digest}) desc limit 1`;
  if (prior?.body_sha256 === event.digest)
    return prior.disposition === "conflict" ? "conflict" : "duplicate";
  const session = await resolveStripeSession(tx, workspaceId, event);
  const reason = prior ? "conflict" : await assessStripeEvent(ctx, event, session);
  // Stripe leaves a hosted Checkout open when a card attempt is declined and
  // emits payment_intent.payment_failed before the buyer retries. Keep the
  // local reservation open in that case; only terminal async_payment_failed
  // or a failed lookup may close it. Other failed-event mismatches still need
  // review, so this exception applies only when the sole reason is "failed".
  const retryableDecline =
    event.eventType === "payment_intent.payment_failed" && reason === "failed";
  const disposition: Result =
    reason === null
      ? "settled"
      : reason === "failed"
        ? "failed"
        : reason === "conflict"
          ? "conflict"
          : "review";
  const [receipt] = await tx<{ id: string }[]>`
    insert into commercial_checkout_receipts(
      workspace_id,provider,provider_mode,verification_method,event_id,event_kind,body_sha256,session_id,
      currency,amount_cents,occurred_at,signed_at,received_at,simulated_by,disposition
    ) values(
      ${workspaceId},'stripe','test',${verificationMethod},${event.eventId},${event.kind},${event.digest},
      ${session?.id ?? null},${event.currency},${event.amountCents},${event.occurredAt},${new Date(event.signedAt)},
      ${now},null,${disposition}
    ) returning id`;
  if (session && (disposition === "settled" || (disposition === "failed" && !retryableDecline))) {
    const [updated] = await tx`
      update commercial_checkout_sessions set
        status=${disposition},
        provider_session_id=coalesce(provider_session_id,${event.providerSessionId}),
        provider_payment_id=coalesce(provider_payment_id,${event.providerPaymentId}),
        provider_synced_at=${now},
        closed_at=${event.occurredAt}
      where workspace_id=${workspaceId} and id=${session.id} and status in ('creating','open')
      returning id`;
    if (!updated) throw new Error("Checkout state changed");
  }
  // The review exception stays: a person still decides what the refund means.
  // The ledger, though, must stop reading the money as received.
  if (session && (reason === "refund" || reason === "chargeback"))
    await recordCheckoutReversal(tx, {
      workspaceId,
      sessionId: session.id,
      kind: reason,
      providerReference: event.providerObjectId ?? event.providerPaymentId ?? event.eventId,
      amountCents: event.amountCents,
      receiptId: receipt.id,
      now,
    });
  // Filed for review as well: the client may have paid again in the meantime.
  if (session && reason === "chargeback_won") {
    if (!event.providerObjectId) throw new Error("Won dispute has no reference");
    await restoreWonDispute(tx, {
      workspaceId,
      sessionId: session.id,
      disputeId: event.providerObjectId,
      amountCents: event.amountCents,
      receiptId: receipt.id,
      now,
    });
  }
  if (reason && !retryableDecline)
    await tx`insert into commercial_checkout_exceptions(workspace_id,receipt_id,reason)
      values(${workspaceId},${receipt.id},${reason})`;
  return disposition;
}

export async function applyCheckout(
  ctx: Context,
  adminId: string,
  command: CheckoutCommand,
): Promise<CommercialActionResult> {
  const { tx, workspaceId, adapter, now } = ctx;
  if (command.action === "start") return start(ctx, adminId, command);
  if (command.action === "acknowledge")
    return acknowledgeCheckoutException(tx, workspaceId, adminId, now, command.exceptionId);
  if (command.action === "resume") return { ok: false, outcome: "unchanged" };
  const session = await sessionById(ctx, command.sessionId);
  if (!session) return { ok: false, outcome: "not-found" };
  const reversal = command.kind === "refund.succeeded" || command.kind === "chargeback";
  if (
    reversal
      ? session.status !== "settled"
      : session.status !== "open" && session.status !== "superseded"
  )
    return { ok: false, outcome: "unchanged" };
  const event: MockEvent = {
    provider: "mock",
    id: `${session.id}_${command.kind.replace(".", "_")}`,
    kind: command.kind,
    workspaceId,
    sessionId: session.id,
    account: ctx.account,
    invoiceNumber: session.invoice_number,
    currency: session.currency,
    amountCents: Number(session.amount_cents),
    occurredAt: now.toISOString(),
  };
  const [existing] =
    await tx`select 1 from commercial_checkout_receipts where workspace_id=${workspaceId} and event_id=${event.id}`;
  if (existing) return { ok: false, outcome: "unchanged" };
  const outcome = await recordVerifiedCheckout(ctx, adapter.simulate(event, now), adminId);
  return {
    ok: true,
    id: session.id,
    outcome: outcome === "settled" ? "mock-settled" : "mock-review",
  };
}

export async function readCheckout(
  tx: TransactionSql,
  workspaceId: string,
  invoiceIds: string[],
  requestedMode: CheckoutMode,
  now: Date,
) {
  if (!(await checkoutInstalled(tx))) return null;
  const hasProvider = await providerCheckoutInstalled(tx);
  const mode: CheckoutMode =
    requestedMode === "stripe_test" && !hasProvider ? "disabled" : requestedMode;
  type DisplaySession = {
    id: string;
    invoice_id: string;
    invoice_number: string;
    amount_cents: string;
    status: SessionStatus;
    created_at: Date;
    expires_at: Date;
    provider: "mock" | "stripe";
    provider_mode: "mock" | "test";
    provider_session_id: string | null;
    provider_payment_id: string | null;
    creator: string;
  };
  type LegacySession = Omit<
    DisplaySession,
    "provider" | "provider_mode" | "provider_session_id" | "provider_payment_id"
  >;
  const sessionRows: DisplaySession[] = hasProvider
    ? await tx<DisplaySession[]>`
        select s.id,s.invoice_id,s.amount_cents::text,s.created_at,s.expires_at,s.status,
          s.provider,s.provider_mode,s.provider_session_id,s.provider_payment_id,
          i.invoice_number,u.name creator
        from commercial_checkout_sessions s
        join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
        join users u on u.id=s.created_by
        where s.workspace_id=${workspaceId} and s.invoice_id=any(${invoiceIds}::uuid[])
        order by s.created_at desc,s.id`
    : (
        await tx<LegacySession[]>`
          select s.id,s.invoice_id,s.amount_cents::text,s.created_at,s.expires_at,s.status,
            i.invoice_number,u.name creator
          from commercial_checkout_sessions s
          join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
          join users u on u.id=s.created_by
          where s.workspace_id=${workspaceId} and s.invoice_id=any(${invoiceIds}::uuid[])
          order by s.created_at desc,s.id`
      ).map((row) => ({
        ...row,
        provider: "mock" as const,
        provider_mode: "mock" as const,
        provider_session_id: null,
        provider_payment_id: null,
      }));
  const followThrough = hasProvider && (await checkoutFollowThroughInstalled(tx));
  const outcomesInstalled = followThrough && (await disputeOutcomeInstalled(tx));
  const reversalRows = followThrough
    ? await tx<{ session_id: string; reversed_cents: string }[]>`
        select r.session_id,sum(r.reversed_cents)::text as reversed_cents
        from commercial_checkout_reversals r
        join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
        where r.workspace_id=${workspaceId} and s.invoice_id=any(${invoiceIds}::uuid[])
          and ${reversalStillCounts(tx, outcomesInstalled)}
        group by r.session_id`
    : [];
  const reversedBySession = new Map(
    reversalRows.map((row) => [row.session_id, Number(row.reversed_cents)]),
  );
  const expiryRows = followThrough
    ? await tx<
        {
          id: string;
          provider_expiry_state: "pending" | "expired" | "failed" | "paid" | null;
          provider_expiry_error: string | null;
        }[]
      >`
        select id,provider_expiry_state,provider_expiry_error from commercial_checkout_sessions
        where workspace_id=${workspaceId} and invoice_id=any(${invoiceIds}::uuid[])
          and provider_expiry_state is not null`
    : [];
  const expiryBySession = new Map(expiryRows.map((row) => [row.id, row]));
  type ReceiptRow = {
    id: string;
    event_id: string;
    event_kind: StripeFinancialEventKind;
    provider: "mock" | "stripe";
    provider_mode: "mock" | "test";
    verification_method: "mock_simulation" | StripeVerificationMethod;
    session_id: string | null;
    invoice_number: string | null;
    amount_cents: string;
    currency: string;
    received_at: Date;
    disposition: Result;
    actor: string | null;
  };
  type LegacyReceipt = Omit<ReceiptRow, "provider" | "provider_mode" | "verification_method">;
  const receiptRows: ReceiptRow[] = hasProvider
    ? await tx<ReceiptRow[]>`
        select r.id,r.event_id,r.event_kind,r.provider,r.provider_mode,r.verification_method,
          r.session_id,i.invoice_number,r.amount_cents::text,r.currency,r.received_at,r.disposition,u.name actor
        from commercial_checkout_receipts r
        left join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
        left join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
        left join users u on u.id=r.simulated_by
        where r.workspace_id=${workspaceId} order by r.received_at desc,r.id limit 100`
    : (
        await tx<LegacyReceipt[]>`
          select r.id,r.event_id,r.event_kind,r.session_id,i.invoice_number,r.amount_cents::text,
            r.currency,r.received_at,r.disposition,u.name actor
          from commercial_checkout_receipts r
          left join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
          left join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
          left join users u on u.id=r.simulated_by
          where r.workspace_id=${workspaceId} order by r.received_at desc,r.id limit 100`
      ).map((row) => ({
        ...row,
        provider: "mock" as const,
        provider_mode: "mock" as const,
        verification_method: "mock_simulation" as const,
      }));
  const exceptions = await tx<
    {
      id: string;
      reason: Reason;
      event_id: string;
      event_kind: StripeFinancialEventKind;
      invoice_number: string | null;
      currency: string;
      amount_cents: string;
      received_at: Date;
      acknowledged_at: Date | null;
      reviewer: string | null;
    }[]
  >`
    select e.id,e.reason,r.event_id,r.event_kind,i.invoice_number,r.currency,r.amount_cents,r.received_at,e.acknowledged_at,u.name reviewer
    from commercial_checkout_exceptions e
    join commercial_checkout_receipts r on r.id=e.receipt_id and r.workspace_id=e.workspace_id
    left join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
    left join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    left join users u on u.id=e.acknowledged_by
    where e.workspace_id=${workspaceId} order by e.acknowledged_at nulls first,r.received_at desc,e.id limit 100`;
  return {
    enabled: mode !== "disabled",
    mode,
    sessions: sessionRows.map((row) => ({
      id: row.id,
      invoiceId: row.invoice_id,
      invoiceNumber: row.invoice_number,
      amountCents: Number(row.amount_cents),
      status: row.status === "open" && row.expires_at <= now ? ("expired" as const) : row.status,
      provider: row.provider,
      providerMode: row.provider_mode,
      providerSessionId: row.provider_session_id,
      providerPaymentId: row.provider_payment_id,
      createdBy: row.creator,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      reversedCents: reversedBySession.get(row.id) ?? 0,
      providerExpiryState: expiryBySession.get(row.id)?.provider_expiry_state ?? null,
      providerExpiryError: expiryBySession.get(row.id)?.provider_expiry_error ?? null,
    })),
    receipts: receiptRows.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      kind: row.event_kind,
      provider: row.provider,
      providerMode: row.provider_mode,
      verificationMethod: row.verification_method,
      sessionId: row.session_id,
      invoiceNumber: row.invoice_number,
      amountCents: Number(row.amount_cents),
      currency: row.currency,
      receivedAt: row.received_at.toISOString(),
      disposition: row.disposition,
      actor: row.actor,
    })),
    exceptions: exceptions.map((row) => ({
      id: row.id,
      reason: row.reason,
      eventId: row.event_id,
      kind: row.event_kind,
      invoiceNumber: row.invoice_number,
      currency: row.currency,
      amountCents: Number(row.amount_cents),
      receivedAt: row.received_at.toISOString(),
      acknowledgedAt: row.acknowledged_at?.toISOString() ?? null,
      acknowledgedBy: row.reviewer,
    })),
  };
}
