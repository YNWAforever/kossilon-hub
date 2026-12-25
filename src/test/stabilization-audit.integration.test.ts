import "dotenv/config";
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import type postgres from "postgres";

import { createSqlClient } from "@/server/db/client";
import {
  createNotificationOutboxRepository,
  enqueueNotification,
  notificationRecipientKey,
} from "@/features/notifications/outbox";
import { createAnnualReturnRepository } from "@/features/annual-return/repository";
import { assertAnnualReturnStatusActionAllowed } from "@/features/annual-return/server-fns";
import { createDocumentRepository } from "@/features/documents/repository";
import {
  cleanupExpiredUploadObjects,
  UploadCleanupIncompleteError,
} from "@/features/documents/expiry-cleanup";
import { createServiceSubscriptionRepository } from "@/features/service-subscriptions/repository";
import { createWorkItemRepository } from "@/features/work-items/repository";
import { createIncorporationRepository } from "@/features/incorporation/repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const sql = databaseUrl ? createSqlClient(databaseUrl, { max: 1 }) : null;

afterAll(async () => {
  await sql?.end();
});
afterEach(() => {
  vi.unstubAllEnvs();
});

class Rollback extends Error {}
type Tx = postgres.TransactionSql;

async function rolledBack(run: (tx: Tx) => Promise<void>): Promise<void> {
  let verified = false;
  try {
    await sql!.begin(async (tx) => {
      await run(tx);
      verified = true;
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  expect(verified).toBe(true);
}

async function baseFixture(tx: Tx) {
  const [staff] = await tx<{ id: string; team_id: string; email: string }[]>`
    select u.id, u.team_id, u.email
    from users u join staff_profiles sp on sp.user_id = u.id
    where u.active and sp.active and u.role = 'Admin' and u.team_id is not null
      and u.email is not null
    limit 1
  `;
  if (!staff) throw new Error("Stabilization integration tests need an active seeded Admin.");
  const [company] = await tx<{ id: string }[]>`
    insert into companies (
      company_name, cr_number, br_number, incorporation_date, annual_return_basis_date,
      registered_office, company_secretary, assigned_owner_id, assigned_team_id, data_origin
    ) values (
      'Stabilization Audit Ltd', ${`AUD-${randomUUID()}`}, ${`BR-${randomUUID()}`},
      '2020-01-01', '2026-01-01', 'Audit office', 'Audit secretary',
      ${staff.id}, ${staff.team_id}, 'client'
    ) returning id
  `;
  return { companyId: company.id, ownerId: staff.id, teamId: staff.team_id, email: staff.email };
}

describe.skipIf(!databaseUrl)("stabilization audit regressions", () => {
  const INTEGRATION_TEST_TIMEOUT_MS = 30_000;

  it(
    "redacts a legacy recipient from idempotency keys without changing unrelated keys",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const repository = createNotificationOutboxRepository({ sql: tx });
        const email = "redaction-target@example.test";
        const rawKey = `notification:${fixture.companyId}:none:email:sla_warning:${email}`;
        const row = await repository.enqueue({
          companyId: fixture.companyId,
          channel: "email",
          notificationType: "sla_warning",
          recipient: email,
          payload: { subject: "Audit", body: "Audit" },
          idempotencyKey: rawKey,
        });
        const untouchedKey = `follow-up:${randomUUID()}`;
        const untouched = await repository.enqueue({
          companyId: fixture.companyId,
          channel: "email",
          notificationType: "follow_up",
          recipient: email,
          payload: {},
          idempotencyKey: untouchedKey,
        });
        const past = new Date(Date.now() - 60_000).toISOString();
        await tx`
          update notification_outbox
          set status = 'cancelled', retention_until = ${past}
          where id = any(${[row.id, untouched.id]}::uuid[])
        `;

        const result = await repository.redactExpired(new Date().toISOString());
        expect(result.redacted).toBeGreaterThanOrEqual(2);
        const stored = await tx<{ idempotency_key: string; recipient: string | null }[]>`
          select idempotency_key, recipient from notification_outbox
          where id = any(${[row.id, untouched.id]}::uuid[])
        `;
        const byKey = new Map(stored.map((entry) => [entry.idempotency_key, entry]));
        const transformed = stored.find((entry) => entry.idempotency_key !== untouchedKey);
        expect(transformed).toMatchObject({ recipient: null });
        expect(transformed!.idempotency_key).toMatch(
          new RegExp(`^notification:${fixture.companyId}:none:email:sla_warning:[0-9a-f]{64}$`),
        );
        expect(transformed!.idempotency_key).not.toBe(rawKey);
        expect(byKey.get(untouchedKey)).toMatchObject({ recipient: null });
        expect([...byKey.keys()].join("\n")).not.toContain(email);
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses the dispatch marker and cancels an unstarted row when suppression arrives after claim",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const repository = createNotificationOutboxRepository({ sql: tx });
        const now = new Date().toISOString();
        const row = await repository.enqueue({
          companyId: fixture.companyId,
          channel: "email",
          notificationType: "work_item_sla_warning",
          recipient: "late-complaint@example.test",
          payload: { subject: "SLA", body: "SLA" },
        });
        await tx`update notification_outbox set next_attempt_at = ${now} where id = ${row.id}`;
        const claimed = (await repository.claimDue(now, 50)).find((entry) => entry.id === row.id);
        expect(claimed).toBeTruthy();

        await tx`
          insert into notification_email_suppressions
            (email, reason, provider_event_id, provider_message_id)
          values ('late-complaint@example.test', 'complaint', ${randomUUID()}, ${randomUUID()})
        `;
        expect(
          await repository.markDispatchStarted(row.id, {
            attemptCount: claimed!.attemptCount,
          }),
        ).toBe(false);
        expect((await repository.cancelSuppressedRecipients(now)).cancelled).toBeGreaterThanOrEqual(
          1,
        );
        const [stored] = await tx<{ status: string; last_error_code: string | null }[]>`
          select status, last_error_code from notification_outbox where id = ${row.id}
        `;
        expect(stored).toEqual({
          status: "cancelled",
          last_error_code: "recipient_suppressed",
        });
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "does not deliver a processing row after the stale cutoff and refuses direct stale claims",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const repository = createNotificationOutboxRepository({ sql: tx });
        const now = new Date();
        const row = await repository.enqueue({
          companyId: fixture.companyId,
          channel: "email",
          notificationType: "work_item_sla_warning",
          recipient: "stale@example.test",
          payload: {},
        });
        await tx`update notification_outbox set next_attempt_at = ${now.toISOString()} where id = ${row.id}`;
        await repository.claimDue(now.toISOString(), 50);

        const later = new Date(now.getTime() + 8 * 86_400_000).toISOString();
        expect(
          await repository.supersedeStaleNotifications?.(
            later,
            new Date(now.getTime() + 86_400_000).toISOString(),
          ),
        ).toMatchObject({ superseded: expect.any(Number) });
        expect((await repository.claimDue(later, 500)).map((entry) => entry.id)).not.toContain(
          row.id,
        );
        const [stored] = await tx<{ status: string; last_error_code: string | null }[]>`
          select status, last_error_code from notification_outbox where id = ${row.id}
        `;
        expect(stored).toEqual({ status: "cancelled", last_error_code: "stale-superseded" });

        const old = new Date(now.getTime() - 30 * 86_400_000).toISOString();
        const stalePending = await repository.enqueue({
          companyId: fixture.companyId,
          channel: "email",
          notificationType: "work_item_sla_warning",
          recipient: "old-pending@example.test",
          payload: {},
        });
        await tx`
          update notification_outbox
          set created_at = ${old}, next_attempt_at = ${old}
          where id = ${stalePending.id}
        `;
        expect(
          (await repository.claimDue(now.toISOString(), 500)).map((entry) => entry.id),
        ).not.toContain(stalePending.id);
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "keeps an automated reminder unknown when WOZTELL accepted it without an id",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const annual = createAnnualReturnRepository({ sql: tx });
        const [filing] = await tx<{ id: string }[]>`
          insert into annual_return_cases (
            company_id, return_year, made_up_date, filing_due_date, current_status,
            owner_id, reminders_sent
          ) values (
            ${fixture.companyId}, 2026, current_date, current_date + 20,
            'Client reminder sent', ${fixture.ownerId}, 1
          ) returning id
        `;
        await tx`
          update companies set reminder_activation_id = gen_random_uuid()
          where id = ${fixture.companyId}
        `;
        const outbox = await enqueueNotification(tx, {
          companyId: fixture.companyId,
          channel: "whatsapp",
          notificationType: "annual_return_reminder_1_month",
          recipient: "+85290000001",
          idempotencyKey: `annual-return-reminder:${filing.id}:1_month:whatsapp:${await notificationRecipientKey("+85290000001")}`,
          payload: { caseId: filing.id, milestone: "1_month", whatsappMessageId: "wa-unknown" },
        });
        await tx`
          update notification_outbox
          set status = 'failed', attempt_count = max_attempts,
              last_error_code = 'woztell_accepted_without_message_id',
              last_error_message = 'WOZTELL accepted the send but returned no message ID.'
          where id = ${outbox.id}
        `;

        await annual.reconcileFailedReminders(new Date().toISOString());

        const events = await tx<{ event_type: string }[]>`
          select event_type from timeline_events where metadata->>'outboxId' = ${outbox.id}
        `;
        expect(events.map((event) => event.event_type)).toContain(
          "annual_return_reminder_outcome_unknown",
        );
        expect(events.map((event) => event.event_type)).not.toContain(
          "annual_return_reminder_failed",
        );
        const [stored] = await tx<{ reminders_sent: number; current_status: string }[]>`
          select reminders_sent, current_status from annual_return_cases where id = ${filing.id}
        `;
        expect(stored).toEqual({ reminders_sent: 1, current_status: "Client reminder sent" });
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "retries stored-object deletion after a failed attempt and records completion",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const documents = createDocumentRepository({ sql: tx });
        const now = new Date().toISOString();
        const expiredAt = new Date(Date.now() - 60_000).toISOString();
        const objectKey = `documents/cleanup-${randomUUID()}`;
        const intent = await documents.createUploadIntent({
          companyId: fixture.companyId,
          requestedByAuthUserId: "cleanup-audit",
          category: "other",
          fileName: "cleanup.pdf",
          contentType: "application/pdf",
          expectedSizeBytes: 4,
          checksum: "a".repeat(64),
          objectKey,
          expiresAt: expiredAt,
        });

        await expect(
          cleanupExpiredUploadObjects(
            documents,
            () => ({
              delete: async () => {
                throw new Error("storage unavailable");
              },
            }),
            now,
          ),
        ).rejects.toBeInstanceOf(UploadCleanupIncompleteError);
        const [failed] = await tx<{ status: string; object_deleted_at: Date | null }[]>`
          select status, object_deleted_at from document_upload_intents where id = ${intent.id}
        `;
        expect(failed.status).toBe("expired");
        expect(failed.object_deleted_at).toBeNull();

        const deletedKeys: string[] = [];
        const second = await cleanupExpiredUploadObjects(
          documents,
          () => ({
            delete: async (key) => {
              deletedKeys.push(key);
            },
          }),
          now,
        );
        expect(deletedKeys).toContain(objectKey);
        expect(second).toMatchObject({ deleted: 1, failed: 0 });
        const [cleaned] = await tx<{ object_deleted_at: Date | null }[]>`
          select object_deleted_at from document_upload_intents where id = ${intent.id}
        `;
        expect(cleaned.object_deleted_at).not.toBeNull();

        await cleanupExpiredUploadObjects(
          documents,
          () => ({
            delete: async () => {
              throw new Error("must not delete twice");
            },
          }),
          now,
        );
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "cancels queued service reminders on cancellation and renewal",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const [clock] = await tx<{ today: string }[]>`select current_date::text as today`;
        await tx`
          insert into company_contacts (company_id, name, role, email, is_primary)
          values (${fixture.companyId}, 'Renewal Contact', 'Director', 'renewal@example.test', true)
        `;
        await tx`
          update companies set reminder_activation_id = gen_random_uuid()
          where id = ${fixture.companyId}
        `;
        const subscriptions = createServiceSubscriptionRepository({
          sql: tx,
          reminderChannels: { email: true, whatsapp: false },
        });
        const first = await subscriptions.addSubscription({
          companyId: fixture.companyId,
          serviceType: "secretary",
          fee: 100,
          renewalDate: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
          actorId: fixture.ownerId,
        });
        const second = await subscriptions.addSubscription({
          companyId: fixture.companyId,
          serviceType: "registered_office",
          fee: 100,
          renewalDate: new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
          actorId: fixture.ownerId,
        });

        await subscriptions.evaluateReminders(clock.today);
        const queued = await tx<{ id: string }[]>`
          select id from notification_outbox
          where company_id = ${fixture.companyId}
            and notification_type like 'service_subscription_reminder_%'
        `;
        expect(queued).toHaveLength(2);

        await subscriptions.cancelSubscription({
          subscriptionId: first.id,
          companyId: fixture.companyId,
          actorId: fixture.ownerId,
        });
        await subscriptions.renewSubscription({
          subscriptionId: second.id,
          companyId: fixture.companyId,
          actorId: fixture.ownerId,
          expectedRenewalDate: second.renewalDate,
        });

        const stored = await tx<{ status: string; last_error_code: string | null }[]>`
          select status, last_error_code from notification_outbox
          where id = any(${queued.map((entry) => entry.id)}::uuid[])
        `;
        expect(stored).toEqual([
          { status: "cancelled", last_error_code: "subscription_changed" },
          { status: "cancelled", last_error_code: "subscription_changed" },
        ]);
        const claimed = await createNotificationOutboxRepository({ sql: tx }).claimDue(
          new Date().toISOString(),
          500,
        );
        expect(claimed.map((entry) => entry.id)).not.toEqual(
          expect.arrayContaining(queued.map((entry) => entry.id)),
        );
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "commits SLA escalation state while the paused pilot blocks alerts",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const items = createWorkItemRepository({ sql: tx });
        const insertItem = async (label: string, returnYear: number) => {
          const [filing] = await tx<{ id: string }[]>`
            insert into annual_return_cases (
              company_id, return_year, made_up_date, filing_due_date, current_status, owner_id
            ) values (
              ${fixture.companyId}, ${returnYear}, current_date, current_date + 42,
              'Upcoming', ${fixture.ownerId}
            ) returning id
          `;
          return tx<{ id: string }[]>`
            insert into work_items (
              company_id, case_type, annual_return_case_id, source_event_key,
              source_event_type, work_type, title, owner_id, team_id,
              sla_policy_version_id, sla_started_at, sla_warning_at, sla_due_at
            )
            select ${fixture.companyId}, 'annual_return', ${filing.id}, ${`stabilization-${label}-${randomUUID()}`},
              'stabilization', work_type, ${label}, ${fixture.ownerId}, ${fixture.teamId},
              id, now() - interval '2 hours', now() - interval '1 hour', now() + interval '1 hour'
            from sla_policies where active limit 1
            returning id
          `;
        };
        const now = new Date().toISOString();
        vi.stubEnv("KOSSILON_OPERATING_PROFILE", "email-first-pilot");
        const [pilotItem] = await insertItem("pilot SLA", 2026);
        await expect(items.evaluateEscalations(now)).resolves.toBeDefined();
        const [pilotState] = await tx<{ escalation_state: string }[]>`
          select escalation_state from work_items where id = ${pilotItem.id}
        `;
        expect(pilotState.escalation_state).toBe("warning");
        const [pilotEvents] = await tx<{ count: number }[]>`
          select count(*)::int as count from escalation_events where work_item_id = ${pilotItem.id}
        `;
        expect(pilotEvents.count).toBe(1);
        const [pilotAlerts] = await tx<{ count: number }[]>`
          select count(*)::int as count from notification_outbox where work_item_id = ${pilotItem.id}
        `;
        expect(pilotAlerts.count).toBe(0);

        vi.stubEnv("KOSSILON_OPERATING_PROFILE", "standard");
        const [standardItem] = await insertItem("standard SLA", 2025);
        await items.evaluateEscalations(now);
        const [standardAlerts] = await tx<{ count: number }[]>`
          select count(*)::int as count from notification_outbox where work_item_id = ${standardItem.id}
        `;
        expect(standardAlerts.count).toBe(1);
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses new uploads and finalization after the filing becomes completed while preserving replay",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const documents = createDocumentRepository({ sql: tx });
        const makeFiling = async (returnYear: number) => {
          const [filing] = await tx<{ id: string }[]>`
            insert into annual_return_cases (
              company_id, return_year, made_up_date, filing_due_date, current_status, owner_id
            ) values (
              ${fixture.companyId}, ${returnYear}, current_date, current_date + 42,
              'Documents pending', ${fixture.ownerId}
            ) returning id
          `;
          const [item] = await tx<{ id: string }[]>`
            insert into annual_return_checklist_items (case_id, item_label, required, due_date)
            values (${filing.id}, 'Optional upload', false, current_date) returning id
          `;
          return { caseId: filing.id, itemId: item.id };
        };
        const input = (filing: { caseId: string; itemId: string }) => ({
          companyId: fixture.companyId,
          caseId: filing.caseId,
          checklistItemId: filing.itemId,
          requestedByAuthUserId: "upload-audit",
          category: "other" as const,
          fileName: "audit.pdf",
          contentType: "application/pdf",
          expectedSizeBytes: 4,
          checksum: "a".repeat(64),
          objectKey: `documents/audit-${randomUUID()}`,
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        });

        const late = await makeFiling(2026);
        const pending = await documents.createUploadIntent(input(late));
        await tx`
          update annual_return_cases
          set current_status = 'Completed', locked_at = now(), completed_at = now()
          where id = ${late.caseId}
        `;
        await expect(
          documents.finalizeUploadIntent({
            intentId: pending.id,
            uploadedBy: fixture.ownerId,
            source: "staff",
          }),
        ).rejects.toThrow(/Completed annual return cases are locked/);
        await expect(documents.createUploadIntent(input(late))).rejects.toThrow(/locked/);
        const [unchanged] = await tx<{ documents: number; status: string }[]>`
          select
            (select count(*)::int from documents where case_id = ${late.caseId}) as documents,
            (select status from annual_return_checklist_items where id = ${late.itemId}) as status
        `;
        expect(unchanged).toEqual({ documents: 0, status: "Missing" });

        const replay = await makeFiling(2025);
        const committedIntent = await documents.createUploadIntent(input(replay));
        const committed = await documents.finalizeUploadIntent({
          intentId: committedIntent.id,
          uploadedBy: fixture.ownerId,
          source: "staff",
        });
        await tx`
          update annual_return_cases
          set current_status = 'Completed', locked_at = now(), completed_at = now()
          where id = ${replay.caseId}
        `;
        await expect(
          documents.finalizeUploadIntent({
            intentId: committedIntent.id,
            uploadedBy: fixture.ownerId,
            source: "staff",
          }),
        ).resolves.toMatchObject({ id: committed.id });
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "does not seed or confirm parties on a completed filing",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const annual = createAnnualReturnRepository({ sql: tx });
        const [filing] = await tx<{ id: string }[]>`
          insert into annual_return_cases (
            company_id, return_year, made_up_date, filing_due_date, current_status,
            owner_id, locked_at, completed_at
          ) values (
            ${fixture.companyId}, 2026, current_date - 60, current_date - 18,
            'Completed', ${fixture.ownerId}, now(), now()
          ) returning id
        `;
        await tx`
          insert into officers (company_id, officer_type, name, appointment_date)
          values (${fixture.companyId}, 'director', 'Late Officer', current_date)
        `;
        await expect(annual.syncCasePartiesFromOfficers(filing.id)).resolves.toEqual({
          created: 0,
        });
        expect(await annual.listCaseParties(filing.id)).toEqual([]);
        const [party] = await tx<{ id: string }[]>`
          insert into case_parties (case_id, party_type, display_name)
          values (${filing.id}, 'director', 'Manual Pending Party') returning id
        `;
        await expect(
          annual.confirmCaseParty({
            caseId: filing.id,
            partyId: party.id,
            confirmedByUserId: fixture.ownerId,
          }),
        ).rejects.toThrow(/Completed annual return cases are locked/);
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "refuses an illegal jump straight to Completed even when every blocker is satisfied",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const annual = createAnnualReturnRepository({ sql: tx });
        const [filing] = await tx<{ id: string }[]>`
          insert into annual_return_cases (
            company_id, return_year, made_up_date, filing_due_date, current_status,
            owner_id, filing_reference
          ) values (
            ${fixture.companyId}, 2026, current_date, current_date + 42,
            'Payment received', ${fixture.ownerId}, 'Audit-Ref'
          ) returning id
        `;
        const evidence = await tx<{ id: string; file_type: string }[]>`
          insert into documents (
            company_id, case_id, file_type, file_name, storage_url, upload_source,
            verification_status, verified_by, verified_at
          )
          select ${fixture.companyId}, ${filing.id}, kind, kind || '.pdf', kind,
            'staff', 'verified', ${fixture.ownerId}, now()
          from unnest(array['payment-proof','filing-confirmation','annual-return-evidence']) as kind
          returning id, file_type
        `;
        const byType = Object.fromEntries(evidence.map((row) => [row.file_type, row.id]));
        await tx`
          update annual_return_cases
          set confirmation_document_id = ${byType["filing-confirmation"]}
          where id = ${filing.id}
        `;
        await tx`
          insert into payments (
            company_id, case_id, invoice_number, amount, status, due_date, paid_at,
            payment_proof_document_id
          ) values (
            ${fixture.companyId}, ${filing.id}, 'audit-invoice', 100, 'Payment received',
            current_date, now(), ${byType["payment-proof"]}
          )
        `;
        await tx`
          insert into annual_return_checklist_items (
            case_id, item_label, due_date, status, received_at, verified_at, document_id
          ) values (
            ${filing.id}, 'Audit proof', current_date, 'Verified', now(), now(),
            ${byType["annual-return-evidence"]}
          )
        `;
        const current = await annual.getCase(filing.id);
        expect(current?.currentStatus).toBe("Payment received");
        await expect(annual.getCaseAccess(filing.id)).resolves.toEqual({
          companyTeamId: fixture.teamId,
          ownerId: fixture.ownerId,
          reviewerId: null,
          remindersSent: 0,
        });
        expect(() => assertAnnualReturnStatusActionAllowed(current!, "Completed")).toThrow(
          /Cannot move from Payment received to Completed/,
        );
        await expect(annual.updateStatus(filing.id, "Completed", fixture.ownerId)).rejects.toThrow(
          /Cannot move from Payment received to Completed/,
        );
        const [stored] = await tx<{ current_status: string; locked_at: Date | null }[]>`
          select current_status, locked_at from annual_return_cases where id = ${filing.id}
        `;
        expect(stored).toEqual({ current_status: "Payment received", locked_at: null });
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "does not advance incorporation filing when required documents are still pending",
    async () => {
      await rolledBack(async (tx) => {
        const fixture = await baseFixture(tx);
        const incorporation = createIncorporationRepository({ sql: tx });
        const [filing] = await tx<{ id: string }[]>`
          insert into incorporation_cases (
            proposed_company_name_en, proposed_registered_office, proposed_company_secretary,
            registered_capital, business_nature, status, owner_id, team_id, target_completion_date
          ) values (
            'Stabilization Incorporation Limited', 'Audit office', 'Audit secretary',
            10000, 'Trading', 'Ready to file', ${fixture.ownerId}, ${fixture.teamId},
            current_date + 2
          ) returning id
        `;
        await tx`
          insert into incorporation_checklist_items (case_id, item_label, required, status)
          values (${filing.id}, 'Required document', true, 'Missing')
        `;
        await expect(
          incorporation.updateCaseStatus({
            caseId: filing.id,
            status: "Filed with Registrar",
            actorId: fixture.ownerId,
          }),
        ).rejects.toThrow(/未核對/);
        const [stored] = await tx<{ status: string }[]>`
          select status from incorporation_cases where id = ${filing.id}
        `;
        expect(stored.status).toBe("Ready to file");
      });
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
