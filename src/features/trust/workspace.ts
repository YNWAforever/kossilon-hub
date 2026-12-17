import type { TransactionSql } from "postgres";
import { z } from "zod";
import { currentDataMode } from "@/features/runtime/data-mode";
import { currentProviderMode } from "@/server/provider-mode";
import { sha256 } from "./digest";

const neonStorage = /^https:\/\/(br-[a-z0-9-]+)\.storage\.[a-z0-9.-]+\.aws\.neon\.tech$/;

const workspaceSchema = z.strictObject({
  id: z.uuid(),
  firm: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{1,62}$/)
    .refine((id) => id !== "kossilon-demo"),
  environment: z.enum(["production", "preview"]),
  account: z.union([z.string().regex(/^[a-f0-9]{32}$/), z.string().regex(neonStorage)]),
  bucket: z.string().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/),
  issuer: z.url().refine((value) => {
    if (!URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  }),
});
export type Workspace = z.infer<typeof workspaceSchema> & { recoveryConfigured: boolean };

// The database must independently prove the branch and enrolled scope. Never
// take a firm, object prefix, branch or connection string from a request.
export function recoveryRuntime(env: Record<string, unknown> = process.env) {
  const neon = env.R2_ACCOUNT_ID === "neon-object-storage";
  if (
    currentDataMode() !== "production" ||
    currentProviderMode() !== "live" ||
    env.DOCUMENTS_BUCKET ||
    (neon
      ? typeof env.R2_ENDPOINT !== "string" || !neonStorage.test(env.R2_ENDPOINT)
      : !!env.R2_ENDPOINT)
  )
    return null;
  const parsed = workspaceSchema.safeParse({
    id: env.TRUST_WORKSPACE_ID,
    firm: env.FIRM_ID,
    environment: env.VERCEL_ENV,
    account: neon ? env.R2_ENDPOINT : env.R2_ACCOUNT_ID,
    bucket: env.R2_BUCKET_NAME,
    issuer: env.NEON_AUTH_URL,
  });
  if (!parsed.success) return null;
  const key = typeof env.TRUST_RECOVERY_SECRET === "string" ? env.TRUST_RECOVERY_SECRET.trim() : "";
  const shared = [
    env.TRUST_ALERT_PROBE_SECRET,
    env.NEON_AUTH_COOKIE_SECRET,
    env.CRON_SECRET,
    env.DOCUMENT_SCANNER_API_KEY,
    env.R2_SECRET_ACCESS_KEY,
  ].some((value) => typeof value === "string" && value.trim() === key);
  const secret = key.length >= 32 && !shared ? key : null;
  return { workspace: { ...parsed.data, recoveryConfigured: !!secret }, secret };
}

export async function boundWorkspace(tx: TransactionSql, w: Workspace, write: boolean) {
  const [identity] =
    await tx`select current_database() as db,current_setting('neon.branch_id',true) as branch,
    exists(select from public.schema_migrations where id='0089_tenant_trust.sql') as installed`;
  if (!identity?.installed || !identity.branch || !identity.db) return null;
  const storageBranch = neonStorage.exec(w.account)?.[1];
  if (storageBranch && storageBranch !== identity.branch) return null;
  const scope = await sha256(
    JSON.stringify([
      w.id,
      w.environment,
      w.firm,
      identity.db,
      identity.branch,
      w.account,
      w.bucket,
      w.issuer,
    ]),
  );
  const [binding] = await tx<
    {
      scope: string;
      capture_hours: number;
      restore_hours: number;
      held: boolean;
      retained: boolean;
      retain_until: Date | null;
    }[]
  >`select scope_sha256 as scope,capture_hours,restore_hours,retention_hold as held,
    coalesce(retain_until>clock_timestamp(),false) as retained,retain_until
    from public.trust_workspace where singleton and id=${w.id} and scope_sha256=${scope}
    ${write ? tx`for update` : tx``}`;
  return binding ?? null;
}

export type Binding = NonNullable<Awaited<ReturnType<typeof boundWorkspace>>>;
