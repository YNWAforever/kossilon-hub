import { execFile } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { hostedBoundary } from "./guards.ts";
import type { HostedProvider, ProviderEvidence, TargetEvidence } from "./orchestrator.ts";

export type CommandOptions = { input?: string; env?: NodeJS.ProcessEnv };
export type CommandResult = { stdout: string; stderr: string };
export type CommandRunner = (
  command: string,
  args: string[],
  options?: CommandOptions,
) => Promise<CommandResult>;
export class CommandFailure extends Error {
  exitCode: number;
  stdout: string;
  stderr: string;
  constructor(exitCode: number, stdout: string, stderr: string) {
    super("Hosted provider command failed");
    this.exitCode = exitCode;
    this.stdout = stdout;
    this.stderr = stderr;
  }
}
export function systemRunner(): CommandRunner {
  function resolved(command: string, args: string[]) {
    if (process.platform !== "win32") return { executable: command, args };
    const npmRoot = join(process.env.APPDATA ?? "", "npm", "node_modules");
    if (command === "vercel")
      return {
        executable:
          process.release.name === "node" && !("bun" in process.versions)
            ? process.execPath
            : "node",
        args: [join(npmRoot, "vercel", "dist", "vc.js"), ...args],
      };
    if (command === "neonctl")
      return {
        executable: process.execPath,
        args: [join(npmRoot, "neonctl", "bin", "cli.js"), ...args],
      };
    if (command === "npx" && args[0] === "--yes" && args[1] === "wrangler") {
      const cache = join(process.env.LOCALAPPDATA ?? "", "npm-cache", "_npx");
      const entry = readdirSync(cache)
        .map((name) => join(cache, name, "node_modules", "wrangler", "bin", "wrangler.js"))
        .find(existsSync);
      if (!entry) throw Error("Wrangler CLI is not available");
      return { executable: process.execPath, args: [entry, ...args.slice(2)] };
    }
    return { executable: command, args };
  }
  return (command, args, options = {}) =>
    new Promise((resolve, reject) => {
      let target: { executable: string; args: string[] };
      try {
        target = resolved(command, args);
      } catch (error) {
        reject(error);
        return;
      }
      const child = execFile(
        target.executable,
        target.args,
        {
          env: {
            ...process.env,
            CI: "true",
            NO_COLOR: "1",
            FORCE_COLOR: "0",
            WRANGLER_SEND_METRICS: "false",
            WRANGLER_HIDE_BANNER: "true",
            ...options.env,
          },
          encoding: "utf8",
          windowsHide: true,
          timeout: 120000,
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error)
            reject(
              new CommandFailure(
                typeof error.code === "number" ? error.code : 1,
                String(stdout),
                String(stderr),
              ),
            );
          else resolve({ stdout: String(stdout), stderr: String(stderr) });
        },
      );
      child.stdin?.end(options.input ?? undefined);
    });
}
function json(text: string, label: string): unknown {
  try {
    return JSON.parse(text.trim());
  } catch {
    throw Error("Invalid " + label + " response");
  }
}
function noColor(text: string) {
  const ansi = new RegExp(String.fromCharCode(27) + "\\[[0-?]*[ -/]*[@-~]", "g");
  return text.replace(ansi, "");
}

export function createHostedProviders(run: CommandRunner = systemRunner()): HostedProvider[] {
  const teamId = hostedBoundary.vercel.teamId;
  const vercel: HostedProvider = {
    id: "vercel",
    async checkTarget() {
      const parsed = json(
        (await run("vercel", ["teams", "ls", "--format", "json"])).stdout,
        "Vercel team",
      ) as { teams?: { id?: unknown; slug?: unknown }[] };
      const team = parsed.teams?.find((item) => item.id === teamId);
      if (!team || team.slug !== hostedBoundary.vercel.teamSlug)
        throw Error("Unexpected Vercel team");
      return {
        provider: "vercel",
        teamId,
        slug: hostedBoundary.vercel.teamSlug,
      } satisfies TargetEvidence;
    },
    async find(plan) {
      try {
        const project = json(
          (
            await run("vercel", [
              "api",
              "/v9/projects/" + encodeURIComponent(plan.name) + "?teamId=" + teamId,
              "--raw",
            ])
          ).stdout,
          "Vercel project",
        ) as { id?: unknown; name?: unknown };
        if (project.name !== plan.name) throw Error("Unexpected Vercel project");
        if (typeof project.id !== "string") throw Error("Missing Vercel project identifier");
        return { id: project.id, name: plan.name };
      } catch (error) {
        if (
          error instanceof CommandFailure &&
          /\b404\b|not_found|not found/i.test(noColor(error.stdout + "\n" + error.stderr)) &&
          !/\b401\b|\b403\b|forbidden|unauthorized/i.test(
            noColor(error.stdout + "\n" + error.stderr),
          )
        )
          return null;
        throw Error("Vercel lookup failed");
      }
    },
    async create(plan) {
      const created = json(
        (
          await run(
            "vercel",
            [
              "api",
              "/v11/projects?teamId=" + teamId,
              "--raw",
              "-X",
              "POST",
              "--input",
              "-",
              "-H",
              "Content-Type: application/json",
            ],
            { input: JSON.stringify({ name: plan.name, framework: null }) },
          )
        ).stdout,
        "Vercel create",
      ) as { id?: unknown; name?: unknown };
      if (created.name !== plan.name || typeof created.id !== "string")
        throw Error("Unexpected Vercel project");
      await run(
        "vercel",
        [
          "api",
          "/v9/projects/" + encodeURIComponent(created.id) + "?teamId=" + teamId,
          "--raw",
          "-X",
          "PATCH",
          "--input",
          "-",
          "-H",
          "Content-Type: application/json",
        ],
        { input: JSON.stringify({ ssoProtection: { deploymentType: "all" } }) },
      );
      return { id: created.id, name: plan.name };
    },
    async inspect(_plan, resource) {
      const project = json(
        (
          await run("vercel", [
            "api",
            "/v9/projects/" + encodeURIComponent(resource.id) + "?teamId=" + teamId,
            "--raw",
          ])
        ).stdout,
        "Vercel inspect",
      ) as { id?: string; name?: string; ssoProtection?: { deploymentType?: string } };
      const deployments = json(
        (
          await run("vercel", [
            "api",
            "/v6/deployments?projectId=" +
              encodeURIComponent(resource.id) +
              "&teamId=" +
              teamId +
              "&limit=20",
            "--raw",
          ])
        ).stdout,
        "Vercel deployments",
      ) as { deployments?: { alias?: unknown[] }[] };
      const env = json(
        (
          await run("vercel", [
            "api",
            "/v10/projects/" + encodeURIComponent(resource.id) + "/env?teamId=" + teamId,
            "--raw",
          ])
        ).stdout,
        "Vercel environment",
      ) as { envs?: unknown[] };
      let aliases = -1;
      if (Array.isArray(deployments.deployments)) {
        aliases = 0;
        for (const deployment of deployments.deployments)
          if (Array.isArray(deployment.alias)) aliases += deployment.alias.length;
      }
      return {
        provider: "vercel",
        id: project.id ?? "",
        name: project.name ?? "",
        teamId,
        protected: project.ssoProtection?.deploymentType === "all",
        deployments: deployments.deployments?.length ?? -1,
        aliases,
        envs: env.envs?.length ?? -1,
      } as unknown as ProviderEvidence;
    },
    async destroy(plan, resource) {
      await this.checkTarget();
      const project = json(
        (
          await run("vercel", [
            "api",
            "/v9/projects/" + encodeURIComponent(resource.id) + "?teamId=" + teamId,
            "--raw",
          ])
        ).stdout,
        "Vercel ownership",
      ) as { id?: string; name?: string; accountId?: string };
      if (
        project.id !== resource.id ||
        project.name !== plan.name ||
        (project.accountId && project.accountId !== teamId)
      )
        throw Error("Vercel ownership mismatch");
      await run("vercel", [
        "api",
        "/v9/projects/" + encodeURIComponent(resource.id) + "?teamId=" + teamId,
        "--raw",
        "-X",
        "DELETE",
        "--dangerously-skip-permissions",
      ]);
    },
  };

  const neonOrg = hostedBoundary.neon.orgId;
  function projectFrom(value: unknown) {
    const parsed = value as {
      project?: { id?: unknown; name?: unknown };
      id?: unknown;
      name?: unknown;
    };
    const project = parsed.project ?? parsed;
    if (typeof project.id !== "string" || typeof project.name !== "string")
      throw Error("Invalid Neon project response");
    return { id: project.id, name: project.name };
  }
  const neon: HostedProvider = {
    id: "neon",
    async checkTarget() {
      const orgs = json(
        (await run("neonctl", ["orgs", "list", "--output", "json"])).stdout,
        "Neon organizations",
      ) as { id?: unknown; plan?: unknown }[];
      const org = Array.isArray(orgs) ? orgs.find((item) => item.id === neonOrg) : undefined;
      if (!org || org.plan !== hostedBoundary.neon.plan)
        throw Error("Unexpected Neon organization");
      return { provider: "neon", orgId: neonOrg, plan: "free" };
    },
    async find(plan) {
      const projects = json(
        (await run("neonctl", ["projects", "list", "--org-id", neonOrg, "--output", "json"]))
          .stdout,
        "Neon project list",
      ) as { id?: unknown; name?: unknown }[];
      if (!Array.isArray(projects)) throw Error("Invalid Neon project list");
      const match = projects.find((item) => item.name === plan.name);
      if (!match) return null;
      if (typeof match.id !== "string") throw Error("Invalid Neon resource");
      return { id: match.id, name: plan.name };
    },
    async create(plan) {
      const result = await run("neonctl", [
        "projects",
        "create",
        "--org-id",
        neonOrg,
        "--name",
        plan.name,
        "--region-id",
        hostedBoundary.neon.region,
        "--pg-version",
        String(hostedBoundary.neon.pgVersion),
        "--output",
        "json",
        "--no-secrets",
      ]);
      return projectFrom(json(result.stdout, "Neon create"));
    },
    async inspect(_plan, resource) {
      const project = json(
        (await run("neonctl", ["projects", "get", resource.id, "--output", "json"])).stdout,
        "Neon inspect",
      ) as Record<string, unknown>;
      const branches = json(
        (
          await run("neonctl", [
            "branches",
            "list",
            "--project-id",
            resource.id,
            "--output",
            "json",
          ])
        ).stdout,
        "Neon branches",
      ) as { default?: unknown }[];
      return {
        provider: "neon",
        id: String(project.id ?? ""),
        name: String(project.name ?? ""),
        orgId: String(project.org_id ?? ""),
        plan: project.org_id === neonOrg ? "free" : "other",
        region: String(project.region_id ?? ""),
        pgVersion: Number(project.pg_version),
        branches: Array.isArray(branches)
          ? branches.filter((item) => item.default === true).length
          : -1,
      } as ProviderEvidence;
    },
    async destroy(plan, resource) {
      await this.checkTarget();
      const raw = json(
        (await run("neonctl", ["projects", "get", resource.id, "--output", "json"])).stdout,
        "Neon organization",
      ) as { org_id?: unknown };
      const owned = projectFrom(raw);
      if (owned.id !== resource.id || owned.name !== plan.name || raw.org_id !== neonOrg)
        throw Error("Neon ownership mismatch");
      await run("neonctl", ["projects", "delete", resource.id, "--output", "json"]);
    },
  };

  const accountId = hostedBoundary.cloudflare.accountId;
  const wrangler = (args: string[]) => run("npx", ["--yes", "wrangler", ...args]);
  function bucketNames(text: string) {
    const clean = noColor(text);
    return [...clean.matchAll(/^\s*name:\s+([a-z0-9][a-z0-9-]*)\s*$/gm)].map((match) => match[1]);
  }
  const r2: HostedProvider = {
    id: "r2",
    async checkTarget() {
      const result = await wrangler(["whoami"]);
      const who = noColor(result.stdout + "\n" + result.stderr);
      if (!who.includes(accountId)) throw Error("Unexpected Cloudflare account");
      return { provider: "r2", accountId };
    },
    async find(plan) {
      const result = await wrangler(["r2", "bucket", "list"]);
      return bucketNames(result.stdout).includes(plan.name)
        ? { id: plan.name, name: plan.name }
        : null;
    },
    async create(plan) {
      await wrangler([
        "r2",
        "bucket",
        "create",
        plan.name,
        "--location",
        hostedBoundary.cloudflare.location,
      ]);
      return { id: plan.name, name: plan.name };
    },
    async inspect(_plan, resource) {
      const info = noColor((await wrangler(["r2", "bucket", "info", resource.name])).stdout);
      const url = noColor(
        (await wrangler(["r2", "bucket", "dev-url", "get", resource.name])).stdout,
      );
      const domains = noColor(
        (await wrangler(["r2", "bucket", "domain", "list", resource.name])).stdout,
      );
      const name = /^\s*name:\s+([a-z0-9][a-z0-9-]*)\s*$/m.exec(info)?.[1] ?? "";
      const disabled = /r2\.dev URL is disabled/i.test(url);
      const noDomains = /There are no custom domains connected to this bucket/i.test(domains);
      return {
        provider: "r2",
        name,
        accountId,
        publicAccess: !(disabled && noDomains),
      } as ProviderEvidence;
    },
    async destroy(plan, resource) {
      await this.checkTarget();
      if (resource.name !== plan.name || resource.id !== plan.name)
        throw Error("Cloudflare ownership mismatch");
      if (await this.find(plan)) await wrangler(["r2", "bucket", "delete", resource.name]);
    },
  };
  return [vercel, neon, r2];
}
