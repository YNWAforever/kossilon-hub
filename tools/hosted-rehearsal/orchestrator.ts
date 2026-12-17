import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  createPlan,
  hostedBoundary,
  planSchema,
  validatePlan,
  type HostedFirm,
  type HostedPlan,
} from "./guards.ts";

export const providerIds = ["vercel", "neon", "r2"] as const;
export type ProviderId = (typeof providerIds)[number];
export const targetEvidenceSchema = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("vercel"),
    teamId: z.literal(hostedBoundary.vercel.teamId),
    slug: z.literal(hostedBoundary.vercel.teamSlug),
  }),
  z.strictObject({
    provider: z.literal("neon"),
    orgId: z.literal(hostedBoundary.neon.orgId),
    plan: z.literal(hostedBoundary.neon.plan),
  }),
  z.strictObject({
    provider: z.literal("r2"),
    accountId: z.literal(hostedBoundary.cloudflare.accountId),
  }),
]);
export type TargetEvidence = z.infer<typeof targetEvidenceSchema>;
const resourceSchema = z.strictObject({ id: z.string().min(1), name: z.string().min(1) });
export type Resource = z.infer<typeof resourceSchema>;
const evidenceSchema = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: z.literal("vercel"),
    id: z.string().regex(/^prj_[A-Za-z0-9]+$/),
    name: z.string(),
    teamId: z.literal(hostedBoundary.vercel.teamId),
    protected: z.literal(true),
    deployments: z.literal(0),
    aliases: z.literal(0),
    envs: z.literal(0),
  }),
  z.strictObject({
    provider: z.literal("neon"),
    id: z.string().regex(/^[a-z]+(?:-[a-z]+)+-\d{8}$/),
    name: z.string(),
    orgId: z.literal(hostedBoundary.neon.orgId),
    plan: z.literal(hostedBoundary.neon.plan),
    region: z.literal(hostedBoundary.neon.region),
    pgVersion: z.literal(hostedBoundary.neon.pgVersion),
    branches: z.literal(1),
  }),
  z.strictObject({
    provider: z.literal("r2"),
    name: z.string(),
    accountId: z.literal(hostedBoundary.cloudflare.accountId),
    publicAccess: z.literal(false),
  }),
]);
export type ProviderEvidence = z.infer<typeof evidenceSchema>;
export interface HostedProvider {
  readonly id: ProviderId;
  checkTarget(): Promise<TargetEvidence>;
  find(plan: HostedPlan): Promise<Resource | null>;
  create(plan: HostedPlan): Promise<Resource>;
  inspect(plan: HostedPlan, resource: Resource): Promise<ProviderEvidence>;
  destroy(plan: HostedPlan, resource: Resource): Promise<void>;
}
export class RunExists extends Error {}
export function validateTarget(value: unknown): TargetEvidence {
  return targetEvidenceSchema.parse(value);
}
export function validateResource(id: ProviderId, plan: HostedPlan, value: unknown): Resource {
  const checkedPlan = validatePlan(plan);
  const resource = resourceSchema.parse(value);
  if (resource.name !== checkedPlan.name) throw Error("Resource identity mismatch");
  if (id === "vercel" && !/^prj_[A-Za-z0-9]+$/.test(resource.id))
    throw Error("Resource identity mismatch");
  if (id === "neon" && !/^[a-z]+(?:-[a-z]+)+-\d{8}$/.test(resource.id))
    throw Error("Resource identity mismatch");
  if (id === "r2" && resource.id !== checkedPlan.name) throw Error("Resource identity mismatch");
  return resource;
}
export function validateEvidence(value: unknown, plan: HostedPlan): ProviderEvidence {
  const checkedPlan = validatePlan(plan);
  const evidence = evidenceSchema.parse(value);
  if (evidence.name !== checkedPlan.name) throw Error("Evidence identity mismatch");
  if (
    evidence.provider === "neon" &&
    (evidence.orgId !== checkedPlan.providers.neon.orgId ||
      evidence.plan !== checkedPlan.providers.neon.plan ||
      evidence.region !== checkedPlan.providers.neon.region ||
      evidence.pgVersion !== checkedPlan.providers.neon.pgVersion)
  )
    throw Error("Evidence boundary mismatch");
  if (evidence.provider === "vercel" && evidence.teamId !== checkedPlan.providers.vercel.teamId)
    throw Error("Evidence boundary mismatch");
  if (
    evidence.provider === "r2" &&
    (evidence.accountId !== checkedPlan.providers.r2.accountId || evidence.publicAccess)
  )
    throw Error("Evidence boundary mismatch");
  return evidence;
}
const failureSchema = z.strictObject({
  provider: z.enum(providerIds).nullable(),
  phase: z.enum(["lease", "target", "find", "create", "inspect"]),
  code: z.string().regex(/^[a-z_]+$/),
});
const cleanupFailureSchema = z.strictObject({
  provider: z.enum(providerIds),
  code: z.literal("sandbox_provider_cleanup_failed"),
});
const stepSchema = z.strictObject({
  provider: z.enum(providerIds),
  status: z.enum(["pending", "creating", "created", "verified", "deleting", "deleted"]),
  resource: resourceSchema.nullable(),
  evidence: evidenceSchema.nullable(),
});
const recordSchema = z.strictObject({
  version: z.literal(1),
  plan: planSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  state: z.enum([
    "planned",
    "ready",
    "rejected",
    "rolling_back",
    "rolled_back",
    "rollback_blocked",
    "cleaned",
  ]),
  verified: z.boolean(),
  targets: z.array(targetEvidenceSchema),
  steps: z.array(stepSchema),
  failure: failureSchema.nullable(),
  cleanupFailures: z.array(cleanupFailureSchema),
});
export type RehearsalRecord = z.infer<typeof recordSchema>;
type Phase = z.infer<typeof failureSchema>["phase"];
export function journalPath(root: string, runId: string) {
  const id = planSchema.shape.runId.parse(runId);
  return join(root, "runs", id + ".json");
}
function save(root: string, value: RehearsalRecord) {
  const record = recordSchema.parse(value);
  const file = journalPath(root, record.plan.runId);
  mkdirSync(join(root, "runs"), { recursive: true, mode: 0o700 });
  const temporary = file + ".tmp-" + randomUUID();
  writeFileSync(temporary, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
  renameSync(temporary, file);
  return record;
}
function load(root: string, runId: string) {
  const file = journalPath(root, runId);
  if (!existsSync(file)) throw Error("Unknown rehearsal journal");
  const record = recordSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  validatePlan(record.plan);
  if (file !== journalPath(root, record.plan.runId)) throw Error("Journal path mismatch");
  return record;
}
function ordered(providers: readonly HostedProvider[]) {
  if (
    providers.length !== providerIds.length ||
    new Set(providers.map((provider) => provider.id)).size !== providerIds.length ||
    providerIds.some((id) => !providers.some((provider) => provider.id === id))
  )
    throw Error("A complete isolated provider set is required");
  return providerIds.map((id) => providers.find((provider) => provider.id === id)!);
}
export class HostedRehearsal {
  private root: string;
  private providers: HostedProvider[];
  private now: () => Date;
  constructor(
    root: string,
    providers: readonly HostedProvider[],
    options: { now?: () => Date } = {},
  ) {
    this.root = root;
    this.providers = ordered(providers);
    this.now = options.now ?? (() => new Date());
  }
  async run(
    firm: HostedFirm,
    options: { runId: string; cleanup?: boolean },
  ): Promise<RehearsalRecord> {
    const plan = createPlan(firm, options.runId, this.now());
    const file = journalPath(this.root, plan.runId);
    if (existsSync(file)) throw new RunExists("A rehearsal journal already exists for this run");
    const at = this.now().toISOString();
    let record: RehearsalRecord = {
      version: 1,
      plan,
      createdAt: at,
      updatedAt: at,
      state: "planned",
      verified: false,
      targets: [],
      steps: providerIds.map((provider) => ({
        provider,
        status: "pending",
        resource: null,
        evidence: null,
      })),
      failure: null,
      cleanupFailures: [],
    };
    record = save(this.root, record);
    if (Date.parse(at) >= Date.parse(plan.expiresAt)) {
      record.state = "rejected";
      record.failure = { provider: null, phase: "lease", code: "sandbox_lease_expired" };
      return this.commit(record);
    }
    let provider: ProviderId | null = null;
    let phase: Phase = "target";
    let mutating = false;
    try {
      for (const item of this.providers) {
        provider = item.id;
        const target = validateTarget(await item.checkTarget());
        if (target.provider !== item.id) throw Error("Provider identity mismatch");
        record.targets.push(target);
        this.commit(record);
      }
      phase = "find";
      for (const item of this.providers) {
        provider = item.id;
        if (await item.find(plan)) throw Error("Planned resource already exists");
      }
      mutating = true;
      for (const item of this.providers) {
        provider = item.id;
        phase = "create";
        const step = record.steps.find((candidate) => candidate.provider === item.id)!;
        step.status = "creating";
        this.commit(record);
        const resource = validateResource(item.id, plan, await item.create(plan));
        step.resource = resource;
        step.status = "created";
        this.commit(record);
      }
      for (const item of this.providers) {
        provider = item.id;
        phase = "inspect";
        const step = record.steps.find((candidate) => candidate.provider === item.id)!;
        if (!step.resource) throw Error("Missing created resource");
        const evidence = validateEvidence(await item.inspect(plan, step.resource), plan);
        if (
          evidence.provider !== item.id ||
          (evidence.provider !== "r2" && evidence.id !== step.resource.id)
        )
          throw Error("Provider evidence identity mismatch");
        step.evidence = evidence;
        step.status = "verified";
        this.commit(record);
      }
      record.verified = true;
      record.state = "ready";
      this.commit(record);
    } catch {
      const failure = { provider, phase, code: "sandbox_provider_operation_failed" };
      if (!mutating) {
        record.state = "rejected";
        record.failure = failure;
        return this.commit(record);
      }
      return this.remove(record, failure);
    }
    return options.cleanup === false ? recordSchema.parse(record) : this.remove(record, null);
  }
  private commit(record: RehearsalRecord) {
    record.updatedAt = this.now().toISOString();
    return save(this.root, record);
  }
  async remove(record: RehearsalRecord, failure: RehearsalRecord["failure"]) {
    if (failure) record.failure = failure;
    record.state = "rolling_back";
    this.commit(record);
    for (const provider of [...this.providers].reverse()) {
      const step = record.steps.find((candidate) => candidate.provider === provider.id)!;
      if (!["creating", "created", "verified", "deleting"].includes(step.status)) continue;
      record.cleanupFailures = record.cleanupFailures.filter(
        (item) => item.provider !== provider.id,
      );
      let resource = step.resource;
      try {
        if (!resource) {
          const found = await provider.find(record.plan);
          if (!found) {
            step.status = "deleted";
            this.commit(record);
            continue;
          }
          resource = validateResource(provider.id, record.plan, found);
        }
        step.resource = resource;
        step.status = "deleting";
        this.commit(record);
        await provider.destroy(record.plan, resource);
        if (await provider.find(record.plan)) throw Error("Resource still present");
        step.status = "deleted";
        this.commit(record);
      } catch {
        step.status = "deleting";
        if (!record.cleanupFailures.some((item) => item.provider === provider.id))
          record.cleanupFailures.push({
            provider: provider.id,
            code: "sandbox_provider_cleanup_failed",
          });
        this.commit(record);
        break;
      }
    }
    record.state = record.cleanupFailures.length
      ? "rollback_blocked"
      : record.verified
        ? "cleaned"
        : "rolled_back";
    return this.commit(record);
  }
}
export async function cleanupRehearsal(
  root: string,
  runId: string,
  providers: readonly HostedProvider[],
) {
  const record = load(root, runId);
  if (record.state === "cleaned" || record.state === "rolled_back") return record;
  return new HostedRehearsal(root, providers).remove(record, record.failure);
}
