import { afterAll, describe, expect, it } from "vitest";
import { createSqlClient, type SqlClient } from "@/server/db/client";
import { createNarImportRepository } from "./repository";

/**
 * H5: the SQL half of the NAR workbook's chunked upload. A session is opened only
 * for a current verified Admin, sweeps expired sessions (and their chunks), and
 * accepts a re-sent chunk index as an overwrite while it is unexpired.
 */

const databaseUrl = process.env.TEST_DATABASE_URL;
const TIMEOUT_MS = 30_000;
const team = "10000000-0000-0000-0000-000000000001";
const SHA = "a".repeat(64);

let testSql: SqlClient | undefined;
function sqlForTests(): SqlClient {
  if (!databaseUrl) throw new Error("TEST_DATABASE_URL is required.");
  testSql ??= createSqlClient(databaseUrl, { max: 2 });
  return testSql;
}

async function withAdmin(
  role: "Admin" | "Staff",
  run: (identity: { userId: string; authUserId: string }) => Promise<void>,
) {
  const sql = sqlForTests();
  const userId = crypto.randomUUID();
  const authUserId = `h5-nar-upload-${userId}`;
  await sql`insert into users(id,name,email,role,team_id,active)
    values(${userId},'Synthetic H5 uploader',${userId + "@example.test"},${role},${team},true)`;
  await sql`insert into staff_profiles(user_id,auth_user_id,role,team_id,active)
    values(${userId},${authUserId},${role},${team},true)`;
  try {
    await run({ userId, authUserId });
  } finally {
    await sql`delete from nar_import_upload_sessions where created_by = ${userId}`;
    await sql`delete from staff_profiles where user_id = ${userId}`;
    await sql`delete from users where id = ${userId}`;
  }
}

describe.skipIf(!databaseUrl)("NAR import upload sessions", () => {
  afterAll(async () => {
    if (testSql) await testSql.end();
  });

  it(
    "opens a session for a current Admin, stages idempotently, and deletes chunks with the session",
    async () => {
      await withAdmin("Admin", async ({ userId, authUserId }) => {
        const repository = createNarImportRepository({ sql: sqlForTests() });
        const session = await repository.createUploadSession({
          authUserId,
          createdBy: userId,
          fileName: "nar.xlsx",
          sizeBytes: 4,
          sha256: SHA,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        expect(await repository.getUploadSession(session.id)).toMatchObject({
          authUserId,
          fileName: "nar.xlsx",
          sizeBytes: 4,
          sha256: SHA,
        });

        await repository.stageUploadChunk({
          sessionId: session.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([9, 9, 9, 9]),
        });
        await repository.stageUploadChunk({
          sessionId: session.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([1, 2, 3, 4]),
        });
        const chunks = await repository.listUploadChunks(session.id);
        expect(chunks.map((chunk) => [chunk.chunkIndex, Array.from(chunk.bytes)])).toEqual([
          [0, [1, 2, 3, 4]],
        ]);

        await repository.deleteUploadSession(session.id);
        expect(await repository.getUploadSession(session.id)).toBeNull();
        expect(await repository.listUploadChunks(session.id)).toEqual([]);
      });
    },
    TIMEOUT_MS,
  );

  it(
    "refuses a non-Admin at the database and refuses chunks for an expired session",
    async () => {
      await withAdmin("Staff", async ({ userId, authUserId }) => {
        const repository = createNarImportRepository({ sql: sqlForTests() });
        await expect(
          repository.createUploadSession({
            authUserId,
            createdBy: userId,
            fileName: "nar.xlsx",
            sizeBytes: 4,
            sha256: SHA,
            expiresAt: new Date(Date.now() + 60_000).toISOString(),
          }),
        ).rejects.toThrow(/Forbidden/);
      });
      await withAdmin("Admin", async ({ userId, authUserId }) => {
        const sql = sqlForTests();
        const repository = createNarImportRepository({ sql });
        const session = await repository.createUploadSession({
          authUserId,
          createdBy: userId,
          fileName: "nar.xlsx",
          sizeBytes: 4,
          sha256: SHA,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        await repository.stageUploadChunk({
          sessionId: session.id,
          chunkIndex: 0,
          bytes: Uint8Array.from([1, 2, 3, 4]),
        });
        await sql`update nar_import_upload_sessions set expires_at = now() - interval '1 minute'
          where id = ${session.id}`;
        await expect(
          repository.stageUploadChunk({
            sessionId: session.id,
            chunkIndex: 0,
            bytes: Uint8Array.from([5, 6, 7, 8]),
          }),
        ).rejects.toThrow(/cannot accept/i);

        // Opening the next session sweeps the expired one, chunks included.
        const next = await repository.createUploadSession({
          authUserId,
          createdBy: userId,
          fileName: "nar-2.xlsx",
          sizeBytes: 4,
          sha256: SHA,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        });
        expect(await repository.getUploadSession(session.id)).toBeNull();
        const [{ n }] = await sql<{ n: number }[]>`
          select count(*)::int n from nar_import_upload_chunks where session_id = ${session.id}`;
        expect(n).toBe(0);
        expect(await repository.getUploadSession(next.id)).not.toBeNull();
      });
    },
    TIMEOUT_MS,
  );
});
