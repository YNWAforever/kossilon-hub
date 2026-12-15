import { z } from "zod";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const time = z.iso.datetime({ precision: 3 });
const common = {
  version: z.literal(1),
  id: z.uuid(),
  scope: hash,
  observedAt: time,
  submittedAt: time,
};
const inventory = {
  archiveSha256: hash,
  databaseSha256: hash,
  storageSha256: hash,
  objects: z.int().nonnegative(),
};
const receiptSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("capture"),
    ...inventory,
    archiveBytes: z.int().positive(),
  }),
  z.strictObject({ ...common, kind: z.literal("capture-failed") }),
  z.strictObject({
    ...common,
    kind: z.literal("restore"),
    captureId: z.uuid(),
    isolated: z.literal(true),
    archiveSha256: hash,
    databaseSha256: hash.nullable(),
    storageSha256: hash.nullable(),
    objects: inventory.objects.nullable(),
  }),
]);
export type RecoveryReceipt = z.infer<typeof receiptSchema>;
const limit = 8192;
const maxDelay = 5 * 60_000;

export function validReceipt(value: unknown, now: number) {
  const parsed = receiptSchema.safeParse(value);
  if (!parsed.success || !Number.isFinite(now)) return null;
  const r = parsed.data;
  const submitted = Date.parse(r.submittedAt),
    observed = Date.parse(r.observedAt);
  if (observed > submitted || submitted > now || now - observed > maxDelay) return null;
  if (
    r.kind === "restore" &&
    ((r.objects === null) !== (r.storageSha256 === null) || r.id === r.captureId)
  )
    return null;
  return r;
}

async function readLimited(request: Request) {
  if (Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const buffer = new Uint8Array(limit);
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return buffer.slice(0, length);
      if (length + value.length > limit) {
        await reader.cancel();
        return null;
      }
      buffer.set(value, length);
      length += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

function result(status: number) {
  return Response.json(
    { ok: status === 201 },
    { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } },
  );
}

export function createRecoveryHttpHandler(input: {
  secret: string | null;
  now: () => Date;
  store: (receipt: RecoveryReceipt) => Promise<boolean>;
}) {
  return async (request: Request) => {
    if (!input.secret || input.secret.trim().length < 32) return result(503);
    if (request.method !== "POST") return result(405);
    if (
      request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json"
    )
      return result(415);
    const signature = request.headers.get("x-kossilon-signature");
    if (!signature || !hash.safeParse(signature).success) return result(401);
    try {
      const bytes = await readLimited(request);
      if (!bytes) return result(413);
      const key = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(input.secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const mac = Uint8Array.from(signature.match(/../g)!, (value) => parseInt(value, 16));
      if (!(await crypto.subtle.verify("HMAC", key, mac, bytes))) return result(401);
      const receipt = validReceipt(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
        input.now().getTime(),
      );
      if (!receipt) return result(400);
      try {
        return result((await input.store(receipt)) ? 201 : 409);
      } catch {
        return result(503);
      }
    } catch {
      return result(400);
    }
  };
}
