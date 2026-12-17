import type { TransactionSql } from "postgres";
import type { AuthenticatedActor } from "@/features/auth/types";
import { requireCurrentNarAdmin } from "@/features/nar-import/authorization";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import { boundWorkspace, type Workspace } from "./workspace";
import { sha256 } from "./digest";
import { recoveryForBinding } from "./recovery-repository";
import { recoveryStatus } from "./controls";
import {
  permittedAction,
  tenantCommand,
  type TenantAction,
  type TenantBlocker,
  type TenantCommand,
  type TenantPreview,
  type TenantResult,
} from "./tenant";

// Explicit projections only. A new column (including any provider locator,
// document text or credential) must never silently join the portable export.
const sections = {
  companies:
    "id company_name cr_number br_number incorporation_date annual_return_basis_date registered_office company_secretary status",
  company_contacts: "id company_id name role email phone is_primary",
  officers: "id company_id officer_type name appointment_date cessation_date",
  shareholdings:
    "id company_id shareholder_name share_class number_of_shares allotment_date cessation_date",
  significant_controllers:
    "id company_id controller_name control_bases registered_date cessation_date",
  annual_return_cases:
    "id company_id return_year made_up_date filing_due_date current_status risk_level filing_reference completed_at",
  annual_return_checklist_items:
    "id case_id item_label required status due_date received_at document_id",
  incorporation_cases:
    "id company_id proposed_company_name_en proposed_company_name_zh status target_completion_date completed_at",
  corporate_change_requests: "id company_id change_type status quoted_fee",
  service_subscriptions: "id company_id service_type fee status renewal_date cancelled_at",
  payments: "id company_id case_id invoice_number amount currency status due_date paid_at",
  documents: "id company_id case_id file_type verification_status uploaded_at",
  document_versions:
    "id document_id version_number intent_id verified_checksum_sha256 verified_byte_size verified_at superseded_at",
  document_upload_intents:
    "id company_id document_id status scan_verdict_source scanned_at quarantine_retention_until",
};
const byteLimit = 2_000_000;
const exclusions = [
  "private-bytes",
  "auth",
  "backup-archives",
  "provider-receipts",
  "messages",
  "internal-audit",
  "identity-numbers",
  "working-files",
];

async function portfolio(tx: TransactionSql, download: boolean) {
  const counts: Record<string, number> = {};
  const fingerprints: Record<string, string> = {};
  const records: Record<string, readonly unknown[]> = {};
  let bytes = 0;
  for (const [name, columns] of Object.entries(sections)) {
    const projection = tx`select ${tx(columns.split(" "))} from ${tx(name)}`;
    const [row] = await tx`select count(*)::int as n,coalesce(sum(octet_length(body)+1),0) as size,
      encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(body,'UTF8')),'hex'),'' order by id),''),'UTF8')),'hex') as fingerprint
      from (select id,row_to_json(t)::text as body from (${projection}) t) as rows`;
    counts[name] = row.n;
    fingerprints[name] = row.fingerprint;
    bytes += Number(row.size);
    if (download) {
      if (bytes > byteLimit) throw Error("Export exceeds limit");
      records[name] = await tx`${projection} order by id`;
    }
  }
  return {
    counts,
    records,
    available: bytes <= byteLimit,
    fingerprint: await sha256(JSON.stringify(fingerprints)),
  };
}

async function inspect(
  tx: TransactionSql,
  w: Workspace,
  actor: AuthenticatedActor,
  write: boolean,
) {
  if (!actor.active || actor.role !== "Admin" || !actor.userId) throw Error("Forbidden");
  if (write) await assertApplicationWriteSchema(tx);
  const admin = await requireCurrentNarAdmin(tx, actor, write);
  const binding = await boundWorkspace(tx, w, write);
  if (!binding) throw Error("Workspace unavailable");
  const { counts, fingerprint, available } = await portfolio(tx, false);
  const [state] = await tx`select
    (select count(*)::int from client_company_memberships where active) as memberships,
    (select count(*)::int from staff_profiles where active) as staff,
    (select count(*)::int from notification_outbox where redacted_at is null and retention_until<=now()) as expired,
    (exists(select from companies where reminder_activation_id is not null) or
      exists(select from notification_outbox where redacted_at is null and
        (status in ('processing','pending') or (status='failed' and (attempt_count<max_attempts or dispatch_started_attempt is not null))))) as sending,
    ((select count(*) from documents d where not exists(select from document_versions v where v.document_id=d.id))
      +(select count(*) from document_versions v left join document_upload_intents i on i.id=v.intent_id
        join documents d on d.id=v.document_id
        where i.id is null or i.company_id<>d.company_id or i.document_id is distinct from d.id
          or v.verified_at is null or v.verified_checksum_sha256 is distinct from i.checksum_sha256
          or v.verified_byte_size is distinct from i.expected_size_bytes or i.status<>'available'
          or i.scan_verdict_source is distinct from 'provider' or i.scanned_at is null
          or nullif(btrim(i.scan_provider_reference),'') is null)
      +(select count(*) from document_upload_intents i where not exists(select from document_versions v where v.intent_id=i.id))
    )::int as unresolved`;
  const inventory = await sha256(JSON.stringify([binding.scope, fingerprint, state]));
  const [history] = await tx`select
    exists(select from trust_tenant_events where action='export' and inventory_sha256=${inventory}) as exported,
    exists(select from trust_tenant_events e where action='retention-review'
      and not exists(select from trust_review_resolutions r where r.request_seq=e.seq)) as requested,
    exists(select from trust_tenant_events e where action='offboard'
      and not exists(select from trust_review_resolutions r where r.request_seq=e.seq)) as offboarding`;
  const [last] = await tx<{ seq: string; action: TenantAction; recorded_at: Date }[]>`
    select seq,action,recorded_at from trust_tenant_events order by seq desc limit 1`;
  const recovery = await recoveryForBinding(tx, binding);
  const now = Date.now();
  const current =
    w.recoveryConfigured &&
    Object.values(recovery).every((check) => recoveryStatus(now, check) === "verified");
  const blockers: TenantBlocker[] = [];
  if (binding.held) blockers.push("hold");
  if (binding.retained || history.requested) blockers.push("retention");
  if (state.unresolved || !available) blockers.push("inventory");
  if (!current) blockers.push("recovery");
  if (state.sending) blockers.push("delivery");
  if (!history.exported) blockers.push("export");
  if (history.offboarding) blockers.push("requested");
  const preview: TenantPreview = {
    firm: w.firm,
    held: binding.held,
    retainUntil: binding.retain_until?.toISOString() ?? null,
    companies: counts.companies,
    filings: counts.annual_return_cases,
    documents: counts.documents,
    versions: counts.document_versions,
    unverified: state.unresolved,
    staff: state.staff,
    memberships: state.memberships,
    expiringMessages: state.expired,
    exportAvailable: available,
    retentionRequested: history.requested,
    blockers,
    lastEvent: last ? { action: last.action, at: last.recorded_at.toISOString() } : null,
    revision: await sha256(
      JSON.stringify([inventory, admin.userId, last?.seq, binding, recovery, blockers]),
    ),
  };
  return { preview, admin, inventory, binding, fingerprint, previous: last?.seq ?? "0" };
}

export async function tenantPreview(tx: TransactionSql, w: Workspace, actor: AuthenticatedActor) {
  return (await inspect(tx, w, actor, false)).preview;
}

// Both reads and export run in the caller's repeatable-read transaction.
// A stale review, failed audit append or concurrent update aborts the action.
export async function tenantAction(
  tx: TransactionSql,
  w: Workspace,
  actor: AuthenticatedActor,
  command: TenantCommand,
): Promise<TenantResult> {
  const { revision, action } = tenantCommand.parse(command);
  const { preview, admin, inventory, binding, fingerprint, previous } = await inspect(
    tx,
    w,
    actor,
    true,
  );
  if (revision !== preview.revision || !permittedAction(preview, action))
    throw Error("Review required");
  let result: TenantResult;
  if (action === "export") {
    const data = await portfolio(tx, true);
    if (data.fingerprint !== fingerprint) throw Error("Inventory changed");
    const content = JSON.stringify({
      version: 1,
      firm: w.firm,
      generatedAt: new Date().toISOString(),
      exclusions,
      records: data.records,
    });
    if (new TextEncoder().encode(content).length > byteLimit) throw Error("Export exceeds limit");
    result = { action, content, sha256: await sha256(content) };
  } else {
    if (action === "hold") {
      const rows =
        await tx`update trust_workspace set retention_hold=true where scope_sha256=${binding.scope} and not retention_hold returning id`;
      if (rows.length !== 1) throw Error("Hold changed");
    }
    result = { action };
  }
  // Two different Admins can hold snapshots of the same previous event.
  // A unique predecessor permits just one successor, even at repeatable read.
  await tx`insert into trust_tenant_events(scope_sha256,actor_id,action,inventory_sha256,export_sha256,blockers,review_sha256,previous_seq)
    values(${binding.scope},${admin.userId},${action},${inventory},${result.action === "export" ? result.sha256 : null},${preview.blockers}::text[],${revision},${previous})`;
  return result;
}
