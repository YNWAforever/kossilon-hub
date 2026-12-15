import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient, type SqlClient } from "@/server/db/client";
import type { AuthenticatedActor } from "@/features/auth/types";
import { createNotificationOutboxRepository } from "@/features/notifications/outbox";
import { createTrustRepository } from "./repository";

const databaseUrl = process.env.TEST_DATABASE_URL;
const shared = (databaseUrl ? createSqlClient(databaseUrl, { max: 1 }) : null) as SqlClient | null;
const INTEGRATION_TIMEOUT_MS = 30_000;

afterAll(async () => {
  await shared?.end();
});

describe.skipIf(!databaseUrl)("trust reminder safety and emergency pause", () => {
  it(
    "cancels every unstarted scheduled customer reminder for current Admins only and preserves other messages",
    async () => {
      const rollback = new Error("discard fictional trust fixture");
      await expect(
        shared!.begin(async (tx) => {
          const repository = createTrustRepository(tx);
          const team = randomUUID();
          const adminId = randomUUID();
          const managerId = randomUUID();
          const staffId = randomUUID();
          const auth = (id: string) => `fictional-trust:${id}`;
          await tx`insert into teams(id,name) values(${team},${"Trust " + team})`;
          for (const [id, role] of [
            [adminId, "Admin"],
            [managerId, "Manager"],
            [staffId, "Staff"],
          ] as const) {
            await tx`insert into users(id,name,email,role,team_id,active)
              values(${id},${"Fictional " + role},${id + "@example.invalid"},${role},${team},true)`;
            await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id,active)
              values(${id},${auth(id)},${role},${team},true)`;
          }
          const actors = {
            admin: {
              authUserId: auth(adminId),
              userId: adminId,
              role: "Admin",
              teamId: team,
              active: true,
            } satisfies AuthenticatedActor,
            manager: {
              authUserId: auth(managerId),
              userId: managerId,
              role: "Manager",
              teamId: team,
              active: true,
            } satisfies AuthenticatedActor,
            staff: {
              authUserId: auth(staffId),
              userId: staffId,
              role: "Staff",
              teamId: team,
              active: true,
            } satisfies AuthenticatedActor,
          };
          async function company(suffix: string, activeReminders: boolean) {
            const id = randomUUID();
            const registration = `T${randomUUID().replaceAll("-", "").slice(0, 14)}`;
            await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id)
              values(${id},${"Fictional Trust " + suffix},${registration},${registration},'2020-01-01','2026-01-01','Fictional office','Fictional secretary',${adminId},${team})`;
            if (!activeReminders) return { id, revision: "0" };
            const [row] = await tx<{ reminder_revision: string }[]>`
              update companies set reminder_activation_id=gen_random_uuid()
              where id=${id} returning reminder_revision::text`;
            return { id, revision: row.reminder_revision };
          }
          const a = await company("Alpha", true);
          const b = await company("Beta", true);
          await company("Paused", false);
          const now = new Date(Date.now() + 60_000).toISOString();
          const outbox = createNotificationOutboxRepository({ sql: tx });
          async function enqueue(
            companyId: string,
            notificationType: string,
            state: "pending" | "retry" | "claimed-unstarted" | "in-flight" | "exhausted" | "manual",
          ) {
            const id = await outbox.enqueue({
              companyId,
              channel: "email",
              notificationType,
              idempotencyKey: `fictional-trust:${randomUUID()}`,
              recipient: "fictional-owner@example.invalid",
              payload: { reference: "fictional-trust-test", caseId: randomUUID() },
            });
            if (state === "retry")
              await tx`update notification_outbox set status='failed',attempt_count=1,next_attempt_at=${now}
                where id=${id.id}`;
            if (state === "claimed-unstarted")
              await tx`update notification_outbox set status='processing',attempt_count=1
                where id=${id.id}`;
            if (state === "in-flight")
              await tx`update notification_outbox set status='processing',attempt_count=1,
                dispatch_started_attempt=1 where id=${id.id}`;
            if (state === "exhausted")
              await tx`update notification_outbox set status='failed',attempt_count=5,max_attempts=5
                where id=${id.id}`;
            return id.id;
          }
          const queuedIds = [
            await enqueue(a.id, "annual_return_reminder_1_month", "pending"),
            await enqueue(a.id, "annual_return_reminder_2_week", "retry"),
            await enqueue(a.id, "annual_return_reminder_1_week", "claimed-unstarted"),
            await enqueue(b.id, "service_subscription_reminder_1_month", "pending"),
          ];
          const inFlightId = await enqueue(
            a.id,
            "service_subscription_reminder_2_week",
            "in-flight",
          );
          const manualId = await enqueue(a.id, "staff_deadline_alert", "manual");
          const exhaustedId = await enqueue(
            b.id,
            "service_subscription_reminder_1_week",
            "exhausted",
          );
          expect(await repository.reminderSafety()).toEqual({
            activeCompanies: 2,
            queuedUnstartedReminders: 4,
            inFlightReminders: 1,
            cancelledByPause: 0,
          });

          await expect(repository.pauseAllCompanyReminders(actors.manager)).rejects.toThrow(
            /Forbidden/,
          );
          await expect(repository.pauseAllCompanyReminders(actors.staff)).rejects.toThrow(
            /Forbidden/,
          );
          await expect(
            repository.pauseAllCompanyReminders({ ...actors.admin, authUserId: "wrong-auth" }),
          ).rejects.toThrow(/Forbidden/);
          await expect(
            repository.pauseAllCompanyReminders({ ...actors.admin, active: false }),
          ).rejects.toThrow(/Forbidden/);
          expect((await repository.reminderSafety()).activeCompanies).toBe(2);

          expect(await repository.pauseAllCompanyReminders(actors.admin)).toEqual({
            pausedCompanies: 2,
            cancelledQueuedReminders: 4,
            inFlightRemindersNotCancelled: 1,
          });
          const after = await repository.reminderSafety();
          expect(after).toEqual({
            activeCompanies: 0,
            queuedUnstartedReminders: 0,
            inFlightReminders: 1,
            cancelledByPause: 4,
          });
          const companies = await tx<
            { id: string; reminder_activation_id: string | null; reminder_revision: string }[]
          >`select id,reminder_activation_id,reminder_revision::text from companies
            where id=any(${[a.id, b.id]}::uuid[]) order by id`;
          expect(companies).toHaveLength(2);
          for (const row of companies)
            expect(row).toMatchObject({
              reminder_activation_id: null,
              reminder_revision: String(Number(row.id === a.id ? a.revision : b.revision) + 1),
            });
          const rows = await tx<
            {
              id: string;
              status: string;
              last_error_code: string | null;
              last_error_message: string | null;
              dispatch_started_attempt: number | null;
            }[]
          >`select id,status,last_error_code,last_error_message,dispatch_started_attempt
            from notification_outbox where id=any(${[...queuedIds, inFlightId, manualId, exhaustedId]}::uuid[])`;
          for (const id of queuedIds) {
            expect(rows.find((row) => row.id === id)).toMatchObject({
              status: "cancelled",
              last_error_code: "company_reminders_paused",
              last_error_message: "Company automation paused",
            });
          }
          expect(rows.find((row) => row.id === inFlightId)).toMatchObject({
            status: "processing",
            dispatch_started_attempt: 1,
          });
          expect(rows.find((row) => row.id === manualId)).toMatchObject({ status: "pending" });
          expect(rows.find((row) => row.id === exhaustedId)).toMatchObject({ status: "failed" });

          const events = await tx<
            {
              company_id: string;
              actor_type: string;
              actor_id: string;
              description: string;
              metadata: Record<string, unknown>;
            }[]
          >`select company_id,actor_type,actor_id,description,metadata from timeline_events
            where company_id=any(${[a.id, b.id]}::uuid[]) and event_type='company_reminders_paused' order by company_id`;
          expect(events).toHaveLength(2);
          for (const event of events) {
            expect(event).toMatchObject({ actor_type: "user", actor_id: adminId });
            expect(event.description).toContain("全域");
            expect(JSON.stringify(event)).not.toContain("fictional-owner@example.invalid");
          }
          expect(events.find((event) => event.company_id === a.id)?.metadata).toEqual({
            scope: "global_kill_switch",
            cancelledQueuedReminders: 3,
            inFlightRemindersNotCancelled: 1,
          });
          expect(events.find((event) => event.company_id === b.id)?.metadata).toEqual({
            scope: "global_kill_switch",
            cancelledQueuedReminders: 1,
            inFlightRemindersNotCancelled: 0,
          });
          expect(await repository.pauseAllCompanyReminders(actors.admin)).toEqual({
            pausedCompanies: 0,
            cancelledQueuedReminders: 0,
            inFlightRemindersNotCancelled: 0,
          });
          const [eventCount] = await tx<
            { count: number }[]
          >`select count(*)::int count from timeline_events
              where company_id=any(${[a.id, b.id]}::uuid[]) and event_type='company_reminders_paused'`;
          expect(eventCount.count).toBe(2);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TIMEOUT_MS,
  );
});
