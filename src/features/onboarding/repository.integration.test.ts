import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient } from "@/server/db/client";
import { assertApplicationWriteSchema } from "@/server/application-schema";
import { assertMaintenanceSchema } from "@/server/maintenance-schema";
import { readSchemaCatalog } from "@/features/operations/schema-catalog";
import {
  EXPECTED_MIGRATIONS,
  HISTORICAL_MIGRATIONS,
  HISTORICAL_RELEASE_RECEIPT,
  ONBOARDING_COMPLETION_MIGRATION,
} from "@/features/operations/schema-health";
import { createRequestAccessRepository } from "./repository";
import { requestAccessQueueInputSchema } from "./types";

const url = process.env.TEST_DATABASE_URL;
const sql = url ? createSqlClient(url, { max: 1 }) : null;
const rollback = new Error("Local onboarding fixture rollback");
afterAll(() => sql?.end());

describe.skipIf(!url)("request access handoff", () => {
  it("keeps the historical maintenance and application gates open across the additive migration", async () => {
    await expect(
      sql!.begin(async (tx) => {
        // Only session-local ledger and receipt fixtures shadow the real tables.
        await tx`create temporary table schema_migrations (id text primary key) on commit drop`;
        await tx`create temporary table schema_release_receipts (id text, payload_sha256 text, executed_at timestamptz default now()) on commit drop`;
        const historicalIds = [
          ...EXPECTED_MIGRATIONS.filter((id) => id < "0034"),
          ...HISTORICAL_MIGRATIONS,
          "0083_request_access_requests.sql",
          "0085_proactive_scheduler_jobs.sql",
        ];
        await tx`insert into pg_temp.schema_migrations select unnest(${historicalIds}::text[])`;
        await tx`insert into pg_temp.schema_release_receipts (id, payload_sha256) values (${HISTORICAL_RELEASE_RECEIPT.id}, ${HISTORICAL_RELEASE_RECEIPT.payloadSha256})`;
        const before = await readSchemaCatalog(tx);
        expect(before.ledger.applied).not.toContain(ONBOARDING_COMPLETION_MIGRATION);
        expect(() => assertMaintenanceSchema(before)).not.toThrow();
        await expect(assertApplicationWriteSchema(tx)).resolves.toBeUndefined();

        await tx`insert into pg_temp.schema_migrations values (${ONBOARDING_COMPLETION_MIGRATION})`;
        const after = await readSchemaCatalog(tx);
        expect(after.ledger.applied).toContain(ONBOARDING_COMPLETION_MIGRATION);
        expect(() => assertMaintenanceSchema(after)).not.toThrow();
        await expect(assertApplicationWriteSchema(tx)).resolves.toBeUndefined();
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
  it("pages pending and previously approved rows and preserves the first completion receipt", async () => {
    await expect(
      sql!.begin(async (tx) => {
        const repository = createRequestAccessRepository({ sql: tx });
        expect(await repository.completionAvailable()).toBe(true);
        const key = crypto.randomUUID();
        // Distinct microseconds in the same JS millisecond must survive a cursor round trip.
        const seeded = await tx<{ id: string; status: "pending" | "approved" }[]>`
        insert into request_access_requests(created_at,name,email,firm,status,reviewed_by,reviewed_at)
        select '1900-01-01T00:00:00Z'::timestamptz + (n/2)*interval '1 microsecond',
          'Synthetic prospect', ${key}||n||'@example.test', 'Local firm',
          case when n<=51 then 'pending' else 'approved' end,
          case when n<=51 then null else 'reviewer' end,
          case when n<=51 then null else '2026-01-01'::timestamptz end
        from generate_series(1,102) n returning id,status`;
        for (const queue of ["pending", "awaiting-onboarding"] as const) {
          const first = await repository.listPage({ queue }, true);
          expect(first.rows).toHaveLength(50);
          expect(first.nextCursor).toBeTruthy();
          const nextInput = requestAccessQueueInputSchema.parse({
            queue,
            cursor: first.nextCursor,
          });
          const next = await repository.listPage(nextInput, true);
          const received = [...first.rows, ...next.rows]
            .slice(0, 51)
            .map((row) => row.id)
            .sort();
          const status = queue === "pending" ? "pending" : "approved";
          expect(received).toEqual(
            seeded
              .filter((row) => row.status === status)
              .map((row) => row.id)
              .sort(),
          );
        }
        const pending = seeded.find((row) => row.status === "pending")!.id;
        const approved = seeded.find((row) => row.status === "approved")!.id;
        expect(await repository.completeOnboarding(pending, "admin-a")).toBe(false);
        expect(await repository.completeOnboarding(approved, "admin-a")).toBe(true);
        const [receipt] =
          await tx`select onboarding_completed_at, onboarding_completed_by from request_access_requests where id=${approved}`;
        expect(receipt).toMatchObject({ onboarding_completed_by: "admin-a" });
        expect(receipt.onboarding_completed_at).toBeTruthy();
        expect(await repository.completeOnboarding(approved, "admin-b")).toBe(true);
        const [retried] =
          await tx`select onboarding_completed_at, onboarding_completed_by from request_access_requests where id=${approved}`;
        expect(retried).toEqual(receipt);
        expect(
          (await repository.listPage({ queue: "awaiting-onboarding" }, true)).rows.map(
            (row) => row.id,
          ),
        ).not.toContain(approved);
        expect(
          await repository.decide({ id: pending, status: "approved", reviewer: "admin-b" }),
        ).toEqual({ id: pending });
        expect(
          await repository.decide({ id: pending, status: "rejected", reviewer: "admin-a" }),
        ).toBeNull();
        expect(
          (await repository.listPage({ queue: "awaiting-onboarding" }, true)).rows.map(
            (row) => row.id,
          ),
        ).toContain(pending);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});
