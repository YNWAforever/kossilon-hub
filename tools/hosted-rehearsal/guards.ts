import { z } from "zod";

export const hostedBoundary = Object.freeze({
  namePrefix: "kossilon-e5e-",
  leaseHours: 24,
  vercel: Object.freeze({
    teamId: "team_qvzlsFmfCsLkgItSypqHjw3z",
    teamSlug: "ynwaforevers-projects",
  }),
  neon: Object.freeze({
    orgId: "org-soft-sunset-25251479",
    plan: "free",
    forbiddenPlans: Object.freeze(["launch", "scale", "enterprise"]),
    region: "aws-ap-southeast-1",
    pgVersion: 18,
  }),
  cloudflare: Object.freeze({ accountId: "e387dfbeded3deb5b8f0023a78a660b5", location: "apac" }),
});
const timestamp = z.iso.datetime();
const runId = z.string().regex(/^\d{8}-[a-f0-9]{8}$/);
const firm = z.enum(["alpha", "beta"]);
const name = z.string().regex(/^kossilon-e5e-\d{8}-[a-f0-9]{8}-(alpha|beta)$/);
export const planSchema = z.strictObject({
  version: z.literal(1),
  runId,
  firm,
  name,
  createdAt: timestamp,
  expiresAt: timestamp,
  providers: z.strictObject({
    vercel: z.strictObject({
      teamId: z.literal(hostedBoundary.vercel.teamId),
      team: z.literal(hostedBoundary.vercel.teamSlug),
    }),
    neon: z.strictObject({
      orgId: z.literal(hostedBoundary.neon.orgId),
      plan: z.literal(hostedBoundary.neon.plan),
      region: z.literal(hostedBoundary.neon.region),
      pgVersion: z.literal(hostedBoundary.neon.pgVersion),
    }),
    r2: z.strictObject({
      accountId: z.literal(hostedBoundary.cloudflare.accountId),
      location: z.literal(hostedBoundary.cloudflare.location),
      bucket: name,
    }),
  }),
});
export type HostedPlan = z.infer<typeof planSchema>;
export type HostedFirm = z.infer<typeof firm>;
export function validatePlan(value: unknown): HostedPlan {
  const plan = planSchema.parse(value);
  if (
    plan.name !== hostedBoundary.namePrefix + plan.runId + "-" + plan.firm ||
    plan.providers.r2.bucket !== plan.name
  )
    throw Error("Hosted plan identity mismatch");
  if (
    Date.parse(plan.expiresAt) - Date.parse(plan.createdAt) !==
    hostedBoundary.leaseHours * 3_600_000
  )
    throw Error("Hosted plan lease mismatch");
  return plan;
}
export function createPlan(firmName: unknown, id: unknown, now: Date): HostedPlan {
  const selected = firm.parse(firmName);
  const run = runId.parse(id);
  return validatePlan({
    version: 1,
    runId: run,
    firm: selected,
    name: hostedBoundary.namePrefix + run + "-" + selected,
    createdAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + hostedBoundary.leaseHours * 3_600_000).toISOString(),
    providers: {
      vercel: { teamId: hostedBoundary.vercel.teamId, team: hostedBoundary.vercel.teamSlug },
      neon: {
        orgId: hostedBoundary.neon.orgId,
        plan: hostedBoundary.neon.plan,
        region: hostedBoundary.neon.region,
        pgVersion: hostedBoundary.neon.pgVersion,
      },
      r2: {
        accountId: hostedBoundary.cloudflare.accountId,
        location: hostedBoundary.cloudflare.location,
        bucket: hostedBoundary.namePrefix + run + "-" + selected,
      },
    },
  });
}
