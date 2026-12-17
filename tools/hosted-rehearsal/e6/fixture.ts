import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createSqlClient } from "@/server/db/client";
import { createR2S3Bucket } from "@/server/r2-s3-bucket";
import { createDocumentStorage } from "@/features/documents/storage";
import { createDocumentRepository } from "@/features/documents/repository";
import { bucket, type credentials } from "./providers.ts";

type Secrets = Awaited<ReturnType<typeof credentials>>;
export const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const connect = (url: string) => createSqlClient(url, { ssl: "require", max: 1 });
export const store = (keys: Secrets, name = bucket) =>
  createDocumentStorage(
    createR2S3Bucket({
      accountId: "neon-object-storage",
      accessKeyId: keys.access,
      secretAccessKey: keys.secret,
      endpoint: keys.storage,
      bucketName: name,
    }),
  );
export async function branchIs(sql: ReturnType<typeof connect>, branch: string) {
  const [row] =
    await sql`select current_database() as db,current_setting('neon.branch_id',true) as branch`;
  assert(row.db === "neondb" && row.branch === branch);
}
export async function counts(sql: ReturnType<typeof connect>) {
  const [row] =
    await sql`select (select count(*)::int from companies) companies,(select count(*)::int from annual_return_cases) filings,(select count(*)::int from company_contacts) contacts,(select count(*)::int from notification_outbox) outbox,(select count(*)::int from companies where reminder_activation_id is not null) enabled,(select count(*)::int from maintenance_runs) runs,(select count(*)::int from maintenance_job_runs) jobs,(select count(*)::int from schema_migrations) migrations`;
  assert([row.contacts, row.outbox, row.enabled, row.runs, row.jobs].every((n) => n === 0));
  return row;
}
export function fixture(runId: string) {
  function id(kind: string) {
    const h = sha(`${runId}:${kind}`);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
  }
  const title = "Fictional E6 Beta Limited";
  const stream = `BT /F1 15 Tf 50 720 Td (${title}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.4\n",
    xref = "xref\n0 6\n0000000000 65535 f \n";
  objects.forEach((object, i) => {
    xref += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const body = new TextEncoder().encode(
    pdf + xref + `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`,
  );
  return {
    team: id("team"),
    owner: id("owner"),
    company: id("company"),
    filing: id("filing"),
    title,
    registration: "E5F0001",
    email: `e6-${runId}@example.invalid`,
    key: `documents/${id("pdf")}`,
    fileName: "e6-fictional-filing.pdf",
    body,
    checksum: sha(body),
  };
}
export async function verifyFixture(
  sql: ReturnType<typeof connect>,
  storage: ReturnType<typeof store>,
  f: ReturnType<typeof fixture>,
) {
  const row = await counts(sql);
  if (!row.companies) return null;
  assert(row.companies === 1 && row.filings === 1);
  const [company] =
    await sql`select c.id,c.company_name,c.cr_number,a.id as filing from companies c join annual_return_cases a on a.company_id=c.id`;
  assert(
    company.id === f.company &&
      company.filing === f.filing &&
      company.company_name === f.title &&
      company.cr_number === f.registration,
  );
  const [intent] =
    await sql`select status,document_id from document_upload_intents where object_key=${f.key}`;
  // The repository finalizes the version and scan state transactionally.
  // createUploadIntent reconciles the unique object key after an interruption.
  if (intent?.status !== "available") return null;
  const doc = await createDocumentRepository({ sql }).getDocument(intent.document_id);
  const object = await storage.get(f.key);
  assert(
    doc?.verifiedChecksum === f.checksum &&
      doc.currentVersionId &&
      object?.checksum === f.checksum &&
      object.contentType === "application/pdf" &&
      object.sizeBytes === f.body.byteLength &&
      sha(new Uint8Array(object.body)) === f.checksum,
  );
  return { document: doc.id, version: doc.currentVersionId, checksum: f.checksum, counts: row };
}
export async function seed(
  sql: ReturnType<typeof connect>,
  storage: ReturnType<typeof store>,
  f: ReturnType<typeof fixture>,
) {
  const row = await counts(sql);
  if (!row.companies) {
    const [user] = await sql`select id from neon_auth."user" where email=${f.email}`;
    assert(user);
    await sql.begin(async (tx) => {
      await tx`insert into teams(id,name) values(${f.team},'Fictional E6 Beta Team')`;
      await tx`insert into users(id,name,email,role,team_id) values(${f.owner},'Fictional E6 Beta Staff',${f.email},'Admin',${f.team})`;
      await tx`insert into staff_profiles(user_id,auth_user_id,role,team_id) values(${f.owner},${user.id},'Admin',${f.team})`;
      await tx`insert into companies(id,company_name,cr_number,br_number,incorporation_date,annual_return_basis_date,registered_office,company_secretary,assigned_owner_id,assigned_team_id) values(${f.company},${f.title},${f.registration},${f.registration},'2021-01-01','2026-01-01','Fictional office','Fictional secretary',${f.owner},${f.team})`;
      await tx`insert into annual_return_cases(id,company_id,return_year,made_up_date,filing_due_date,current_status,owner_id) values(${f.filing},${f.company},2026,'2026-11-01','2026-12-15','Documents pending',${f.owner})`;
    });
  }
  if (await verifyFixture(sql, storage, f)) return;
  const object = await storage.get(f.key);
  if (object)
    assert(object.checksum === f.checksum && sha(new Uint8Array(object.body)) === f.checksum);
  else
    await storage.put({
      objectKey: f.key,
      body: f.body,
      checksum: f.checksum,
      sizeBytes: f.body.length,
      contentType: "application/pdf",
    });
  const [actor] =
    await sql`select auth_user_id from staff_profiles where user_id=${f.owner} and active`;
  const repo = createDocumentRepository({ sql });
  const intent = await repo.createUploadIntent({
    companyId: f.company,
    caseId: f.filing,
    requestedByAuthUserId: actor.auth_user_id,
    category: "identity",
    fileName: f.fileName,
    contentType: "application/pdf",
    expectedSizeBytes: f.body.length,
    checksum: f.checksum,
    objectKey: f.key,
    expiresAt: new Date(Date.now() + 900000).toISOString(),
  });
  const doc = intent.documentId
    ? await repo.getDocument(intent.documentId)
    : await repo.finalizeUploadIntent({
        intentId: intent.id,
        uploadedBy: f.owner,
        source: "staff",
      });
  assert(doc?.currentVersionId);
  await repo.recordScanResult(
    intent.id,
    {
      status: "clean",
      providerReference: "e6-generated-fictional-pdf-only",
      verifiedChecksum: f.checksum,
      verifiedByteSize: f.body.length,
      documentVersionId: doc.currentVersionId,
    },
    { verdictSource: "provider", expectedVersionId: doc.currentVersionId },
  );
}
