import { z } from "zod";
import { planSchema, subscriptionSchema } from "./subscriptions.ts";
export const templates = {
  alpha: "青嶼秘書事務所",
  beta: "星港企業服務",
  gamma: "朗峰會計事務所",
  delta: "嶺南商務顧問",
  echo: "澄灣秘書服務",
  foxtrot: "晴海會計事務所",
} as const;
export const steps = ["workspace", "schema", "identity", "storage", "verify"] as const;
export const stepNames = {
  workspace: "隔離工作空間",
  schema: "申報資料庫",
  identity: "示例管理員",
  storage: "私人文件儲存",
  verify: "隔離及暫停檢查",
};
export const statuses = { queued: "排隊中", running: "開通中", blocked: "需處理", ready: "已就緒" };
const attempt = z.number().int().positive();
const id = z.uuid();
const firm = z.enum(Object.keys(templates) as (keyof typeof templates)[]);
const plan = planSchema;

export const command = z.union([
  z.strictObject({ action: z.literal("create"), firm, plan }),
  z.strictObject({ action: z.literal("retry"), id, attempt }),
  z.strictObject({ action: z.literal("verify"), id, attempt }),
  ...(["activate", "suspend", "resume", "cancel"] as const).map((action) =>
    z.strictObject({
      action: z.literal(action),
      id,
      revision: z.number().int().positive(),
    }),
  ),
  z.strictObject({
    action: z.literal("changePlan"),
    id,
    plan: planSchema,
    revision: z.number().int().positive(),
  }),
]);
export type Command = z.infer<typeof command>;
export type Step = (typeof steps)[number];
const receipt = z.strictObject({
  workspace: z.string(),
  database: z.string(),
  issuer: z.string(),
  storage: z.string(),
  activeReminders: z.literal(0),
  contacts: z.literal(0),
  outbox: z.literal(0),
  companies: z.number().int().nonnegative(),
  protected: z.literal(true),
  dispatch: z.literal(false),
  cron: z.literal(false),
});
export type Receipt = z.infer<typeof receipt>;
export const recordSchema = z.strictObject({
  id,
  firm,
  plan,
  subscription: subscriptionSchema,
  status: z.enum(["queued", "running", "ready", "blocked"]),
  attempt,
  step: z.enum(steps),
  receipt: receipt.nullable(),
  history: z.array(
    z.strictObject({
      at: z.string(),
      event: z.enum(["create", "retry", "verify", "passed", "failed", "disposed"]),
      step: z.enum(steps),
      attempt,
    }),
  ),
});
export type Firm = z.infer<typeof recordSchema>;
export type Provider = (step: Step, firm: Firm) => Promise<Receipt | undefined>;
// Only a confirmed absence may return a job to the creation step. A timeout
// or ownership mismatch must leave the current resource untouched.
export class WorkspaceMissing extends Error {}
export function bindings(f: Firm) {
  const suffix = id.parse(f.id).replaceAll("-", "");
  return {
    workspace: `comsec-e5-${suffix}`,
    database: `e5_${suffix}`,
    issuer: `https://${suffix}.example.invalid`,
    storage: `private-${suffix}`,
  };
}
export function verified(f: Firm, value: unknown) {
  const actual = receipt.parse(value);
  for (const [key, expected] of Object.entries(bindings(f)))
    if (actual[key as keyof Receipt] !== expected) throw Error("Mismatched firm");
  return actual;
}
