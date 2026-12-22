import "dotenv/config";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createNotificationOutboxRepository, enqueueNotification } from "./outbox";
import { createNotificationDispatcher } from "./dispatcher";

const databaseUrl = process.env.TEST_DATABASE_URL;
const INTEGRATION_TEST_TIMEOUT_MS = 30_000;

const TEST_KEY_PREFIX = "outbox-integration:";

let testSql: SqlClient | undefined;

function sqlForTests(): SqlClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required for outbox integration tests.");
  testSql ??= createSqlClient(databaseUrl, { max: 1 });
  return testSql;
}

async function seededCompanyId(sql: SqlClient): Promise<string> {
  const rows = await sql<
    { id: string }[]
  >`select id from companies order by created_at asc limit 1`;
  if (!rows[0]) throw new Error("Outbox integration tests need a seeded company.");
  return rows[0].id;
}

/**
 * The retention pass is the only code in this change set that rewrites rows on a
 * schedule, and every other test covering it asserts on source text — which would
 * keep passing if the SQL were wrong. This exercises it against a real database.
 *
 * It exists because an earlier draft of the pass DELETEd rows instead of redacting
 * them. Both shapes satisfy a string assertion; only one satisfies the schema's
 * redaction constraint and leaves the firm's audit trail intact.
 */

/**
 * claimDue is database-wide and mutating: it claims whatever is due, sets it to
 * 'processing' and increments attempt_count. Calling it directly from a test both
 * depends on rows this test did not create and corrupts rows other tests do rely
 * on. Running it inside a transaction that always rolls back keeps the assertion
 * honest without touching anything.
 */
async function claimedIdsWithoutCommitting(sql: SqlClient, limit = 50): Promise<string[]> {
  let ids: string[] = [];
  try {
    await sql.begin(async (tx) => {
      const repository = createNotificationOutboxRepository({ sql: tx });
      ids = (await repository.claimDue(new Date().toISOString(), limit)).map((row) => row.id);
      throw new Error("rollback");
    });
  } catch (error) {
    if (!(error instanceof Error) || error.message !== "rollback") throw error;
  }
  return ids;
}

describe.skipIf(!databaseUrl)("notification outbox retention against Postgres", () => {
  it("claims only the channels allowed by the operating profile", async () => {
    const rollback = new Error("owned channel-filter rollback");
    await expect(
      sqlForTests().begin(async (tx) => {
        const [company] = await tx<{ id: string }[]>`
          select id from companies order by created_at asc limit 1`;
        expect(company).toBeTruthy();
        const companyId = company.id;
        await tx`update companies set data_origin='client' where id=${companyId}`;
        await tx`update notification_outbox set next_attempt_at=now()+interval '1 day' where status in ('pending','processing')`;
        const repository = createNotificationOutboxRepository({ sql: tx });
        const common = {
          companyId,
          notificationType: "sla_warning",
          recipient: "audit@example.test",
          payload: { subject: "Channel filter test" },
        };
        const email = await repository.enqueue({
          ...common,
          channel: "email",
          idempotencyKey: TEST_KEY_PREFIX + "channel-email-" + crypto.randomUUID(),
        });
        const whatsapp = await repository.enqueue({
          ...common,
          channel: "whatsapp",
          recipient: "+85290000001",
          idempotencyKey: TEST_KEY_PREFIX + "channel-whatsapp-" + crypto.randomUUID(),
        });
        await tx`
          update notification_outbox set next_attempt_at='2026-01-01'::timestamptz
          where id=any(${[email.id, whatsapp.id]}::uuid[])`;

        expect(await repository.claimDue(new Date().toISOString(), 50, { channels: [] })).toEqual(
          [],
        );
        const claimed = await repository.claimDue(new Date().toISOString(), 50, {
          channels: ["email"],
        });
        expect(claimed.map((row) => row.id)).toEqual([email.id]);
        const rows = await tx<{ id: string; status: string; attempt_count: number }[]>`
          select id,status,attempt_count from notification_outbox
          where id=any(${[email.id, whatsapp.id]}::uuid[]) order by channel`;
        expect(rows).toEqual([
          { id: email.id, status: "processing", attempt_count: 1 },
          { id: whatsapp.id, status: "pending", attempt_count: 0 },
        ]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });

  it("settles an unknown WOZTELL outcome and never sends it on a second tick", async () => {
    const rollback = new Error("owned unknown send rollback");
    await expect(
      sqlForTests().begin(async (tx) => {
        const [company] = await tx<{ id: string }[]>`select id from companies order by id limit 1`;
        await tx`update companies set data_origin='client' where id=${company.id}`;
        // Claims are database-wide; isolate the owned row within the rollback.
        await tx`update notification_outbox set next_attempt_at=now()+interval '1 day' where status in ('pending','processing')`;
        const repository = createNotificationOutboxRepository({ sql: tx });
        const row = await repository.enqueue({
          companyId: company.id,
          channel: "whatsapp",
          notificationType: "annual_return_reminder",
          idempotencyKey: TEST_KEY_PREFIX + crypto.randomUUID(),
          recipient: "+85290000001",
          payload: { caseId: crypto.randomUUID() },
        });
        let sends = 0;
        const dispatcher = createNotificationDispatcher(repository, {
          dispatch: async () => {
            sends++;
            throw Object.assign(new Error("Owned acknowledgement lost"), {
              code: "dispatch_outcome_unknown",
              dispatchOutcomeUnknown: true,
            });
          },
        });
        await dispatcher.dispatchDue(new Date().toISOString(), 500);
        const [settled] = await tx<
          { status: string; last_error_code: string; attempt_count: number; max_attempts: number }[]
        >`select status,last_error_code,attempt_count,max_attempts from notification_outbox where id=${row.id}`;
        expect(settled).toMatchObject({
          status: "failed",
          last_error_code: "dispatch_outcome_unknown",
        });
        expect(settled.attempt_count).toBeGreaterThanOrEqual(settled.max_attempts);
        await dispatcher.dispatchDue(new Date(Date.now() + 60_000).toISOString(), 500);
        expect(sends).toBe(1);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
  it("calls a simulated transport only for client origin when all three have the same due time", async () => {
    const sql = sqlForTests();
    const companies = await sql<{ id: string }[]>`select id from companies order by id limit 3`;
    expect(companies).toHaveLength(3);
    const sent: string[] = [];
    let verified = false;
    try {
      await sql.begin(async (tx) => {
        const repository = createNotificationOutboxRepository({ sql: tx });
        const origins = ["client", "fixture", "historical"] as const;
        const ids: string[] = [];
        for (let i = 0; i < origins.length; i++) {
          await tx`update companies set data_origin=${origins[i]} where id=${companies[i].id}`;
          const row = await repository.enqueue({
            companyId: companies[i].id,
            channel: "email",
            notificationType: "sla_warning",
            idempotencyKey: TEST_KEY_PREFIX + "same-due-" + origins[i],
            recipient: "audit@example.test",
            payload: { subject: "Test" },
          });
          ids.push(row.id);
          await tx`update notification_outbox set next_attempt_at='2026-01-01'::timestamptz where id=${row.id}`;
        }
        const dispatcher = createNotificationDispatcher(repository, {
          dispatch: async (row) => {
            sent.push(row.id);
            return { delivery: "simulated" };
          },
        });
        await dispatcher.dispatchDue(new Date().toISOString(), 500);
        expect(sent).toEqual([ids[0]]);
        const rows = await tx<
          {
            id: string;
            status: string;
            delivery: string | null;
            provider_message_id: string | null;
          }[]
        >`select id,status,delivery,provider_message_id from notification_outbox where id=any(${ids}::uuid[])`;
        expect(rows.find((row) => row.id === ids[0])).toMatchObject({
          status: "sent",
          delivery: "simulated",
          provider_message_id: null,
        });
        expect(
          rows
            .filter((row) => row.id !== ids[0])
            .every((row) => row.status === "cancelled" && row.provider_message_id === null),
        ).toBe(true);
        verified = true;
        throw new Error("rollback");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "rollback") throw error;
    }
    expect(verified).toBe(true);
  });
  it("refuses the dispatch marker when origin changes after a client claim", async () => {
    const sql = sqlForTests();
    const companyId = await seededCompanyId(sql);
    let verified = false;
    try {
      await sql.begin(async (tx) => {
        await tx`update companies set data_origin='client' where id=${companyId}`;
        const repository = createNotificationOutboxRepository({ sql: tx });
        const row = await repository.enqueue({
          companyId,
          channel: "email",
          notificationType: "sla_warning",
          idempotencyKey: TEST_KEY_PREFIX + "origin-after-claim",
          recipient: "audit@example.test",
          payload: { subject: "Test" },
        });
        await tx`update notification_outbox set next_attempt_at=now()-interval '1 minute' where id=${row.id}`;
        const claimed = (await repository.claimDue(new Date().toISOString(), 500)).find(
          (candidate) => candidate.id === row.id,
        );
        expect(claimed).toBeDefined();
        await tx`update companies set data_origin='historical' where id=${companyId}`;
        expect(
          await repository.markDispatchStarted(row.id, { attemptCount: claimed!.attemptCount }),
        ).toBe(false);
        verified = true;
        throw new Error("rollback");
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== "rollback") throw error;
    }
    expect(verified).toBe(true);
  });
  afterEach(async () => {
    const sql = sqlForTests();
    await sql`delete from notification_outbox where idempotency_key like ${TEST_KEY_PREFIX + "%"}`;
  });

  afterAll(async () => {
    if (testSql) await testSql.end();
  });

  async function enqueue(
    sql: SqlClient,
    companyId: string,
    key: string,
    overrides: { status?: string; attemptCount?: number; retentionUntil?: string } = {},
  ): Promise<string> {
    const repository = createNotificationOutboxRepository({ sql });
    const record = await repository.enqueue({
      companyId,
      channel: "email",
      notificationType: "sla_warning",
      idempotencyKey: TEST_KEY_PREFIX + key,
      recipient: "staff@example.test",
      payload: { subject: "Annual return overdue" },
    });

    await sql`
      update notification_outbox
      set status = ${overrides.status ?? "sent"},
          attempt_count = ${overrides.attemptCount ?? 1},
          retention_until = ${overrides.retentionUntil ?? "2020-01-01T00:00:00.000Z"}
      where id = ${record.id}
    `;

    return record.id;
  }

  it(
    "redacts a settled row past retention without deleting it",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "settled");

      const result = await createNotificationOutboxRepository({ sql }).redactExpired(
        new Date().toISOString(),
      );
      expect(result.redacted).toBe(1);

      const rows = await sql<
        {
          id: string;
          recipient: string | null;
          payload: unknown;
          provider_message_id: string | null;
          last_error_code: string | null;
          last_error_message: string | null;
          redacted_at: Date | null;
          company_id: string;
          notification_type: string;
          status: string;
        }[]
      >`select * from notification_outbox where id = ${id}`;

      // The row survives — that is the whole point.
      expect(rows).toHaveLength(1);
      const row = rows[0];
      expect(row.redacted_at).not.toBeNull();
      expect(row.recipient).toBeNull();
      expect(row.payload).toBeNull();
      expect(row.provider_message_id).toBeNull();
      expect(row.last_error_code).toBeNull();
      expect(row.last_error_message).toBeNull();
      // ...and the audit facts survive with it.
      expect(row.company_id).toBe(companyId);
      expect(row.notification_type).toBe("sla_warning");
      expect(row.status).toBe("sent");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "leaves a pending notification alone however old its retention date",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "pending", { status: "pending", attemptCount: 0 });

      const result = await createNotificationOutboxRepository({ sql }).redactExpired(
        new Date().toISOString(),
      );
      expect(result.redacted).toBe(0);

      const rows = await sql<
        { recipient: string | null; redacted_at: Date | null }[]
      >`select recipient, redacted_at from notification_outbox where id = ${id}`;
      expect(rows[0].recipient).toBe("staff@example.test");
      expect(rows[0].redacted_at).toBeNull();
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "leaves a failed notification that still has attempts remaining",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "retrying", { status: "failed", attemptCount: 1 });

      const result = await createNotificationOutboxRepository({ sql }).redactExpired(
        new Date().toISOString(),
      );
      expect(result.redacted).toBe(0);

      const rows = await sql<
        { recipient: string | null }[]
      >`select recipient from notification_outbox where id = ${id}`;
      expect(rows[0].recipient).toBe("staff@example.test");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "redacts a failed notification that has exhausted its attempts",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      await enqueue(sql, companyId, "exhausted", { status: "failed", attemptCount: 5 });

      const result = await createNotificationOutboxRepository({ sql }).redactExpired(
        new Date().toISOString(),
      );
      expect(result.redacted).toBe(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "leaves a row whose retention date has not arrived",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      await enqueue(sql, companyId, "future", { retentionUntil: "2999-01-01T00:00:00.000Z" });

      const result = await createNotificationOutboxRepository({ sql }).redactExpired(
        new Date().toISOString(),
      );
      expect(result.redacted).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The hole the reclaim left behind: claimDue increments attempt_count when it
   * claims and its reclaim branch is gated on attempt_count < max_attempts, so a
   * row stranded on its FINAL attempt can never be reclaimed — and redaction
   * skips it because 'processing' is not settled. Stuck forever and invisible.
   */
  it(
    "finalises a row stranded on its last attempt so it stops being invisible",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "stranded-final", {
        status: "processing",
        attemptCount: 5,
      });
      // Older than the 15-minute visibility timeout.
      await sql`update notification_outbox set updated_at = now() - interval '1 hour' where id = ${id}`;

      const repository = createNotificationOutboxRepository({ sql });

      // Neither existing pass can touch it.
      expect(await claimedIdsWithoutCommitting(sql)).not.toContain(id);
      expect((await repository.redactExpired(new Date().toISOString())).redacted).toBe(0);

      expect((await repository.failStranded(new Date().toISOString())).failed).toBe(1);

      const rows = await sql<
        { status: string; last_error_code: string | null }[]
      >`select status, last_error_code from notification_outbox where id = ${id}`;
      expect(rows[0].status).toBe("failed");
      expect(rows[0].last_error_code).toBe("dispatch_stranded");

      // Now terminal, so retention can redact it.
      expect((await repository.redactExpired(new Date().toISOString())).redacted).toBe(1);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "leaves a processing row alone while it is still within the visibility timeout",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      await enqueue(sql, companyId, "in-flight", { status: "processing", attemptCount: 5 });

      const repository = createNotificationOutboxRepository({ sql });
      expect((await repository.failStranded(new Date().toISOString())).failed).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  // A stranded row that still has attempts left belongs to claimDue, not here.
  it(
    "leaves a stranded row that still has attempts remaining to the reclaim path",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const originRows = await sql<{ data_origin: string }[]>`
        select data_origin from companies where id = ${companyId}
      `;
      const wasFixture = originRows[0]?.data_origin === "fixture";

      const id = await enqueue(sql, companyId, "stranded-retryable", {
        status: "processing",
        attemptCount: 1,
      });
      await sql`update notification_outbox set updated_at = now() - interval '1 hour' where id = ${id}`;

      const repository = createNotificationOutboxRepository({ sql });
      expect((await repository.failStranded(new Date().toISOString())).failed).toBe(0);

      // The seeded company this row hangs off is fixture data, and claimDue now
      // refuses every fixture-origin row outright -- so leaving it as seeded
      // would make the reclaim assertion below pass or fail for the wrong
      // reason. Flip it to a client for the duration: the row under test is a
      // real client's stranded reminder, which is the case the reclaim exists
      // for. Restored in a `finally` so a failure here cannot leak into the
      // shared database.
      try {
        await sql`update companies set data_origin = 'client' where id = ${companyId}`;
        expect(await claimedIdsWithoutCommitting(sql, 500)).toContain(id);
      } finally {
        await sql`
          update companies set data_origin = ${wasFixture ? "fixture" : "client"}
          where id = ${companyId}
        `;
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The reclaim re-enters status='processing', and the terminal writes used to
   * match on that alone. So when a slow-but-alive dispatch and its reclaimer both
   * sent, whichever wrote first won and the other's write silently matched
   * nothing — while the dispatcher counted both as sent. The fence is the claimed
   * attempt_count.
   */
  it(
    "refuses a terminal write from a claim another run has superseded",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "fenced", { status: "processing", attemptCount: 1 });
      const repository = createNotificationOutboxRepository({ sql });

      // Run A holds attempt 1. Run B reclaims, taking the row to attempt 2.
      await sql`update notification_outbox set attempt_count = 2 where id = ${id}`;

      const sentAt = new Date().toISOString();
      expect(
        await repository.markSent(id, {
          providerMessageId: "wamid.stale",
          delivery: "provider",
          sentAt,
          attemptCount: 1,
        }),
      ).toBe(false);
      expect(
        await repository.markSent(id, {
          providerMessageId: "wamid.current",
          delivery: "provider",
          sentAt,
          attemptCount: 2,
        }),
      ).toBe(true);

      const rows = await sql<
        { provider_message_id: string | null; status: string }[]
      >`select provider_message_id, status from notification_outbox where id = ${id}`;
      expect(rows[0].status).toBe("sent");
      // The winning send is the one recorded, not whichever wrote last.
      expect(rows[0].provider_message_id).toBe("wamid.current");
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The column exists because provider_message_id IS NULL means three unrelated
   * things — never dispatched, redacted, or simulated — and only the third had no
   * positive record. Every other test of this change asserts on a mock's argument
   * or on source text, all of which pass just as happily if the SQL never writes
   * the column; this is the only one that proves the value reaches Postgres.
   */
  it(
    "persists how the dispatch was delivered, and keeps it through redaction",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const repository = createNotificationOutboxRepository({ sql });
      const sentAt = new Date().toISOString();

      const providerId = await enqueue(sql, companyId, "delivery-provider", {
        status: "processing",
        attemptCount: 1,
      });
      const simulatedId = await enqueue(sql, companyId, "delivery-simulated", {
        status: "processing",
        attemptCount: 1,
      });

      expect(
        await repository.markSent(providerId, {
          providerMessageId: "wamid.real-1",
          delivery: "provider",
          sentAt,
          attemptCount: 1,
        }),
      ).toBe(true);
      expect(
        await repository.markSent(simulatedId, {
          providerMessageId: null,
          delivery: "simulated",
          sentAt,
          attemptCount: 1,
        }),
      ).toBe(true);

      const rows = await sql<
        { id: string; delivery: string | null; provider_message_id: string | null }[]
      >`
        select id, delivery, provider_message_id from notification_outbox
        where id in (${providerId}, ${simulatedId})
      `;
      const byId = new Map(rows.map((row) => [row.id, row]));
      expect(byId.get(providerId)?.delivery).toBe("provider");
      expect(byId.get(providerId)?.provider_message_id).toBe("wamid.real-1");
      // The whole point: null id, yet unambiguously not a real send.
      expect(byId.get(simulatedId)?.delivery).toBe("simulated");
      expect(byId.get(simulatedId)?.provider_message_id).toBeNull();

      // Redaction strips provider_message_id, which is exactly when the null
      // becomes unreadable. delivery is not personal data and must survive, or
      // the record of whether a client was really contacted dies with it.
      expect((await repository.redactExpired(new Date().toISOString())).redacted).toBe(2);

      const redacted = await sql<{ id: string; delivery: string | null }[]>`
        select id, delivery from notification_outbox where id in (${providerId}, ${simulatedId})
      `;
      expect(new Map(redacted.map((row) => [row.id, row.delivery]))).toEqual(
        new Map([
          [providerId, "provider"],
          [simulatedId, "simulated"],
        ]),
      );
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  it(
    "fences the retry and failure writes the same way",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "fenced-retry", {
        status: "processing",
        attemptCount: 2,
      });
      const repository = createNotificationOutboxRepository({ sql });
      const input = { errorCode: "x", errorMessage: "y", now: new Date().toISOString() };

      expect(await repository.markRetry(id, { ...input, attemptCount: 1 })).toBe(false);
      expect(await repository.markFailed(id, { ...input, attemptCount: 1 })).toBe(false);
      expect(await repository.markRetry(id, { ...input, attemptCount: 2 })).toBe(true);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  // Without `redacted_at is null` the pass would rewrite the same rows every five
  // minutes forever, and could not use notification_outbox_retention_idx.
  it(
    "does not redact the same row twice",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      await enqueue(sql, companyId, "once");
      const repository = createNotificationOutboxRepository({ sql });

      expect((await repository.redactExpired(new Date().toISOString())).redacted).toBe(1);
      expect((await repository.redactExpired(new Date().toISOString())).redacted).toBe(0);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The plan's rule, against a real database: do not send customer reminders
   * during fixture replay.
   *
   * The seeded reference companies carry data_origin 'fixture'. Nothing enforced
   * this before -- the only thing between a seeded company and a live WhatsApp
   * message was that the seed happens not to create a company_contacts row.
   */
  it(
    "cancels a queued notification whose company is fixture data, and leaves a client's alone",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const repository = createNotificationOutboxRepository({ sql });

      const originRows = await sql<{ data_origin: string }[]>`
        select data_origin from companies where id = ${companyId}
      `;
      const wasFixture = originRows[0]?.data_origin === "fixture";

      const id = await enqueue(sql, companyId, "fixture-guard", {
        status: "pending",
        attemptCount: 0,
        retentionUntil: "2099-01-01T00:00:00.000Z",
      });
      await sql`update notification_outbox set next_attempt_at = now() - interval '1 minute' where id = ${id}`;

      // The restore is in a `finally`, and restores to the seed's own value
      // rather than the one read back. Outside a finally, any failed assertion
      // below left this seeded company flipped for every later test in the
      // shared database -- and restoring the read-back value would perpetuate a
      // corruption rather than repair it. The sibling test below already had
      // this shape; it was not applied here.
      try {
        await sql`update companies set data_origin = 'fixture' where id = ${companyId}`;
        const suppressed = await repository.cancelFixtureOriginNotifications(
          new Date().toISOString(),
        );
        expect(suppressed.cancelled).toBeGreaterThanOrEqual(1);

        const cancelled = await sql<{ status: string; last_error_code: string | null }[]>`
          select status, last_error_code from notification_outbox where id = ${id}
        `;
        expect(cancelled[0]).toMatchObject({
          status: "cancelled",
          last_error_code: "fixture-origin",
        });

        // And a client's row in the same state is untouched.
        await sql`update companies set data_origin = 'client' where id = ${companyId}`;
        const clientId = await enqueue(sql, companyId, "client-untouched", {
          status: "pending",
          attemptCount: 0,
          retentionUntil: "2099-01-01T00:00:00.000Z",
        });
        await sql`update notification_outbox set next_attempt_at = now() - interval '1 minute' where id = ${clientId}`;

        await repository.cancelFixtureOriginNotifications(new Date().toISOString());
        const untouched = await sql<{ status: string }[]>`
          select status from notification_outbox where id = ${clientId}
        `;
        expect(untouched[0].status).toBe("pending");
      } finally {
        await sql`
          update companies set data_origin = ${wasFixture ? "fixture" : "client"}
          where id = ${companyId}
        `;
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The guard runs at the head of the dispatch path, so anything that makes it
   * throw stops dispatch entirely -- and a redacted row never goes away, so it
   * would stop it on every tick, forever.
   *
   * notification_outbox_redaction_check requires last_error_code to be null once
   * redacted_at is set, and redactExpired settles 'failed' rows past retention,
   * which is squarely inside this guard's status filter. Writing 'fixture-origin'
   * onto one violated the constraint. Reproduced against Postgres before the fix.
   */
  it(
    "does not break on a fixture-origin row that retention already redacted",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const repository = createNotificationOutboxRepository({ sql });

      const originRows = await sql<{ data_origin: string }[]>`
        select data_origin from companies where id = ${companyId}
      `;
      const wasFixture = originRows[0]?.data_origin === "fixture";

      const id = await enqueue(sql, companyId, "redacted-fixture", {
        status: "failed",
        attemptCount: 5,
        retentionUntil: "2000-01-01T00:00:00.000Z",
      });
      // Exactly what redactExpired leaves behind.
      await sql`
        update notification_outbox
        set redacted_at = now(), recipient = null, payload = null,
            provider_message_id = null, last_error_code = null, last_error_message = null,
            next_attempt_at = now() - interval '1 minute'
        where id = ${id}
      `;

      await sql`update companies set data_origin = 'fixture' where id = ${companyId}`;
      try {
        // The assertion is that this resolves at all. Before the fix it threw,
        // and every later dispatch died with it.
        await expect(
          repository.cancelFixtureOriginNotifications(new Date().toISOString()),
        ).resolves.toBeDefined();

        const after = await sql<{ status: string; last_error_code: string | null }[]>`
          select status, last_error_code from notification_outbox where id = ${id}
        `;
        // Skipped, not cancelled: it is already settled and its content is gone.
        expect(after[0]).toMatchObject({ status: "failed", last_error_code: null });
      } finally {
        await sql`
          update companies set data_origin = ${wasFixture ? "fixture" : "client"}
          where id = ${companyId}
        `;
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The double-SEND guard, against a real database.
   *
   * A row stranded in 'processing' with attempts remaining is exactly what the
   * reclaim branch was built to rescue — but if a transport call was already begun
   * for it, rescuing it means sending the client a second copy of the same
   * statutory reminder, and WOZTELL takes no idempotency key that would collapse
   * them. So it must be refused by the claim AND settled visibly, not merely
   * refused.
   */
  it(
    "never reclaims a row whose dispatch was begun, and escalates it instead",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const id = await enqueue(sql, companyId, "outcome-unknown", {
        status: "processing",
        attemptCount: 1,
        retentionUntil: "2099-01-01T00:00:00.000Z",
      });
      // Long past the visibility timeout, with four of five attempts left: without
      // the marker this is precisely a reclaim candidate.
      await sql`
        update notification_outbox
        set dispatch_started_attempt = 1, updated_at = now() - interval '2 hours',
            next_attempt_at = now() - interval '2 hours'
        where id = ${id}
      `;

      expect(await claimedIdsWithoutCommitting(sql, 500)).not.toContain(id);

      await createNotificationOutboxRepository({ sql }).failStranded(new Date().toISOString());
      const after = await sql<
        { status: string; last_error_code: string | null; attempt_count: number }[]
      >`
        select status, last_error_code, attempt_count from notification_outbox where id = ${id}
      `;
      expect(after[0]).toMatchObject({
        status: "failed",
        last_error_code: "dispatch_outcome_unknown",
      });
      // Budget spent, or retention would never redact the recipient off this row.
      expect(after[0].attempt_count).toBeGreaterThanOrEqual(5);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The race the cancel pass cannot close, against a real database.
   *
   * cancelFixtureOriginNotifications and claimDue are two statements and the
   * five-minute cron holds no lease, so a reminder enqueued for a fixture-origin
   * company AFTER the cancel swept past is still sitting 'pending' when the claim
   * runs. This enqueues in exactly that window -- cancel first, enqueue second,
   * claim third -- and asserts the claim refuses it anyway.
   */
  it(
    "never claims a fixture-origin row enqueued after the cancel pass ran",
    async () => {
      const sql = sqlForTests();
      const companyId = await seededCompanyId(sql);
      const repository = createNotificationOutboxRepository({ sql });

      const originRows = await sql<{ data_origin: string }[]>`
        select data_origin from companies where id = ${companyId}
      `;
      const wasFixture = originRows[0]?.data_origin === "fixture";

      try {
        await sql`update companies set data_origin = 'fixture' where id = ${companyId}`;

        // The cancel pass runs on an empty queue -- there is nothing to sweep yet.
        await repository.cancelFixtureOriginNotifications(new Date().toISOString());

        // ...and only now does the reminder arrive.
        const id = await enqueue(sql, companyId, "fixture-after-cancel", {
          status: "pending",
          attemptCount: 0,
          retentionUntil: "2099-01-01T00:00:00.000Z",
        });
        await sql`update notification_outbox set next_attempt_at = now() - interval '1 minute' where id = ${id}`;

        expect(await claimedIdsWithoutCommitting(sql, 500)).not.toContain(id);

        // Same row, same instant, client origin: it IS due and MUST be claimed,
        // so the assertion above is the origin predicate and not an accident of
        // the row's state.
        await sql`update companies set data_origin = 'client' where id = ${companyId}`;
        expect(await claimedIdsWithoutCommitting(sql, 500)).toContain(id);
      } finally {
        await sql`
          update companies set data_origin = ${wasFixture ? "fixture" : "client"}
          where id = ${companyId}
        `;
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});

describe.skipIf(!databaseUrl)("notification outbox staleness", () => {
  // The earlier suite owns and closes the module-level client when it finishes,
  // so this one keeps its own rather than reusing a cached, already-ended handle.
  const ownSql = databaseUrl ? createSqlClient(databaseUrl, { max: 1 }) : null;
  afterAll(async () => {
    await ownSql?.end();
  });

  it(
    "settles a queued notification that is too old to be news and leaves fresh rows claimable",
    async () => {
      const sql = ownSql!;
      const companyId = await seededCompanyId(sql);

      try {
        await sql.begin(async (tx) => {
          const repository = createNotificationOutboxRepository({ sql: tx });
          const staleKey = `${TEST_KEY_PREFIX}stale-${crypto.randomUUID()}`;
          const freshKey = `${TEST_KEY_PREFIX}fresh-${crypto.randomUUID()}`;

          const stale = await enqueueNotification(tx, {
            companyId,
            channel: "email",
            notificationType: "work_item_sla_warning",
            recipient: "synthetic@example.test",
            payload: {},
            idempotencyKey: staleKey,
          });
          await enqueueNotification(tx, {
            companyId,
            channel: "email",
            notificationType: "work_item_sla_warning",
            recipient: "synthetic@example.test",
            payload: {},
            idempotencyKey: freshKey,
          });

          // Backdate only the stale row, the way two months of an idle dispatcher would.
          await tx`update notification_outbox set created_at = now() - interval '30 days', next_attempt_at = now() - interval '30 days' where id = ${stale.id}`;

          const sweep = await repository.supersedeStaleNotifications?.(
            new Date().toISOString(),
            new Date(Date.now() - 7 * 86_400_000).toISOString(),
          );
          expect(sweep?.superseded).toBeGreaterThanOrEqual(1);

          const [staleRow] = await tx<
            { status: string; last_error_code: string | null }[]
          >`select status, last_error_code from notification_outbox where id = ${stale.id}`;
          expect(staleRow.status).toBe("cancelled");
          expect(staleRow.last_error_code).toBe("stale-superseded");

          const claimed = (await repository.claimDue(new Date().toISOString(), 500)).map(
            (row) => row.id,
          );
          expect(claimed).not.toContain(stale.id);

          throw new Error("rollback stale notification fixture");
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "rollback stale notification fixture") {
          throw error;
        }
      }
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );

  /**
   * The reminder counter moved at ENQUEUE before this change. It now moves only
   * on a confirmed provider acknowledgement of a NEW queued reminder. Every arm
   * below is a way that claim could be wrong: the replay fence, a simulated
   * send, a legacy row whose counter already moved at enqueue, and the
   * attempt_count fence. The queue event is the case-scoped link (the payload is
   * redacted at retention), so it is written here exactly as the sweep writes it.
   */
  it(
    "counts a queued reminder once, only on confirmed provider acceptance",
    async () => {
      const rollback = new Error("rollback reminder acceptance fixture");
      const now = new Date().toISOString();
      let verified = false;
      // This file's first suite closes the module-level `testSql` in its afterAll.
      // A test appended after that suite must own its client, like the staleness
      // suite does, or it reuses a closed handle (CONNECTION_ENDED).
      const sql = createSqlClient(databaseUrl!, { max: 1 });
      try {
        await sql.begin(async (tx) => {
          const [target] = await tx<{ id: string; company_id: string }[]>`
            select arc.id, arc.company_id
            from annual_return_cases arc
            where arc.current_status <> 'Completed'
            order by arc.created_at asc
            limit 1
          `;
          if (!target) {
            throw new Error("Reminder acceptance test needs a seeded annual return case.");
          }
          await tx`
            update annual_return_cases
            set reminders_sent = 0, current_status = 'Upcoming'
            where id = ${target.id}::uuid
          `;

          const repository = createNotificationOutboxRepository({ sql: tx });
          const queue = async (input: { withQueuedEvent: boolean }) => {
            const row = await repository.enqueue({
              companyId: target.company_id,
              channel: "email",
              notificationType: "annual_return_reminder_1_month",
              idempotencyKey: TEST_KEY_PREFIX + crypto.randomUUID(),
              recipient: "client@example.test",
              payload: { caseId: target.id, milestone: "1_month" },
            });
            if (input.withQueuedEvent) {
              await tx`
                insert into timeline_events (
                  company_id, case_id, event_type, actor_type, actor_id, description, metadata
                ) values (
                  ${target.company_id}, ${target.id}::uuid, 'annual_return_reminder_queued',
                  'system', null, 'Automated reminder queued.',
                  ${tx.json({ outboxId: row.id, milestone: "1_month", channel: "email" })}
                )
              `;
            }
            await tx`
              update notification_outbox
              set status = 'processing', attempt_count = 1, next_attempt_at = ${now}
              where id = ${row.id}
            `;
            return row.id;
          };

          const acceptedId = await queue({ withQueuedEvent: true });
          await expect(
            repository.markSent(acceptedId, {
              providerMessageId: "wamid.accept-1",
              delivery: "provider",
              sentAt: now,
              attemptCount: 1,
            }),
          ).resolves.toBe(true);

          const [afterAccept] = await tx<{ reminders_sent: number; current_status: string }[]>`
            select reminders_sent, current_status
            from annual_return_cases where id = ${target.id}::uuid
          `;
          expect(afterAccept).toMatchObject({
            reminders_sent: 1,
            current_status: "Client reminder sent",
          });
          const [acceptedEvent] = await tx<{ metadata: Record<string, unknown> }[]>`
            select metadata from timeline_events
            where case_id = ${target.id}::uuid
              and event_type = 'annual_return_reminder_sent'
              and metadata->>'outboxId' = ${acceptedId}
          `;
          expect(acceptedEvent?.metadata).toMatchObject({
            outboxId: acceptedId,
            providerMessageId: "wamid.accept-1",
          });

          // Replay: the claim fence means this returns false and changes nothing.
          await expect(
            repository.markSent(acceptedId, {
              providerMessageId: "wamid.accept-1",
              delivery: "provider",
              sentAt: now,
              attemptCount: 1,
            }),
          ).resolves.toBe(false);

          // Simulated delivery carries no provider id and must never count.
          const simulatedId = await queue({ withQueuedEvent: true });
          await expect(
            repository.markSent(simulatedId, {
              providerMessageId: null,
              delivery: "simulated",
              sentAt: now,
              attemptCount: 1,
            }),
          ).resolves.toBe(true);

          // Legacy row: no queue event, because its counter already moved at enqueue.
          const legacyId = await queue({ withQueuedEvent: false });
          await expect(
            repository.markSent(legacyId, {
              providerMessageId: "wamid.legacy",
              delivery: "provider",
              sentAt: now,
              attemptCount: 1,
            }),
          ).resolves.toBe(true);

          // Wrong attempt fence: the claim this outcome belongs to is gone.
          const fencedId = await queue({ withQueuedEvent: true });
          await expect(
            repository.markSent(fencedId, {
              providerMessageId: "wamid.fenced",
              delivery: "provider",
              sentAt: now,
              attemptCount: 2,
            }),
          ).resolves.toBe(false);

          const [finalCase] = await tx<{ reminders_sent: number }[]>`
            select reminders_sent from annual_return_cases where id = ${target.id}::uuid
          `;
          expect(finalCase.reminders_sent).toBe(1);

          const wrongEvidence = await tx<{ id: string }[]>`
            select id from timeline_events
            where case_id = ${target.id}::uuid
              and event_type = 'annual_return_reminder_sent'
              and metadata->>'outboxId' in (${simulatedId}, ${legacyId}, ${fencedId})
          `;
          expect(wrongEvidence).toHaveLength(0);

          verified = true;
          throw rollback;
        });
      } catch (error) {
        if (!(error instanceof Error) || error.message !== rollback.message) throw error;
      } finally {
        await sql.end();
      }
      expect(verified).toBe(true);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});

describe.skipIf(!databaseUrl)("notification outbox send window and suppression", () => {
  // The first suite closes the module-level client in its afterAll.
  let ownSql: SqlClient | undefined;
  afterAll(async () => {
    await ownSql?.end();
  });
  it(
    "keeps dispatching when both rollout-optional suppression stores (0094, 0101) are absent",
    async () => {
      const rollback = new Error("owned absent-ledger rollback");
      const schema = `outbox_no_ledger_${crypto.randomUUID().replaceAll("-", "")}`;
      await expect(
        (ownSql ??= createSqlClient(databaseUrl!, { max: 1 })).begin(async (tx) => {
          // A private schema without pilot_live_email_suppressions; nothing shared is dropped.
          await tx.unsafe(
            `create schema ${schema}; set local search_path to ${schema}, pg_catalog`,
          );
          await tx.unsafe(`create table companies (id uuid primary key, data_origin text not null);
            create table annual_return_cases (id uuid primary key, company_id uuid, import_origin text);
            create table work_items (id uuid primary key, annual_return_case_id uuid);
            create table notification_outbox (like public.notification_outbox including all);`);
          const company = crypto.randomUUID();
          await tx`insert into companies values (${company}, 'client')`;
          const repository = createNotificationOutboxRepository({ sql: tx });
          const row = await repository.enqueue({
            companyId: company,
            channel: "email",
            notificationType: "work_item_sla_breach",
            idempotencyKey: TEST_KEY_PREFIX + "no-ledger-" + crypto.randomUUID(),
            recipient: "staff@example.com",
            payload: { subject: "s", body: "b" },
          });
          await tx`update notification_outbox set next_attempt_at='2026-01-01'::timestamptz where id=${row.id}`;
          const now = new Date().toISOString();
          expect(await repository.cancelSuppressedRecipients(now)).toEqual({ cancelled: 0 });
          const claimed = await repository.claimDue(now, 50, { clientFacing: false });
          expect(claimed.map((claim) => claim.id)).toEqual([row.id]);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
  // Either migration may be missing on its own, so each store has to work alone.
  it.each([
    ["the pilot ledger only", ["pilot_live_email_suppressions"], ["pilot@example.com"]],
    ["the webhook store only", ["notification_email_suppressions"], ["webhook@example.com"]],
    [
      "both stores",
      ["pilot_live_email_suppressions", "notification_email_suppressions"],
      ["pilot@example.com", "webhook@example.com"],
    ],
  ] as const)(
    "honours %s",
    async (_name, stores, suppressed) => {
      const rollback = new Error("owned suppression-store rollback");
      const schema = `outbox_stores_${crypto.randomUUID().replaceAll("-", "")}`;
      await expect(
        (ownSql ??= createSqlClient(databaseUrl!, { max: 1 })).begin(async (tx) => {
          await tx.unsafe(
            `create schema ${schema}; set local search_path to ${schema}, pg_catalog`,
          );
          await tx.unsafe(`create table companies (id uuid primary key, data_origin text not null);
            create table annual_return_cases (id uuid primary key, company_id uuid, import_origin text);
            create table work_items (id uuid primary key, annual_return_case_id uuid);
            create table notification_outbox (like public.notification_outbox including all);`);
          for (const store of stores)
            await tx.unsafe(`create table ${store} (like public.${store} including all)`);
          if ((stores as readonly string[]).includes("pilot_live_email_suppressions"))
            await tx`insert into pilot_live_email_suppressions(workspace_id,scope_sha256,email,reason,provider_event_id)
              values (gen_random_uuid(), repeat('a',64), 'Pilot@example.com', 'bounce', 'evt-pilot')`;
          if ((stores as readonly string[]).includes("notification_email_suppressions"))
            await tx`insert into notification_email_suppressions(email,reason,provider_event_id,provider_message_id)
              values ('webhook@example.com', 'complaint', 'evt-webhook', 're_webhook')`;
          const company = crypto.randomUUID();
          await tx`insert into companies values (${company}, 'client')`;
          const repository = createNotificationOutboxRepository({ sql: tx });
          const recipients = ["pilot@example.com", "Webhook@Example.com ", "staff@example.com"];
          for (const recipient of recipients) {
            const row = await repository.enqueue({
              companyId: company,
              channel: "email",
              notificationType: "work_item_sla_breach",
              idempotencyKey: TEST_KEY_PREFIX + "stores-" + crypto.randomUUID(),
              recipient,
              payload: { subject: "s", body: "b" },
            });
            await tx`update notification_outbox set next_attempt_at='2026-01-01'::timestamptz where id=${row.id}`;
          }
          const now = new Date().toISOString();
          expect(await repository.cancelSuppressedRecipients(now)).toEqual({
            cancelled: suppressed.length,
          });
          const cancelled = await tx<{ recipient: string }[]>`
            select lower(btrim(recipient)) recipient from notification_outbox
            where last_error_code='recipient_suppressed' order by 1`;
          expect(cancelled.map((row) => row.recipient)).toEqual([...suppressed]);
          const claimed = await repository.claimDue(now, 50, { clientFacing: false });
          expect(claimed.map((row) => row.recipient?.trim().toLowerCase()).sort()).toEqual(
            recipients
              .map((value) => value.trim().toLowerCase())
              .filter((value) => !(suppressed as readonly string[]).includes(value))
              .sort(),
          );
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
  it(
    "claims only staff SLA alerts outside the window and never a suppressed email recipient",
    async () => {
      const rollback = new Error("owned send-window rollback");
      await expect(
        (ownSql ??= createSqlClient(databaseUrl!, { max: 1 })).begin(async (tx) => {
          const [company] = await tx<{ id: string }[]>`
            select id from companies order by created_at asc limit 1`;
          await tx`update companies set data_origin='client' where id=${company.id}`;
          await tx`update notification_outbox set next_attempt_at=now()+interval '1 day' where status in ('pending','processing','failed')`;
          await tx`insert into trust_workspace(id,scope_sha256,capture_hours,restore_hours)
            values (gen_random_uuid(), repeat('a',64), 24, 24) on conflict do nothing`;
          const [workspace] = await tx<{ id: string; scope_sha256: string }[]>`
            select id, scope_sha256 from trust_workspace`;
          await tx`insert into pilot_live_email_suppressions(workspace_id,scope_sha256,email,reason,provider_event_id)
            values (${workspace.id}, ${workspace.scope_sha256}, 'bounced@example.com', 'bounce', 'resend:test')
            on conflict do nothing`;
          const repository = createNotificationOutboxRepository({ sql: tx });
          const enqueue = (notificationType: string, recipient: string) =>
            repository.enqueue({
              companyId: company.id,
              channel: "email",
              notificationType,
              recipient,
              payload: { subject: "s", body: "b" },
              idempotencyKey: TEST_KEY_PREFIX + "window-" + crypto.randomUUID(),
            });
          const reminder = await enqueue("follow_up", "client@example.com");
          const sla = await enqueue("work_item_sla_breach", "staff@example.com");
          const bounced = await enqueue("follow_up", "Bounced@Example.com ");
          const ids = [reminder.id, sla.id, bounced.id];
          await tx`update notification_outbox set next_attempt_at='2026-01-01'::timestamptz where id=any(${ids}::uuid[])`;
          const now = new Date().toISOString();

          const night = await repository.claimDue(now, 50, { clientFacing: false });
          expect(night.map((row) => row.id)).toEqual([sla.id]);

          const day = await repository.claimDue(now, 50);
          expect(day.map((row) => row.id)).toEqual([reminder.id]);

          // Released, not spent: the deferred row is pending again with its attempt refunded.
          expect(
            await repository.releaseForSendWindow(reminder.id, {
              attemptCount: 1,
              notBefore: "2026-12-23T01:00:00.000Z",
            }),
          ).toBe(true);

          expect(await repository.cancelSuppressedRecipients(now)).toEqual({ cancelled: 1 });
          const rows = await tx<
            { id: string; status: string; attempt_count: number; last_error_code: string | null }[]
          >`select id,status,attempt_count,last_error_code from notification_outbox where id=any(${ids}::uuid[])`;
          const byId = new Map(rows.map((row) => [row.id, row]));
          expect(byId.get(reminder.id)).toMatchObject({ status: "pending", attempt_count: 0 });
          expect(byId.get(bounced.id)).toMatchObject({
            status: "cancelled",
            last_error_code: "recipient_suppressed",
          });
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    },
    INTEGRATION_TEST_TIMEOUT_MS,
  );
});
