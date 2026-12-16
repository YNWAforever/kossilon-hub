import { randomUUID } from "node:crypto";
import type { TransactionSql } from "postgres";
import type { CheckoutCommand } from "./commands";
import { summarizeInvoice, type PaymentStatus } from "./collections";
import { hongKongDate } from "./usage";
import type { CommercialActionResult } from "./repository";
import { mockSessionStatus } from "./mock-checkout";
import type {
  Disposition,
  MockEvent,
  SessionStatus,
  VerifiedEvent,
  mockCheckout,
} from "./mock-checkout";

const migration = "0096_mock_checkout.sql";
type Adapter = NonNullable<ReturnType<typeof mockCheckout>>;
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
  | "conflict";
type Result = Exclude<Disposition, "duplicate">;

export async function checkoutInstalled(tx: TransactionSql) {
  const [row] = await tx`select 1 from schema_migrations where id=${migration}`;
  return Boolean(row);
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
  await tx`update commercial_checkout_sessions set status=case when expires_at<=${now} then 'expired' else 'superseded' end,
      closed_at=${now}
    where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status='open'`;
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
  const [settlement] = (await checkoutInstalled(tx))
    ? await tx<{ amount_cents: string }[]>`
    select amount_cents from commercial_checkout_sessions
    where workspace_id=${workspaceId} and invoice_id=${invoiceId} and status='settled'`
    : [];
  return {
    payments: payments.map((row) => ({
      amountCents: Number(row.amount_cents),
      status: row.status,
    })),
    credits: credits.map((row) => ({ amountCents: Number(row.amount_cents) })),
    simulatedCents: Number(settlement?.amount_cents ?? 0),
  };
}

async function lockedInvoice({ tx, workspaceId, now }: Context, invoiceId: string) {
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
  if (reason)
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
  if (command.action === "acknowledge") {
    const [ack] =
      await tx`update commercial_checkout_exceptions set acknowledged_at=${now},acknowledged_by=${adminId}
      where id=${command.exceptionId} and workspace_id=${workspaceId} and acknowledged_at is null returning id`;
    return ack
      ? { ok: true, id: ack.id, outcome: "exception-acknowledged" }
      : { ok: false, outcome: "unchanged" };
  }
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
  adapter: Adapter | null,
  now: Date,
) {
  if (!(await checkoutInstalled(tx))) return null;
  const lookupStatus = adapter?.lookupStatus ?? mockSessionStatus;
  const sessions = await tx<
    (Pick<
      SessionRow,
      | "id"
      | "invoice_id"
      | "invoice_number"
      | "amount_cents"
      | "status"
      | "created_at"
      | "expires_at"
    > & { creator: string })[]
  >`
    select s.id,s.invoice_id,s.amount_cents,s.created_at,s.expires_at,s.status,i.invoice_number,u.name creator from commercial_checkout_sessions s
    join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    join users u on u.id=s.created_by where s.workspace_id=${workspaceId}
    and s.invoice_id=any(${invoiceIds}::uuid[]) order by s.created_at desc,s.id`;
  const receipts = await tx<
    {
      id: string;
      event_id: string;
      event_kind: MockEvent["kind"];
      session_id: string | null;
      invoice_number: string | null;
      amount_cents: string;
      currency: string;
      received_at: Date;
      disposition: Result;
      actor: string | null;
    }[]
  >`
    select r.id,r.event_id,r.event_kind,r.session_id,i.invoice_number,r.amount_cents,r.currency,
      r.received_at,r.disposition,u.name actor
    from commercial_checkout_receipts r
    left join commercial_checkout_sessions s on s.id=r.session_id and s.workspace_id=r.workspace_id
    left join commercial_invoices i on i.id=s.invoice_id and i.workspace_id=s.workspace_id
    left join users u on u.id=r.simulated_by
    where r.workspace_id=${workspaceId} order by r.received_at desc,r.id limit 100`;
  const exceptions = await tx<
    {
      id: string;
      reason: Reason;
      event_id: string;
      event_kind: MockEvent["kind"];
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
    enabled: !!adapter,
    sessions: sessions.map((row) => ({
      id: row.id,
      invoiceId: row.invoice_id,
      invoiceNumber: row.invoice_number,
      amountCents: Number(row.amount_cents),
      status: lookupStatus({ id: row.id, status: row.status, expiresAt: row.expires_at }, now),
      createdBy: row.creator,
      createdAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
    })),
    receipts: receipts.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      kind: row.event_kind,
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
