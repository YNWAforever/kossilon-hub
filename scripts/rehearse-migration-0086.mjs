/**
 * Classification rehearsal for db/migrations/0086_subscription_reminder_periods.sql.
 *
 * SAFETY MODEL: every fixture, every migration application and every assertion
 * runs inside ONE outer transaction that is always rolled back, with the
 * migration itself inside a nested savepoint. If the target database already has
 * 0086 applied (a fresh db:migrate checkout does), the script removes those own
 * objects inside that rolled-back transaction so the A-U fixtures meet a genuine
 * pre-0086 state; the rollback restores them. All other drops are the migration's
 * own idempotent `drop trigger if exists` and its session temporary table. The
 * schema and rows are restored; only transient catalog/statistics counters may
 * move, which has no operational effect.
 *
 * Requires a migrated AND seeded database (borrows one user and one team from
 * the seed; creates its own companies/subscriptions/outbox/reminder fixtures
 * inside the transaction).
 *
 * Usage:
 *   $env:REHEARSAL_DATABASE_URL = "postgres://.../disposable"
 *   node scripts/rehearse-migration-0086.mjs
 *
 * Cases A-U cover every evidence class the migration classifies, plus the two
 * triggers (old-build enqueue, rollback mirror) and replay behaviour.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import postgres from "postgres";

const MIGRATION_PATH = fileURLToPath(
  new URL("../db/migrations/0086_subscription_reminder_periods.sql", import.meta.url),
);
const connectionString = process.env.REHEARSAL_DATABASE_URL;
if (!connectionString) {
  console.error("REHEARSAL_DATABASE_URL is required.");
  process.exit(2);
}

const migrationSql = readFileSync(MIGRATION_PATH, "utf8").replaceAll("\r\n", "\n");
const CURRENT = "2027-06-30";
const HISTORICAL = "2025-06-30";
const COMPANY_TYPES = [
  "secretary",
  "registered_office",
  "director_correspondence_address",
  "designated_representative",
];
const sql = postgres(connectionString, { max: 1, ssl: false, onnotice: () => {} });

let db = sql;
let failures = 0;
const report = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"} ${name} - ${detail}`);
  if (!ok) failures += 1;
};

const ROLLED_BACK = Symbol("rolled-back");
let subscriptionSlots = [];

async function captureState(client) {
  const [row] = await client`
    select (select count(*) from notification_outbox)::int as outbox_rows,
           (select count(*) from service_subscription_reminder_events)::int as reminder_event_rows,
           to_regclass('service_subscription_reminder_periods')::text as period_table,
           to_regprocedure('record_service_subscription_reminder_period()')::text as outbox_trigger_fn,
           to_regprocedure('mirror_service_subscription_reminder_event()')::text as mirror_trigger_fn
  `;
  const [periods] = row.period_table
    ? await client`select count(*)::int as count from service_subscription_reminder_periods`
    : [{ count: null }];
  return { ...row, period_rows: periods.count };
}

async function prepareFixtureSpace() {
  const [user] = await db`select id from users order by id limit 1`;
  const [team] = await db`select id from teams order by id limit 1`;
  if (!user || !team) {
    throw new Error("Rehearsal needs a migrated AND seeded database (a user and a team).");
  }

  const stamp = Date.now().toString().slice(-7);
  const companies = [];
  for (let index = 0; index < 6; index += 1) {
    const [company] = await db`
      insert into companies (
        company_name, cr_number, br_number, incorporation_date,
        annual_return_basis_date, registered_office, company_secretary,
        assigned_owner_id, assigned_team_id
      ) values (
        ${`Rehearsal 0086 ${index}`}, ${`R${stamp}${index}`}, ${`B${stamp}${index}`},
        '2020-01-01', '2026-01-01', 'Rehearsal address',
        'Kossilon Corporate Services Limited', ${user.id}, ${team.id}
      )
      returning id
    `;
    companies.push(company.id);
  }

  subscriptionSlots = companies.flatMap((companyId) =>
    COMPANY_TYPES.map((serviceType) => ({ companyId, serviceType })),
  );
}

async function makeSubscription(slotIndex, renewalDate = CURRENT) {
  const slot = subscriptionSlots[slotIndex];
  if (!slot) throw new Error(`No subscription slot ${slotIndex}.`);
  const [row] = await db`
    insert into service_subscriptions (company_id, service_type, fee, renewal_date)
    values (${slot.companyId}, ${slot.serviceType}, 2800, ${renewalDate})
    returning id
  `;
  return row.id;
}

async function addLegacyEvent(subscriptionId, milestone = "1_month") {
  await db`
    insert into service_subscription_reminder_events (subscription_id, milestone, occurred_at)
    values (${subscriptionId}, ${milestone}, now())
  `;
}

async function addTimeline(companyId, eventType, metadata) {
  await db`
    insert into timeline_events (company_id, event_type, actor_type, description, metadata)
    values (${companyId}, ${eventType}, 'system', 'rehearsal-0086', ${db.json(metadata)})
  `;
}

/**
 * Redacted rows may not carry a recipient, payload, provider id or error code
 * (notification_outbox_redaction_check), so they get their own insert.
 */
async function addOutbox(input) {
  const {
    companyId,
    notificationType,
    idempotencyKey,
    status = "pending",
    attemptCount = 0,
    maxAttempts = 5,
    marker = null,
    errorCode = null,
    redacted = false,
    payload = null,
    recipient = "+85259660000",
  } = input;

  if (redacted) {
    await db`
      insert into notification_outbox (
        company_id, channel, notification_type, idempotency_key, recipient, payload,
        status, attempt_count, max_attempts, next_attempt_at,
        dispatch_started_attempt, last_error_code, last_error_message, redacted_at
      ) values (
        ${companyId}, 'whatsapp', ${notificationType}, ${idempotencyKey},
        null, null, ${status}, ${attemptCount}, ${maxAttempts}, now(),
        ${marker}, null, null, now()
      )
    `;
    return;
  }

  await db`
    insert into notification_outbox (
      company_id, channel, notification_type, idempotency_key, recipient, payload,
      status, attempt_count, max_attempts, next_attempt_at,
      dispatch_started_attempt, last_error_code, last_error_message
    ) values (
      ${companyId}, 'whatsapp', ${notificationType}, ${idempotencyKey},
      ${recipient}, ${db.json(payload ?? {})},
      ${status}, ${attemptCount}, ${maxAttempts}, now(),
      ${marker}, ${errorCode}, ${errorCode === null ? null : "rehearsal failure"}
    )
  `;
}

const keyFor = (subscriptionId, renewalDate, milestone = "1_month", recipient = "+85259660000") =>
  `service-subscription-reminder:${subscriptionId}:${renewalDate}:${milestone}:whatsapp:${recipient}`;

const legacyKeyFor = (companyId, milestone = "1_month", recipient = "+85259660000") =>
  `notification:${companyId}:none:whatsapp:service_subscription_reminder_${milestone}:${recipient}`;

async function periodsOf(subscriptionId) {
  const rows = await db`
    select renewal_date::text as date, milestone, outcome
    from service_subscription_reminder_periods
    where subscription_id = ${subscriptionId}
    order by renewal_date, milestone
  `;
  return rows.map((row) => `${row.date}|${row.milestone}|${row.outcome}`);
}

async function expectPeriods(name, subscriptionId, expected) {
  const actual = (await periodsOf(subscriptionId)).sort();
  report(
    name,
    JSON.stringify(actual) === JSON.stringify([...expected].sort()),
    `got ${actual.join(", ") || "none"}`,
  );
}

async function legacyEventsOf(subscriptionId) {
  const rows = await db`
    select milestone from service_subscription_reminder_events
    where subscription_id = ${subscriptionId} order by milestone
  `;
  return rows.map((row) => row.milestone);
}

let migrationApplications = 0;
let rehearsalReset0086 = false;

/**
 * If this database already has 0086 applied, remove the migration's own objects
 * inside the always-rolled-back transaction before creating A-U fixtures. Without
 * this the live outbox trigger classifies fixtures at insert time and the A-U
 * expectations (which assume a pre-0086 database) are wrong. The rollback
 * restores every pre-existing object, trigger and period row.
 */
async function simulatePre0086State() {
  const [row] = await db`
    select to_regclass('public.service_subscription_reminder_periods')::text as period_table,
           to_regprocedure('public.record_service_subscription_reminder_period()')::text as outbox_fn,
           to_regprocedure('public.mirror_service_subscription_reminder_event()')::text as mirror_fn
  `;
  if (!row.period_table && !row.outbox_fn && !row.mirror_fn) return false;

  await db.unsafe(
    "drop trigger if exists notification_outbox_service_subscription_period on notification_outbox",
  );
  await db.unsafe("drop table if exists public.service_subscription_reminder_periods cascade");
  await db.unsafe("drop function if exists public.record_service_subscription_reminder_period()");
  await db.unsafe("drop function if exists public.mirror_service_subscription_reminder_event()");
  return true;
}

/**
 * Applies the migration inside the current transaction. The migration's backfill
 * scratch table is ON COMMIT DROP, so a second application in the same
 * transaction has to clear that session temp table first (only its own session
 * temporary table is dropped; persistent objects are reset above, inside the
 * rolled-back transaction).
 */
async function applyMigrationInTransaction(tx) {
  if (migrationApplications > 0) {
    await tx.unsafe("drop table if exists pg_temp.reminder_outbox_evidence");
  }
  await tx.unsafe(migrationSql);
  migrationApplications += 1;
}

try {
  const preState = await captureState(sql);
  console.log(
    `Pre-state: outbox=${preState.outbox_rows}, reminder_events=${preState.reminder_event_rows}, ` +
      `period table=${preState.period_table ?? "absent"}, period rows=${preState.period_rows ?? "n/a"}`,
  );

  try {
    await sql.begin(async (tx) => {
      db = tx;
      await prepareFixtureSpace();

      // A fresh db:migrate checkout already has 0086 applied. Remove its own
      // objects inside this rolled-back transaction so the fixtures below meet the
      // pre-0086 state the cases describe; the rollback restores them.
      rehearsalReset0086 = await simulatePre0086State();
      if (rehearsalReset0086) {
        report(
          "pre-existing 0086 objects removed inside the transaction (rollback restores them)",
          true,
          "database already had 0086 applied",
        );
      }

      // A. legacy event-only history: probable send, no outbox left -> hold current.
      const aSub = await makeSubscription(0);
      await addLegacyEvent(aSub);

      // B. legacy event + skipped-contact timeline and no send evidence -> retryable.
      const bSub = await makeSubscription(1);
      const bCompany = subscriptionSlots[1].companyId;
      await addLegacyEvent(bSub);
      await addTimeline(bCompany, "service_subscription_reminder_skipped", {
        subscriptionId: bSub,
        milestone: "1_month",
        reason: "no_primary_contact",
      });

      // C. skipped evidence contradicted by a sent timeline event -> hold.
      const cSub = await makeSubscription(2);
      const cCompany = subscriptionSlots[2].companyId;
      await addLegacyEvent(cSub);
      await addTimeline(cCompany, "service_subscription_reminder_skipped", {
        subscriptionId: cSub,
        milestone: "1_month",
        reason: "no_primary_contact",
      });
      await addTimeline(cCompany, "service_subscription_reminder_sent", {
        subscriptionId: cSub,
        milestone: "1_month",
        channel: "whatsapp",
      });

      // D. a cancelled outbox row explains the legacy event -> released.
      const dSub = await makeSubscription(3);
      const dCompany = subscriptionSlots[3].companyId;
      await addLegacyEvent(dSub);
      await addOutbox({
        companyId: dCompany,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(dSub, CURRENT, "1_month", "+85259660004"),
        status: "cancelled",
        errorCode: "stale_superseded",
        payload: { subscriptionId: dSub, milestone: "1_month" },
        recipient: "+85259660004",
      });

      // E. retryable failure: attempts remain, no marker -> dispatcher will retry.
      const eSub = await makeSubscription(4);
      await addOutbox({
        companyId: subscriptionSlots[4].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(eSub, CURRENT, "1_month", "+85259660005"),
        status: "failed",
        attemptCount: 1,
        maxAttempts: 5,
        marker: null,
        errorCode: "provider_unavailable",
        payload: { subscriptionId: eSub, milestone: "1_month" },
        recipient: "+85259660005",
      });

      // F. terminal unknown, marker already cleared by the terminal write.
      const fSub = await makeSubscription(5);
      await addOutbox({
        companyId: subscriptionSlots[5].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(fSub, CURRENT, "1_month", "+85259660006"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        marker: null,
        errorCode: "dispatch_outcome_unknown",
        payload: { subscriptionId: fSub, milestone: "1_month" },
        recipient: "+85259660006",
      });

      // G. terminal unknown with the failStranded shape (marker still set).
      const gSub = await makeSubscription(6);
      await addOutbox({
        companyId: subscriptionSlots[6].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(gSub, CURRENT, "1_month", "+85259660007"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        marker: 3,
        errorCode: "dispatch_outcome_unknown",
        payload: { subscriptionId: gSub, milestone: "1_month" },
        recipient: "+85259660007",
      });

      // H. terminal failure whose evidence was redacted (error code gone).
      const hSub = await makeSubscription(7);
      await addOutbox({
        companyId: subscriptionSlots[7].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(hSub, CURRENT, "1_month", "+85259660008"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        redacted: true,
      });

      // I. stranded without a dispatch marker: provably never sent.
      const iSub = await makeSubscription(8);
      await addOutbox({
        companyId: subscriptionSlots[8].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(iSub, CURRENT, "1_month", "+85259660009"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        marker: null,
        errorCode: "dispatch_stranded",
        payload: { subscriptionId: iSub, milestone: "1_month" },
        recipient: "+85259660009",
      });

      // J. terminal failure with a recorded provider error: the dispatcher records
      // these after the provider accepted a message, so it may already be delivered.
      const jSub = await makeSubscription(9);
      await addOutbox({
        companyId: subscriptionSlots[9].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(jSub, CURRENT, "1_month", "+85259660010"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        marker: null,
        errorCode: "provider_accepted_not_recorded",
        payload: { subscriptionId: jSub, milestone: "1_month" },
        recipient: "+85259660010",
      });

      // K. cancelled -> provable skip.
      const kSub = await makeSubscription(10);
      await addOutbox({
        companyId: subscriptionSlots[10].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(kSub, CURRENT, "1_month", "+85259660011"),
        status: "cancelled",
        errorCode: "chase_no_longer_applies",
        payload: { subscriptionId: kSub, milestone: "1_month" },
        recipient: "+85259660011",
      });

      // L. a key naming another company's subscription must not be trusted.
      const lTarget = await makeSubscription(12);
      const lOther = await makeSubscription(16);
      await addOutbox({
        companyId: subscriptionSlots[12].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(lOther, CURRENT, "1_month", "+85259660012"),
        status: "sent",
        attemptCount: 1,
        maxAttempts: 5,
        payload: {}, // no payload fallback: the key is the only claim
        recipient: "+85259660012",
      });

      // M. a key whose milestone disagrees with the notification type.
      const mSub = await makeSubscription(13);
      await addOutbox({
        companyId: subscriptionSlots[13].companyId,
        notificationType: "service_subscription_reminder_2_week",
        idempotencyKey: keyFor(mSub, CURRENT, "1_month", "+85259660013"),
        status: "sent",
        attemptCount: 1,
        maxAttempts: 5,
        payload: {},
        recipient: "+85259660013",
      });

      // N. an impossible calendar date in an otherwise well-formed key.
      const nSub = await makeSubscription(14);
      await addOutbox({
        companyId: subscriptionSlots[14].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(nSub, "2026-02-31", "1_month", "+85259660014"),
        status: "sent",
        attemptCount: 1,
        maxAttempts: 5,
        payload: {},
        recipient: "+85259660014",
      });

      // O. ambiguous key whose period is historical: no current-period risk.
      const oSub = await makeSubscription(15);
      await addOutbox({
        companyId: subscriptionSlots[15].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(oSub, HISTORICAL, "1_month", "+85259660015"),
        status: "failed",
        attemptCount: 5,
        maxAttempts: 5,
        errorCode: "dispatch_outcome_unknown",
        payload: { subscriptionId: oSub, milestone: "1_month" },
        recipient: "+85259660015",
      });

      // P. legacy key with a strict payload and live status -> hold current period.
      const pSub = await makeSubscription(17);
      await addOutbox({
        companyId: subscriptionSlots[17].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: legacyKeyFor(subscriptionSlots[17].companyId, "1_month", "+85259660016"),
        status: "sent",
        attemptCount: 1,
        maxAttempts: 5,
        payload: { subscriptionId: pSub, milestone: "1_month" },
        recipient: "+85259660016",
      });

      // Q. legacy key whose payload cannot identify the subscription -> no guess.
      const qSub = await makeSubscription(18);
      await addOutbox({
        companyId: subscriptionSlots[18].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: legacyKeyFor(subscriptionSlots[18].companyId, "1_month", "+85259660017"),
        status: "sent",
        attemptCount: 1,
        maxAttempts: 5,
        payload: {}, // no subscriptionId anywhere
        recipient: "+85259660017",
      });

      // Migration inside a nested savepoint: a failure can be reported and the
      // outer transaction still ends in a clean rollback.
      await tx.unsafe("savepoint rehearsal_0086_migration");
      try {
        await applyMigrationInTransaction(tx);
      } catch (error) {
        await tx.unsafe("rollback to savepoint rehearsal_0086_migration");
        throw error;
      }

      await expectPeriods("A legacy event-only -> hold current period", aSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("B skipped + no send -> released", bSub, []);
      await expectPeriods("C skipped contradicted by sent -> hold", cSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("D cancelled outbox explains event -> released", dSub, []);
      await expectPeriods("E retryable failure -> queued (in flight)", eSub, [
        `${CURRENT}|1_month|queued`,
      ]);
      await expectPeriods("F terminal unknown without marker -> hold", fSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("G terminal unknown with marker -> hold", gSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("H redacted terminal failure -> hold", hSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("I stranded without marker -> released", iSub, []);
      await expectPeriods("J recorded provider error -> hold (may have sent)", jSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("K cancelled -> released", kSub, []);
      await expectPeriods("L cross-company key -> not trusted", lTarget, []);
      await expectPeriods("L cross-company key -> target untouched", lOther, []);
      await expectPeriods("M type mismatch -> not trusted", mSub, []);
      await expectPeriods("N impossible date -> not trusted", nSub, []);
      await expectPeriods("O historical ambiguity -> released", oSub, []);
      await expectPeriods("P legacy key with payload -> hold", pSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      await expectPeriods("Q legacy key without payload -> not guessed", qSub, []);

      // The mirror trigger must keep the old build's event table populated for
      // rollback: every classified period row needs a matching legacy event row.
      const [missingMirror] = await db`
        select count(*)::int as count
          from service_subscription_reminder_periods p
         where not exists (
           select 1 from service_subscription_reminder_events e
            where e.subscription_id = p.subscription_id and e.milestone = p.milestone
         )
      `;
      report(
        "mirror trigger populated a legacy event row for every classified period",
        missingMirror.count === 0,
        `${missingMirror.count} period rows without a legacy event`,
      );

      // R/S/T. Triggers: old-build inserts (no explicit period row) must be recorded.
      const rSub = await makeSubscription(19);
      await addOutbox({
        companyId: subscriptionSlots[19].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: keyFor(rSub, CURRENT, "1_month", "+85259660018"),
        status: "pending",
        payload: { subscriptionId: rSub, milestone: "1_month" },
        recipient: "+85259660018",
      });
      await expectPeriods("R trigger records old-build enqueue -> queued", rSub, [
        `${CURRENT}|1_month|queued`,
      ]);
      const rEvents = await legacyEventsOf(rSub);
      report(
        "R trigger mirrors legacy event for rollback",
        rEvents.includes("1_month"),
        rEvents.join(","),
      );

      const sSub = await makeSubscription(20);
      await addOutbox({
        companyId: subscriptionSlots[20].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey: legacyKeyFor(subscriptionSlots[20].companyId, "1_month", "+85259660019"),
        status: "pending",
        payload: { subscriptionId: sSub, milestone: "1_month" },
        recipient: "+85259660019",
      });
      await expectPeriods("S trigger records legacy-key enqueue -> hold", sSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);

      const tSub = await makeSubscription(21);
      await addOutbox({
        companyId: subscriptionSlots[21].companyId,
        notificationType: "service_subscription_reminder_1_month",
        idempotencyKey:
          "service-subscription-reminder:not-a-uuid:not-a-date:1_month:whatsapp:+85259660020",
        status: "pending",
        payload: {},
        recipient: "+85259660020",
      });
      await expectPeriods("T malformed key on insert -> not guessed", tSub, []);

      // U. Re-apply: idempotent, and a deleted row is rebuilt from surviving evidence.
      await applyMigrationInTransaction(tx);
      await expectPeriods("re-apply is a no-op", aSub, [`${CURRENT}|1_month|legacy_hold`]);
      await tx`delete from service_subscription_reminder_periods where subscription_id = ${aSub}`;
      await applyMigrationInTransaction(tx);
      await expectPeriods("re-apply rebuilds a deleted period from event history", aSub, [
        `${CURRENT}|1_month|legacy_hold`,
      ]);
      const [countRow] = await tx`
        select count(*)::int as count from service_subscription_reminder_periods
      `;
      await applyMigrationInTransaction(tx);
      const [countRowAfter] = await tx`
        select count(*)::int as count from service_subscription_reminder_periods
      `;
      report(
        "re-apply does not duplicate period rows",
        countRowAfter.count === countRow.count,
        `${countRow.count} -> ${countRowAfter.count}`,
      );

      // The cross-company fixture is only meaningful on different companies.
      report(
        "L fixtures really are cross-company",
        subscriptionSlots[12].companyId !== subscriptionSlots[16].companyId,
        "the target and named subscriptions belong to different companies",
      );
      report("A fixture has a company", typeof subscriptionSlots[0].companyId === "string", "");

      // Always roll the whole rehearsal back, successful or not.
      throw ROLLED_BACK;
    });
  } catch (error) {
    if (error !== ROLLED_BACK) throw error;
  } finally {
    db = sql;
  }

  const postState = await captureState(sql);
  const unchanged =
    JSON.stringify(postState) === JSON.stringify(preState) &&
    postState.period_rows === preState.period_rows;
  report(
    "rolled back: schema and rows restored to the pre-state",
    unchanged,
    `outbox=${postState.outbox_rows}, events=${postState.reminder_event_rows}, period table=${postState.period_table ?? "absent"}, period rows=${postState.period_rows ?? "n/a"}`,
  );
  if (rehearsalReset0086) {
    report(
      "rollback recreated the pre-existing 0086 objects and period rows",
      postState.period_table === preState.period_table &&
        postState.outbox_trigger_fn === preState.outbox_trigger_fn &&
        postState.mirror_trigger_fn === preState.mirror_trigger_fn &&
        postState.period_rows === preState.period_rows,
      `table ${preState.period_table ?? "absent"}, rows ${preState.period_rows ?? "n/a"}`,
    );
  }
} catch (error) {
  if (error !== ROLLED_BACK) {
    console.error("REHEARSAL ERROR:", error instanceof Error ? error.message : error);
    failures += 1;
  }
} finally {
  await sql.end();
}

console.log("");
if (failures === 0) {
  console.log(
    "RESULT: 0086 classifies every evidence case as intended; all changes were rolled back.",
  );
  process.exit(0);
}
console.log(`RESULT: ${failures} check(s) failed.`);
process.exit(1);
