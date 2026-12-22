import "dotenv/config";
import { afterAll, afterEach, describe, expect, it } from "vitest";

import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createDocumentRepository } from "./repository";

/**
 * H5: uploads are staged in Postgres in 2 MiB chunks so no single request
 * crosses Vercel's 4.5 MB body limit. These pin the SQL half: idempotent
 * per-index staging, refusal once an intent is no longer open, and cleanup by
 * both a successful finalize and the expired-upload sweep.
 */

const databaseUrl = process.env.TEST_DATABASE_URL;
const TIMEOUT_MS = 30_000;
const KEY_PREFIX = "documents/h5-chunk-test-";
const CHECKSUM = "9f64a747e1b97f131fabb6b447296c9b6f0201e79fb3c5356e6c77e89b6a806a";

let testSql: SqlClient | undefined;
function sqlForTests(): SqlClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required.");
  testSql ??= createSqlClient(databaseUrl, { max: 4 });
  return testSql;
}

async function intentFor(sql: SqlClient, overrides: { expectedSizeBytes?: number } = {}) {
  const [company] = await sql<{ id: string }[]>`
    select id from companies order by created_at asc limit 1`;
  if (!company) throw new Error("Chunk integration tests need a seeded company.");
  return createDocumentRepository({ sql }).createUploadIntent({
    companyId: company.id,
    requestedByAuthUserId: "h5-chunk-auth-user",
    category: "identity",
    fileName: "passport.pdf",
    contentType: "application/pdf",
    expectedSizeBytes: overrides.expectedSizeBytes ?? 4,
    checksum: CHECKSUM,
    objectKey: `${KEY_PREFIX}${crypto.randomUUID()}`,
    expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  });
}

describe.skipIf(!databaseUrl)("document upload chunk staging", () => {
  afterEach(async () => {
    await sqlForTests()`delete from document_upload_intents where object_key like ${KEY_PREFIX + "%"}`;
  });
  afterAll(async () => {
    if (testSql) await testSql.end();
  });

  it(
    "stages chunks in index order and treats a re-sent index as an overwrite, not a second row",
    async () => {
      const sql = sqlForTests();
      const repository = createDocumentRepository({ sql });
      const intent = await intentFor(sql);

      await repository.stageUploadChunk({
        intentId: intent.id,
        chunkIndex: 1,
        bytes: Uint8Array.from([9, 9]),
      });
      await repository.stageUploadChunk({
        intentId: intent.id,
        chunkIndex: 0,
        bytes: Uint8Array.from([1, 2]),
      });
      // A retry of the same index.
      await repository.stageUploadChunk({
        intentId: intent.id,
        chunkIndex: 1,
        bytes: Uint8Array.from([3, 4]),
      });

      const chunks = await repository.listUploadChunks(intent.id);
      expect(chunks.map((chunk) => chunk.chunkIndex)).toEqual([0, 1]);
      expect(chunks.map((chunk) => Array.from(chunk.bytes))).toEqual([
        [1, 2],
        [3, 4],
      ]);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses to stage against an intent that is finalized or expired",
    async () => {
      const sql = sqlForTests();
      const repository = createDocumentRepository({ sql });

      // Moved past 'created' directly rather than through finalizeUploadIntent,
      // which would also write documents/versions/scan jobs this file does not
      // own; the predicate under test is the intent's status.
      const finalized = await intentFor(sql);
      await sql`update document_upload_intents set status = 'uploaded' where id = ${finalized.id}`;
      await expect(
        repository.stageUploadChunk({
          intentId: finalized.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([1]),
        }),
      ).rejects.toThrow(/cannot accept/i);

      const lapsed = await intentFor(sql);
      await sql`update document_upload_intents set expires_at = now() - interval '1 minute'
        where id = ${lapsed.id}`;
      await expect(
        repository.stageUploadChunk({
          intentId: lapsed.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([1]),
        }),
      ).rejects.toThrow(/cannot accept/i);

      const [{ n }] = await sql<{ n: number }[]>`
        select count(*)::int n from document_upload_chunks
        where intent_id in (${finalized.id}, ${lapsed.id})`;
      expect(n).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a chunk over 2 MiB at the database too",
    async () => {
      const sql = sqlForTests();
      const repository = createDocumentRepository({ sql });
      const intent = await intentFor(sql, { expectedSizeBytes: 3 * 1024 * 1024 });
      await expect(
        repository.stageUploadChunk({
          intentId: intent.id,
          chunkIndex: 0,
          bytes: new Uint8Array(2 * 1024 * 1024 + 1),
        }),
      ).rejects.toThrow();
    },
    TIMEOUT_MS,
  );

  it(
    "deletes staged chunks on request",
    async () => {
      const sql = sqlForTests();
      const repository = createDocumentRepository({ sql });
      const intent = await intentFor(sql);
      await repository.stageUploadChunk({
        intentId: intent.id,
        chunkIndex: 0,
        bytes: Uint8Array.from([1, 2, 3, 4]),
      });
      await repository.deleteUploadChunks(intent.id);
      expect(await repository.listUploadChunks(intent.id)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "drops staged chunks of expired intents in the expiry sweep and keeps open ones",
    async () => {
      const sql = sqlForTests();
      const repository = createDocumentRepository({ sql });
      const open = await intentFor(sql);
      const lapsed = await intentFor(sql);
      for (const intent of [open, lapsed]) {
        await repository.stageUploadChunk({
          intentId: intent.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([1, 2]),
        });
      }
      await sql`update document_upload_intents set expires_at = now() - interval '1 minute'
        where id = ${lapsed.id}`;

      const expired = await repository.expireUploads(new Date().toISOString());
      expect(expired.map((row) => row.id)).toContain(lapsed.id);

      expect(await repository.listUploadChunks(lapsed.id)).toEqual([]);
      expect(await repository.listUploadChunks(open.id)).toHaveLength(1);
    },
    TIMEOUT_MS,
  );
});
