import { currentOperatingProfile } from "@/features/runtime/operating-profile";
import type postgres from "postgres";
import { getSqlClient, type SqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import type { ReminderChannels } from "@/features/notifications/reminder-recipient";
import { createReminderPreviewRepository } from "@/features/operations/reminder-preview-repository";
import { buildReminderPreview } from "@/features/operations/reminder-preview";
import { z } from "zod";
import {
  matchContacts,
  type ContactPreview,
  type ContactRow,
  type ContactCompany,
} from "./contact-import";

type Tx = postgres.TransactionSql;
type Context = { businessDate: string; channels: ReminderChannels; portalOrigin: string | null };
export type ActivationPreview = {
  companyId: string;
  companyName: string;
  active: boolean;
  recipient: string | null;
  annual: number;
  renewals: number;
  blocked: string | null;
  token: string;
  inFlight: number;
  cancelled: number;
  businessDate: string;
  reviewCount: number;
};

async function fingerprint(value: unknown) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}

// Use a fresh company snapshot on approval. Include even out-of-window filings:
// changing a deadline can move work into the sweep between preview and click.
async function activationPreview(
  tx: Tx,
  userId: string,
  id: string,
  context: Context,
  lock = false,
): Promise<ActivationPreview> {
  if (lock) {
    // Parent row locks also fence new FK references. Lock existing child
    // rows before the fresh read so a concurrent edit either serializes
    // before approval or requires another preview. Never wait behind an
    // editor which may itself be trying to pause this company.
    await tx`select id from companies where id=${id} for update nowait`;
    await tx`select id from company_contacts where company_id=${id} and is_primary for share nowait`;
    await tx`select id from annual_return_cases where company_id=${id} order by id for update nowait`;
    await tx`select i.id from annual_return_checklist_items i join annual_return_cases a on i.case_id=a.id
      where a.company_id=${id} order by i.id for share of i nowait`;
    await tx`select id from service_subscriptions where company_id=${id} order by id for update nowait`;
  }
  const [company] = await tx<
    {
      name: string;
      active: boolean;
      recipient: string | null;
      phone: string | null;
      in_flight: number;
      cancelled: number;
      available: boolean;
      stamp: string;
    }[]
  >`
    select c.company_name as name,c.reminder_activation_id is not null as active,
      c.status='active' and c.data_origin='client' as available,
      trim(p.email) recipient,trim(p.phone) phone,
      (select count(*)::int from notification_outbox o where o.company_id=c.id and o.status='cancelled'
        and o.last_error_code='company_reminders_paused') cancelled,
      (select count(*)::int from notification_outbox o where o.company_id=c.id and o.status='processing'
        and o.dispatch_started_attempt is not null and o.notification_type ~ '^(annual_return|service_subscription)_reminder_(1_month|2_week|1_week)$') in_flight,
      encode(sha256(convert_to(jsonb_build_array(
        to_jsonb(c),to_jsonb(p),
        (select jsonb_agg(to_jsonb(a) order by a.id) from annual_return_cases a where a.company_id=c.id),
        (select jsonb_agg(to_jsonb(i) order by i.id) from annual_return_checklist_items i join annual_return_cases a on a.id=i.case_id where a.company_id=c.id),
        (select jsonb_agg(to_jsonb(s) order by s.id) from service_subscriptions s where s.company_id=c.id)
      )::text,'UTF8')),'hex') stamp
    from companies c left join company_contacts p on p.company_id=c.id and p.is_primary
    where c.id=${id}`;
  if (!company) throw new Error("找不到公司");
  const { annual, subscriptions, truncated } = await createReminderPreviewRepository({
    sql: tx,
  }).loadCandidates({
    businessDate: context.businessDate,
    scope: { annualFilters: { companyIds: [id] }, companyTeamId: null },
  });
  const preview = buildReminderPreview({
    businessDate: context.businessDate,
    channels: context.channels,
    portalOriginAvailable: !!context.portalOrigin,
    candidates: [...annual, ...subscriptions].map((candidate) => ({ ...candidate, paused: false })),
  });
  const eligible = preview.rows.filter((r) => r.status === "eligible");
  const blocked = !currentOperatingProfile().allows.automaticReminderSweeps
    ? "運作設定已暫停自動提醒。"
    : !company.available
      ? "只可啟用現有客戶的有效公司。"
      : !company.recipient || !z.string().email().safeParse(company.recipient).success
        ? "請先設定有效的主要聯絡人電郵。"
        : !context.channels.email || !context.portalOrigin
          ? "電郵或客戶網站尚未設定。"
          : context.channels.whatsapp && company.phone
            ? "此試行只適用於電郵，請先核對通知頻道。"
            : truncated.annual || truncated.subscriptions
              ? "預覽未涵蓋所有到期項目，暫不可啟用。"
              : company.in_flight > 0
                ? "仍有發送中的提醒，請稍後重新預覽。"
                : null;
  return {
    companyId: id,
    companyName: company.name,
    active: company.active,
    recipient: company.recipient,
    blocked,
    inFlight: company.in_flight,
    cancelled: company.cancelled,
    businessDate: context.businessDate,
    reviewCount: preview.counts.requiresReview,
    annual: eligible.filter((r) => r.kind === "annual_return").length,
    renewals: eligible.filter((r) => r.kind === "service_subscription").length,
    token:
      blocked || company.active
        ? ""
        : await fingerprint([userId, id, company.stamp, context, preview.rows, company.cancelled]),
  };
}

async function contactPreview(
  tx: Tx,
  userId: string,
  rows: ContactRow[],
  lock = false,
): Promise<ContactPreview> {
  const numbers = rows.map((row) => row.cr);
  if (lock) {
    const locked = await tx<
      { id: string }[]
    >`select id from companies where cr_number=any(${numbers}::text[]) order by id for update nowait`;
    await tx`select id from company_contacts where company_id=any(${locked.map((c) => c.id)}::uuid[]) order by id for share nowait`;
  }
  const companies = await tx<ContactCompany[]>`
    select c.id,c.cr_number cr,c.company_name as name,c.reminder_revision::text revision,
      c.status='active' and c.data_origin='client' and c.reminder_activation_id is null as available,
      coalesce((select jsonb_agg(jsonb_build_object('id',p.id,'primary',p.is_primary,'email',lower(trim(p.email))) order by p.id)
        from company_contacts p where p.company_id=c.id),'[]'::jsonb) contacts
    from companies c where c.cr_number=any(${numbers}::text[])
    order by c.id`;
  const items = matchContacts(rows, companies);
  return { items, token: await fingerprint([userId, rows, companies]) };
}

async function record(
  tx: Tx,
  companyId: string,
  userId: string,
  type: string,
  description: string,
  metadata: Record<string, string | number> = {},
) {
  await tx`insert into timeline_events(company_id,event_type,actor_type,actor_id,description,metadata)
    values(${companyId},${type},'user',${userId},${description},${tx.json(metadata)})`;
}

export function createPortfolioRepository(sql: SqlClient | Tx = getSqlClient()) {
  function run<T>(
    actor: AuthenticatedActor,
    write: boolean,
    operation: (tx: Tx, userId: string) => Promise<T>,
  ): Promise<T> {
    const execute = async (tx: Tx) => {
      if (!actor.active || actor.role !== "Admin" || !actor.userId)
        throw new Error("Forbidden: Admin required");
      const admin = await requireCurrentNarAdmin(tx, actor, write);
      if (write) await assertApplicationWriteSchema(tx);
      return operation(tx, admin.userId);
    };
    return (
      "begin" in sql
        ? sql.begin(
            write ? "isolation level read committed" : "isolation level repeatable read read only",
            execute,
          )
        : sql.savepoint(execute)
    ) as Promise<T>;
  }
  return {
    previewContacts(actor: AuthenticatedActor, rows: ContactRow[]) {
      return run(actor, false, (tx, userId) => contactPreview(tx, userId, rows));
    },
    applyContacts(
      actor: AuthenticatedActor,
      rows: ContactRow[],
      selected: number[],
      token: string,
    ) {
      return run(actor, true, async (tx, userId) => {
        const fresh = await contactPreview(tx, userId, rows, true);
        const chosen = fresh.items.filter(
          (item) => selected.includes(item.line) && item.status === "ready",
        );
        if (fresh.token !== token || chosen.length === 0 || chosen.length !== selected.length)
          throw new Error("請重新預覽。");
        const imported = chosen.map((row) => ({
          companyId: row.companyId!,
          companyName: row.companyName!,
        }));
        await tx`insert into company_contacts ${tx(
          chosen.map((row) => ({
            company_id: row.companyId!,
            name: row.name,
            role: row.role,
            email: row.email,
            is_primary: true,
          })),
        )}`;
        await tx`insert into timeline_events ${tx(
          chosen.map((row) => ({
            company_id: row.companyId!,
            event_type: "portfolio_contact_imported",
            actor_type: "user",
            actor_id: userId,
            description: "已匯入主要聯絡人，自動提醒維持暫停。",
            metadata: tx.json({ line: row.line }),
          })),
        )}`;
        return imported;
      });
    },
    previewActivation(
      actor: AuthenticatedActor,
      id: string,
      context: Context,
    ): Promise<ActivationPreview> {
      return run(actor, false, (tx, userId) => activationPreview(tx, userId, id, context));
    },
    activate(actor: AuthenticatedActor, id: string, token: string, context: Context) {
      return run(actor, true, async (tx, userId) => {
        const fresh = await activationPreview(tx, userId, id, context, true);
        if (fresh.active || fresh.token !== token) throw new Error("資料已變更，請重新預覽。");
        if (fresh.blocked) throw new Error(fresh.blocked);
        const [changed] = await tx`update companies set reminder_activation_id=gen_random_uuid()
          where id=${id} and reminder_activation_id is null and status='active' and data_origin='client'
          returning reminder_revision`;
        if (!changed) throw new Error("請重新預覽。");
        await record(tx, id, userId, "company_reminders_activated", "已啟用公司自動提醒。", {
          revision: String(changed.reminder_revision),
          annual: fresh.annual,
          renewals: fresh.renewals,
        });
        return { active: true };
      });
    },
    pause(actor: AuthenticatedActor, id: string) {
      return run(actor, true, async (tx, userId) => {
        const [changed] = await tx`update companies set reminder_activation_id=null
          where id=${id} and reminder_activation_id is not null returning reminder_revision`;
        if (changed)
          await record(tx, id, userId, "company_reminders_paused", "已暫停公司自動提醒。", {
            revision: String(changed.reminder_revision),
          });
        return { active: false };
      });
    },
  };
}
