import assert from "node:assert/strict";
import { parseEnv } from "node:util";
import { readFileSync, mkdirSync, unlinkSync, existsSync } from "node:fs";
import { join, relative } from "node:path";
import { CommandFailure, systemRunner } from "../providers-cli.ts";
import { hostedBoundary } from "../guards.ts";
import { assertEndpoints } from "./workflow.ts";

export const team = hostedBoundary.vercel.teamId;
export const betaHost = {
  id: "prj_6riox7VsfdHiJNDaWhsu6mQbxKyt",
  name: "kossilon-e4d-9ef94ff0-beta",
};
export const bucket = "e6-fictional-documents";
export const alphaHost = {
  id: "prj_4eevPxAhffUu5yaiSo0z8ezajMMb",
  name: "kossilon-e5e-20261215-e41a5014-alpha",
};
export const run = systemRunner();
export function parse<T>(result: { stdout: string }): T {
  return JSON.parse(result.stdout.replace(/^\uFEFF/, "")) as T;
}
export function neon(args: string[]) {
  return run("neonctl", [...args, "--output", "json"]);
}
export async function api<T>(endpoint: string, method = "GET", input?: unknown): Promise<T> {
  try {
    const result = await run(
      "vercel",
      [
        "api",
        `${endpoint}${endpoint.includes("?") ? "&" : "?"}teamId=${team}`,
        "--raw",
        "-X",
        method,
        ...(method === "DELETE" ? ["--dangerously-skip-permissions"] : []),
        ...(input ? ["--input", "-", "-H", "Content-Type: application/json"] : []),
      ],
      input ? { input: JSON.stringify(input) } : undefined,
    );
    if (method === "DELETE" && !result.stdout.trim()) return undefined as T;
    return parse(result);
  } catch (error) {
    if (error instanceof CommandFailure) {
      const code = (error.stdout + " " + error.stderr).match(
        /\b(?:400|401|403|404|405|409|429|500|502|503)\b/,
      )?.[0];
      throw Error(`Vercel ${method} failed${code ? " with HTTP " + code : ""}`);
    }
    throw error;
  }
}
export type Project = {
  id: string;
  name: string;
  accountId: string;
  ssoProtection?: { deploymentType: string };
  link?: unknown;
  crons?: { definitions?: unknown[] };
  protectionBypass?: Record<string, { scope: string; note?: string }>;
};
export async function inspectProject(expected: { id: string; name: string }) {
  const project = await api<Project>(`/v9/projects/${expected.id}`);
  assert(
    project.id === expected.id &&
      project.name === expected.name &&
      project.accountId === team &&
      project.ssoProtection?.deploymentType === "all" &&
      !project.link &&
      !project.crons?.definitions?.length,
  );
  return project;
}
export type AccessIntent = { id: string; note: string; key?: string };
export async function revokeAccess(entries: AccessIntent[]) {
  const results = await Promise.allSettled(
    entries.map(async (entry) => {
      const expected = [alphaHost, betaHost].find((host) => host.id === entry.id);
      assert(expected && /^E6 \d{8}-[a-f0-9]{8} [a-f0-9-]{36}$/.test(entry.note));
      const path = `/v9/projects/${expected.id}`;
      const project = await api<Project>(path);
      assert(
        project.id === expected.id && project.name === expected.name && project.accountId === team,
      );
      for (const [key, item] of Object.entries(project.protectionBypass ?? {})) {
        if ((key === entry.key || item.note === entry.note) && item.scope === "automation-bypass")
          await api(`/v1/projects/${expected.id}/protection-bypass`, "PATCH", {
            revoke: { secret: key, regenerate: false },
          });
      }
      assert(!Object.keys((await inspectProject(expected)).protectionBypass ?? {}).length);
    }),
  );
  assert(
    results.every((result) => result.status === "fulfilled"),
    "One or more automation credentials need reconciliation",
  );
}
export const stageId = "env_HZtIchmo7p1ykDeDZMuAipEiNBb5";
export type Deployment = {
  uid: string;
  id: string;
  name: string;
  url: string;
  projectId: string;
  target: string | null;
  readyState: string;
  state?: string;
  alias?: string[];
  crons?: unknown;
  customEnvironment?: { id: string };
  meta?: Record<string, string>;
};
export async function deployments(id: string) {
  return (await api<{ deployments: Deployment[] }>(`/v6/deployments?projectId=${id}&limit=50`))
    .deployments;
}
export type Branch = {
  id: string;
  project_id: string;
  name: string;
  default: boolean;
  parent_id?: string;
  expires_at?: string;
};
export type NeonProject = {
  id: string;
  name: string;
  org_id: string;
  region_id: string;
  pg_version: number;
};
export async function inspectNeon(projectId: string, name: string) {
  const p = parse<NeonProject>(await neon(["projects", "get", projectId]));
  assert(
    p.id === projectId &&
      p.name === name &&
      p.org_id === hostedBoundary.neon.orgId &&
      p.region_id === hostedBoundary.neon.region &&
      p.pg_version === 18,
  );
  return p;
}
export async function branches(id: string) {
  return parse<Branch[]>(await neon(["branches", "list", "--project-id", id]));
}
export async function endpointBounds(project: string, branch: string) {
  assert(/^br-[a-z0-9-]+$/.test(branch));
  const endpoint = parse<{
    endpoints: { branch_id: string; project_id: string; host: string; type: string }[];
  }>(await neon(["api", `/projects/${project}/endpoints`])).endpoints.filter(
    (e) => e.project_id === project && e.branch_id === branch && e.type === "read_write",
  );
  assert(endpoint.length === 1);
  const databaseHost = endpoint[0].host;
  const authIssuer = `https://${databaseHost.replace(".c-5.", ".neonauth.c-5.")}/neondb/auth`;
  return { databaseHost, authIssuer, branch };
}
export async function credentials(
  directory: string,
  project: string,
  branch: string,
  withAuth = true,
) {
  const expected = await endpointBounds(project, branch);
  const path = join(directory, ".neon.env.tmp");
  assert(
    !existsSync(path),
    "Remove only the interrupted run's private Neon env file before retrying",
  );
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  try {
    await neon([
      "env",
      "pull",
      "--project-id",
      project,
      "--branch",
      branch,
      "--file",
      relative(process.cwd(), path),
      "-s",
      "postgres",
      "-s",
      "object-storage",
      ...(withAuth ? ["-s", "auth"] : []),
    ]);
    const vars = parseEnv(readFileSync(path, "utf8"));
    const required = (value: string | undefined) => {
      assert(value);
      return value;
    };
    const values = {
      database: required(vars.DATABASE_URL_UNPOOLED),
      authUrl: withAuth ? required(vars.NEON_AUTH_BASE_URL) : expected.authIssuer,
      storage: required(vars.AWS_ENDPOINT_URL_S3),
      access: required(vars.AWS_ACCESS_KEY_ID),
      secret: required(vars.AWS_SECRET_ACCESS_KEY),
    };
    assert(Object.values(values).every(Boolean));
    assertEndpoints(expected, values);
    return values;
  } finally {
    if (existsSync(path)) unlinkSync(path);
  }
}
