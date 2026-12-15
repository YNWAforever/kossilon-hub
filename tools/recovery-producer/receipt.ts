import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const timestamp = z.iso.datetime({ precision: 3 });
const common = { scope: hash, observedAt: timestamp };

export const evidenceSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    ...common,
    kind: z.literal("capture"),
    archiveSha256: hash,
    archiveBytes: z.int().positive(),
    databaseSha256: hash,
    storageSha256: hash,
    objects: z.int().nonnegative(),
  }),
  z.strictObject({ ...common, kind: z.literal("capture-failed") }),
  z
    .strictObject({
      ...common,
      kind: z.literal("restore"),
      isolated: z.literal(true),
      captureId: z.uuid(),
      archiveSha256: hash,
      databaseSha256: hash.nullable(),
      storageSha256: hash.nullable(),
      objects: z.int().nonnegative().nullable(),
    })
    .refine(
      (value) => (value.storageSha256 === null) === (value.objects === null),
      "Storage digest and object count must be omitted together",
    ),
]);

export type RecoveryEvidence = z.infer<typeof evidenceSchema>;
export type RecoveryReceipt = RecoveryEvidence & {
  version: 1;
  id: string;
  submittedAt: string;
};

const maxAgeMs = 5 * 60_000;

export function buildRecoveryReceipt(
  value: unknown,
  options: { now?: Date; id?: string } = {},
): RecoveryReceipt {
  const parsed = evidenceSchema.safeParse(value);
  if (!parsed.success) throw new Error("Recovery evidence is malformed.");
  const now = options.now ?? new Date();
  const observed = Date.parse(parsed.data.observedAt);
  if (
    !Number.isFinite(now.getTime()) ||
    !Number.isFinite(observed) ||
    observed > now.getTime() ||
    now.getTime() - observed > maxAgeMs
  ) {
    throw new Error("Recovery evidence is stale or has an invalid clock.");
  }
  return {
    version: 1,
    id: options.id ?? randomUUID(),
    submittedAt: now.toISOString(),
    ...parsed.data,
  } as RecoveryReceipt;
}

type Fetcher = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export async function sendSignedReceipt(input: {
  endpoint: string;
  secret: string;
  receipt: RecoveryReceipt;
  fetcher?: Fetcher;
  timeoutMs?: number;
}): Promise<{ ok: true; status: 201 } | { ok: false; status: number }> {
  let endpoint: URL;
  try {
    endpoint = new URL(input.endpoint);
  } catch {
    throw new Error("A dedicated HTTPS recovery endpoint is required.");
  }
  if (
    endpoint.protocol !== "https:" ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    endpoint.pathname !== "/api/trust/recovery"
  ) {
    throw new Error("A dedicated HTTPS recovery endpoint is required.");
  }
  if (input.secret.trim().length < 32)
    throw new Error(
      "Recovery secret must contain at least 32 characters in the process environment.",
    );
  const body = JSON.stringify(input.receipt);
  const signature = createHmac("sha256", input.secret.trim()).update(body, "utf8").digest("hex");
  try {
    const response = await (input.fetcher ?? fetch)(endpoint, {
      method: "POST",
      redirect: "manual",
      headers: {
        "content-type": "application/json",
        "x-kossilon-signature": signature,
      },
      body,
      signal: AbortSignal.timeout(input.timeoutMs ?? 20_000),
    });
    await response.body?.cancel();
    return response.status === 201
      ? { ok: true, status: 201 }
      : { ok: false, status: response.status };
  } catch {
    return { ok: false, status: 0 };
  }
}
