import type postgres from "postgres";
import {
  createSqlClient,
  getSqlClient,
  type CreateSqlClientOptions,
  type SqlClient,
} from "@/server/db/client";
import { oneYearLater } from "@/lib/date-math";
import { dueMilestone, type ReminderMilestone } from "@/lib/reminder-cadence";
import { enqueueNotification, notificationRecipientKey } from "@/features/notifications/outbox";
import {
  currentReminderChannels,
  reminderSkipDescription,
  resolveReminderRecipient,
  type ReminderChannels,
} from "@/features/notifications/reminder-recipient";
import { hongKongBusinessDate, toHongKongBusinessDate } from "@/lib/hong-kong-time";
import { ServiceSubscriptionWriteError, rethrowServiceSubscriptionWriteError } from "./errors";
import { buildServiceSubscriptionReminderDraft } from "./reminder-draft";
import type {
  AddSubscriptionInput,
  CancelSubscriptionInput,
  EvaluateRemindersResult,
  RenewSubscriptionInput,
  ServiceSubscription,
  ServiceType,
} from "./types";

type QueryClient = SqlClient | postgres.TransactionSql;
type TransactionSqlClient = postgres.TransactionSql;

export type CreateServiceSubscriptionRepositoryOptions = CreateSqlClientOptions & {
  sql?: QueryClient;
  reminderChannels?: ReminderChannels;
};

export type ServiceSubscriptionRepository = {
  listSubscriptions(companyId: string): Promise<ServiceSubscription[]>;
  getCompanyTeamId(companyId: string): Promise<string | null>;
  addSubscription(input: AddSubscriptionInput): Promise<ServiceSubscription>;
  renewSubscription(input: RenewSubscriptionInput): Promise<ServiceSubscription>;
  cancelSubscription(input: CancelSubscriptionInput): Promise<ServiceSubscription>;
  /** A Hong Kong business date (YYYY-MM-DD); a full ISO instant is normalised to one. */
  evaluateReminders(businessDateOrInstant?: string): Promise<EvaluateRemindersResult>;
  close(): Promise<void>;
};

type SubscriptionRow = {
  id: string;
  company_id: string;
  service_type: ServiceType;
  fee: number;
  status: "Active" | "Cancelled";
  renewal_date: string | Date;
  cancelled_at: string | Date | null;
};

function dateOnly(value: string | Date): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : value.slice(0, 10);
}

function timestampString(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : value;
}

function mapSubscription(row: SubscriptionRow): ServiceSubscription {
  return {
    id: row.id,
    companyId: row.company_id,
    serviceType: row.service_type,
    fee: row.fee,
    status: row.status,
    renewalDate: dateOnly(row.renewal_date),
    cancelledAt: row.cancelled_at ? timestampString(row.cancelled_at) : null,
  };
}

function withTransaction<T>(
  client: QueryClient,
  handler: (tx: TransactionSqlClient) => Promise<T>,
): Promise<T> {
  if ("begin" in client) {
    return client.begin(handler) as Promise<T>;
  }

  return handler(client as TransactionSqlClient);
}

export function createServiceSubscriptionRepository(
  options?: CreateServiceSubscriptionRepositoryOptions,
): ServiceSubscriptionRepository;
export function createServiceSubscriptionRepository(
  databaseUrl: string | undefined,
  options?: CreateServiceSubscriptionRepositoryOptions,
): ServiceSubscriptionRepository;
export function createServiceSubscriptionRepository(
  databaseUrlOrOptions?: string | CreateServiceSubscriptionRepositoryOptions,
  maybeOptions?: CreateServiceSubscriptionRepositoryOptions,
): ServiceSubscriptionRepository {
  const hasDatabaseUrlArgument =
    typeof databaseUrlOrOptions === "string" || maybeOptions !== undefined;
  const options = hasDatabaseUrlArgument ? (maybeOptions ?? {}) : (databaseUrlOrOptions ?? {});
  const databaseUrl = typeof databaseUrlOrOptions === "string" ? databaseUrlOrOptions : undefined;
  const sql = options.sql ?? (databaseUrl ? createSqlClient(databaseUrl, options) : getSqlClient());
  const ownsClient = !options.sql && Boolean(databaseUrl);

  async function listSubscriptions(companyId: string): Promise<ServiceSubscription[]> {
    const rows = await sql<SubscriptionRow[]>`
      select id, company_id, service_type, fee, status, renewal_date, cancelled_at
      from service_subscriptions
      where company_id = ${companyId}
      order by service_type asc
    `;
    return rows.map(mapSubscription);
  }

  async function getCompanyTeamId(companyId: string): Promise<string | null> {
    const rows = await sql<{ assigned_team_id: string }[]>`
      select assigned_team_id from companies where id = ${companyId} limit 1
    `;
    return rows[0]?.assigned_team_id ?? null;
  }

  async function cancelUnsentSubscriptionReminders(
    tx: TransactionSqlClient,
    input: { subscriptionId: string; companyId: string; reason: string },
  ): Promise<void> {
    await tx`
      update notification_outbox
      set status = 'cancelled', updated_at = now(),
          last_error_code = 'subscription_changed',
          last_error_message = ${input.reason}
      where company_id = ${input.companyId}
        and idempotency_key like ${`service-subscription-reminder:${input.subscriptionId}:%`}
        and redacted_at is null
        and dispatch_started_attempt is null
        and (
          (status in ('pending', 'failed') and attempt_count < max_attempts)
          or status = 'processing'
        )
        and last_error_code is distinct from 'subscription_changed'
    `;
  }

  async function assertActor(tx: TransactionSqlClient, actorId: string): Promise<void> {
    const rows = await tx<{ id: string }[]>`
      select id from users where id = ${actorId} and active limit 1
    `;
    if (rows.length === 0) throw new Error("Service subscription actor not found or inactive.");
  }

  async function hydrateOne(
    client: QueryClient,
    companyId: string,
    serviceType: ServiceType,
  ): Promise<ServiceSubscription> {
    const rows = await client<SubscriptionRow[]>`
      select id, company_id, service_type, fee, status, renewal_date, cancelled_at
      from service_subscriptions
      where company_id = ${companyId} and service_type = ${serviceType}
      limit 1
    `;
    const [row] = rows;
    if (!row) throw new Error("Service subscription not found.");
    return mapSubscription(row);
  }

  // renewSubscription/cancelSubscription take both subscriptionId and
  // companyId from client-supplied server-fn input, and requireWritableCompany
  // (server-fns.ts) authorizes the actor against companyId alone. Without this
  // check, a subscriptionId belonging to a DIFFERENT company than the caller's
  // authorized companyId would still be mutated — a cross-tenant bypass, since
  // authorization and the actual mutation target would be scoped to two
  // different rows. Failing with the same "not found" message a genuinely
  // missing row gets (not a more specific "wrong company" message) avoids
  // confirming another team's subscription exists.
  async function hydrateByIdForCompany(
    client: QueryClient,
    subscriptionId: string,
    companyId: string,
  ): Promise<ServiceSubscription> {
    const rows = await client<SubscriptionRow[]>`
      select id, company_id, service_type, fee, status, renewal_date, cancelled_at
      from service_subscriptions
      where id = ${subscriptionId} and company_id = ${companyId}
      limit 1
    `;
    const [row] = rows;
    if (!row) throw new Error("Service subscription not found.");
    return mapSubscription(row);
  }

  async function addSubscription(input: AddSubscriptionInput): Promise<ServiceSubscription> {
    try {
      return await withTransaction(sql, async (tx) => {
        await assertActor(tx, input.actorId);

        const existing = await tx<{ id: string; status: "Active" | "Cancelled" }[]>`
          select id, status from service_subscriptions
          where company_id = ${input.companyId} and service_type = ${input.serviceType}
          limit 1
          for update
        `;

        if (existing[0]?.status === "Active") {
          throw new ServiceSubscriptionWriteError("serviceType", "此公司已有該服務的有效訂閱。");
        }

        if (existing[0]) {
          // Reactivating a cancelled row for this (company, service_type) —
          // the unique constraint means there is at most one row per pair,
          // ever, so "add" on an existing cancelled row updates it in place
          // rather than trying (and failing) to insert a second one.
          await cancelUnsentSubscriptionReminders(tx, {
            subscriptionId: existing[0].id,
            companyId: input.companyId,
            reason: "Subscription was reactivated with a new renewal period.",
          });
          await tx`
            update service_subscriptions
            set status = 'Active', fee = ${input.fee}, renewal_date = ${input.renewalDate},
                cancelled_at = null, updated_at = now()
            where id = ${existing[0].id}
          `;
        } else {
          await tx`
            insert into service_subscriptions (company_id, service_type, fee, renewal_date)
            values (${input.companyId}, ${input.serviceType}, ${input.fee}, ${input.renewalDate})
          `;
        }

        return hydrateOne(tx, input.companyId, input.serviceType);
      });
    } catch (error) {
      rethrowServiceSubscriptionWriteError(error);
    }
  }

  async function renewSubscription(input: RenewSubscriptionInput): Promise<ServiceSubscription> {
    return withTransaction(sql, async (tx) => {
      await assertActor(tx, input.actorId);

      // Locks the row before reading its status, so a concurrent cancel (or a
      // second concurrent renew) blocks here rather than racing: both would
      // otherwise read "Active" before either write lands, and the losing
      // write would apply unconditionally with no status re-check. Same
      // pattern as incorporation's completeCase and clients' appointOfficer.
      // Scoped by company_id too — see hydrateByIdForCompany's comment above.
      await tx`
        select id from service_subscriptions
        where id = ${input.subscriptionId} and company_id = ${input.companyId}
        for update
      `;

      const current = await hydrateByIdForCompany(tx, input.subscriptionId, input.companyId);
      if (current.status !== "Active") {
        throw new Error("Cannot renew a subscription that is not Active.");
      }

      const nextRenewalDate = oneYearLater(input.expectedRenewalDate);
      // A second confirmation of the same period may arrive after the first commit.
      if (current.renewalDate === nextRenewalDate) return current;
      if (current.renewalDate !== input.expectedRenewalDate) {
        throw new Error("Subscription renewal date has changed.");
      }

      await tx`
        update service_subscriptions
        set renewal_date = ${nextRenewalDate}, updated_at = now()
        where id = ${input.subscriptionId} and company_id = ${input.companyId}
      `;
      await cancelUnsentSubscriptionReminders(tx, {
        subscriptionId: input.subscriptionId,
        companyId: input.companyId,
        reason: "Subscription was renewed before the prior reminder was dispatched.",
      });

      return hydrateByIdForCompany(tx, input.subscriptionId, input.companyId);
    });
  }

  async function cancelSubscription(input: CancelSubscriptionInput): Promise<ServiceSubscription> {
    return withTransaction(sql, async (tx) => {
      await assertActor(tx, input.actorId);

      // Same lock-before-read rationale as renewSubscription above, scoped by
      // company_id too — see hydrateByIdForCompany's comment above.
      await tx`
        select id from service_subscriptions
        where id = ${input.subscriptionId} and company_id = ${input.companyId}
        for update
      `;

      const current = await hydrateByIdForCompany(tx, input.subscriptionId, input.companyId);
      if (current.status !== "Active") {
        throw new Error("Cannot cancel a subscription that is not Active.");
      }

      await tx`
        update service_subscriptions
        set status = 'Cancelled', cancelled_at = now(), updated_at = now()
        where id = ${input.subscriptionId} and company_id = ${input.companyId}
      `;
      await cancelUnsentSubscriptionReminders(tx, {
        subscriptionId: input.subscriptionId,
        companyId: input.companyId,
        reason: "Subscription was cancelled before its reminder was dispatched.",
      });

      return hydrateByIdForCompany(tx, input.subscriptionId, input.companyId);
    });
  }

  async function evaluateReminders(
    businessDateOrInstant: string = hongKongBusinessDate(),
  ): Promise<EvaluateRemindersResult> {
    // See annual-return's evaluateReminders: the parameter is a Hong Kong
    // business date, and normalising here rather than trusting the caller is
    // what stops a raw cron instant sweeping the wrong day's renewals.
    const now = toHongKongBusinessDate(businessDateOrInstant);
    const channels = options.reminderChannels ?? currentReminderChannels();
    const candidates = await sql<{ id: string }[]>`
      select ss.id
      from service_subscriptions ss
      join companies c on c.id = ss.company_id
      where ss.status = 'Active' and c.data_origin = 'client'
        and ss.renewal_date <= (${now}::date + interval '30 days')
      order by ss.renewal_date, c.company_name, ss.id
    `;

    let sent = 0;
    let skipped = 0;

    for (const candidate of candidates) {
      const outcome = await withTransaction(sql, async (tx) => {
        const [locked] = await tx<
          (SubscriptionRow & { company_name: string; activation_id: string | null })[]
        >`
          select ss.id, ss.company_id, c.company_name, ss.service_type, ss.fee, ss.status, ss.renewal_date, ss.cancelled_at,
            to_jsonb(c)->>'reminder_activation_id' as activation_id
          from service_subscriptions ss join companies c on c.id=ss.company_id
          where ss.id = ${candidate.id} and c.data_origin = 'client' for update of ss, c
        `;
        if (!locked || locked.status !== "Active") return null;
        const subscription = mapSubscription(locked);
        const firedRows = await tx<{ milestone: ReminderMilestone }[]>`
          select milestone from service_subscription_reminder_periods
          where subscription_id = ${candidate.id} and renewal_date = ${subscription.renewalDate}
        `;
        const milestone = dueMilestone(
          subscription.renewalDate,
          now,
          firedRows.map((row) => row.milestone),
        );
        if (!milestone) return null;

        const contactRows = await tx<
          { name: string; email: string | null; phone: string | null }[]
        >`
          select name, email, phone from company_contacts
          where company_id = ${locked.company_id} and is_primary = true
          limit 1
        `;
        const contact = contactRows[0];
        const target = resolveReminderRecipient(contact ?? null, channels);
        const period = {
          subscriptionId: candidate.id,
          renewalDate: subscription.renewalDate,
          milestone,
        };
        if ("reason" in target) {
          const metadata = tx.json({ ...period, reason: target.reason });
          await tx`
            insert into timeline_events (company_id, event_type, actor_type, description, metadata)
            select ${locked.company_id}, 'service_subscription_reminder_skipped', 'system',
              ${reminderSkipDescription[target.reason]}, ${metadata}::jsonb
            where not exists (
              select 1 from timeline_events where company_id = ${locked.company_id}
                and event_type = 'service_subscription_reminder_skipped' and metadata @> ${metadata}::jsonb
            )`;
          return "skipped" as const;
        }
        if (!locked.activation_id) return "skipped" as const;
        const { channel, recipient } = target;
        const key = `service-subscription-reminder:${candidate.id}:${subscription.renewalDate}:${milestone}:${channel}:${await notificationRecipientKey(recipient)}`;
        const notification = {
          companyId: locked.company_id,
          channel,
          notificationType: `service_subscription_reminder_${milestone}`,
          recipient,
          idempotencyKey: key,
          payload: {
            ...period,
            reminderActivationId: locked.activation_id,
            subject: `「${locked.company_name}」服務續期提醒`,
            body: buildServiceSubscriptionReminderDraft(
              subscription,
              locked.company_name,
              contact.name,
              now,
            ),
          },
        };
        let queued = await enqueueNotification(tx, notification);
        // The migration releases provably unsent legacy rows but preserves their
        // unique keys for audit. Use one stable retry key only for those rows.
        if (
          queued.idempotentReplay &&
          (queued.status === "cancelled" ||
            (queued.status === "failed" && queued.lastErrorCode === "dispatch_stranded"))
        ) {
          queued = await enqueueNotification(tx, {
            ...notification,
            idempotencyKey: `${key}:released:${queued.id}`,
          });
        }

        await tx`
          insert into service_subscription_reminder_periods (subscription_id, renewal_date, milestone, outcome)
          values (${candidate.id}, ${subscription.renewalDate}, ${milestone}, 'queued')
          on conflict (subscription_id, renewal_date, milestone) do nothing`;
        if (queued.idempotentReplay) return "skipped" as const;

        await tx`
          insert into timeline_events (
            company_id, event_type, actor_type, actor_id, description, metadata
          ) values (
            ${locked.company_id}, 'service_subscription_reminder_queued',
            'system', null, 'Automated reminder queued.',
            ${tx.json({ ...period, channel, outboxId: queued.id })}
          )
        `;

        return "sent" as const;
      });

      if (outcome === "sent") sent += 1;
      else if (outcome === "skipped") skipped += 1;
    }

    return { sent, skipped };
  }

  async function close(): Promise<void> {
    if (ownsClient && "end" in sql) await sql.end();
  }

  return {
    listSubscriptions,
    getCompanyTeamId,
    addSubscription,
    renewSubscription,
    cancelSubscription,
    evaluateReminders,
    close,
  };
}
