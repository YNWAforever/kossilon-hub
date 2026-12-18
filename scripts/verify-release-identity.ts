// Offline, read-only Git verification. Never contacts GitHub, Vercel or a database.
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ControlledPilotReleaseIdentity } from "../src/features/pilot/controlled-release.ts";

const commit = /^[a-f0-9]{40}$/;
const tagName = /^pilot-rc-\d{4}-\d{2}-\d{2}$/;
const conclusions = new Set(["success", "pending", "failure", "cancelled", "unknown"]);
const conclusion = (value: string): ControlledPilotReleaseIdentity["mergeCiConclusion"] => {
  if (!conclusions.has(value))
    throw new Error(
      "Unsupported check conclusion; expected success, pending, failure, cancelled or unknown.",
    );
  return value as ControlledPilotReleaseIdentity["mergeCiConclusion"];
};

export type GitRunner = (args: string[], cwd: string) => string;

/**
 * Derive the identity from actual Git objects. Inputs for commit IDs and the
 * tag are constrained to non-option values. A frozen source may have later
 * documentation/evidence commits; the tag must carry them and be merged with
 * the last production commit without changing the tagged tree.
 */
export function readGitReleaseIdentity(
  input: {
    repo: string;
    sourceSha: string;
    baselineSha: string;
    tag: string;
    mergeCommit: string;
    mergeCiConclusion: string;
    postDeploySmokeConclusion: string;
  },
  runGit: GitRunner = (args, cwd) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    }),
): ControlledPilotReleaseIdentity {
  const { repo, tag } = input;
  if (
    !commit.test(input.sourceSha) ||
    !commit.test(input.baselineSha) ||
    !commit.test(input.mergeCommit)
  )
    throw new Error("Commit identifiers must be full 40-character lowercase SHA-1 values.");
  if (!tagName.test(tag)) throw new Error("Release tag has an unexpected name.");
  const git = (...args: string[]) => runGit(args, repo).trim();
  const resolveCommit = (ref: string) =>
    git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`);
  if (git("cat-file", "-t", `refs/tags/${tag}`) !== "tag")
    throw new Error("The release tag must be annotated and present locally.");
  if (
    resolveCommit(input.sourceSha) !== input.sourceSha ||
    resolveCommit(input.baselineSha) !== input.baselineSha ||
    resolveCommit(`refs/tags/${tag}`) !== resolveCommit(tag) ||
    resolveCommit(input.mergeCommit) !== input.mergeCommit
  )
    throw new Error("A supplied commit or tag does not resolve to the stated local object.");

  const sourceTree = git("rev-parse", "--verify", "--end-of-options", `${input.sourceSha}^{tree}`);
  const tagCommit = resolveCommit(tag);
  const tagTree = git("rev-parse", "--verify", "--end-of-options", `${tagCommit}^{tree}`);
  const mergeTree = git("rev-parse", "--verify", "--end-of-options", `${input.mergeCommit}^{tree}`);
  const mergeParents = git("show", "-s", "--format=%P", input.mergeCommit)
    .split(/\s+/)
    .filter(Boolean);
  if (
    mergeParents.length !== 2 ||
    mergeParents[0] !== input.baselineSha ||
    mergeParents[1] !== tagCommit ||
    input.mergeCommit === tagCommit ||
    input.mergeCommit === input.sourceSha
  )
    throw new Error(
      "The merge must be a distinct commit whose parents are the production baseline and the approved tag.",
    );
  if (mergeTree !== tagTree)
    throw new Error("The merged tree differs from the approved release tag.");

  const changedPathsSinceSource = git(
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    input.sourceSha,
    tagCommit,
    "--",
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const allowed = /^docs\/(?:releases|runbooks)\/[A-Za-z0-9._/-]+$/;
  if (changedPathsSinceSource.some((path) => !allowed.test(path) || path.split("/").includes("..")))
    throw new Error(
      "Runtime, migration, package or other non-release files changed after the frozen source commit.",
    );

  return {
    sourceSha: input.sourceSha,
    sourceTree,
    tag,
    tagCommit,
    tagTree,
    mergeCommit: input.mergeCommit,
    mergeTree,
    mergeParents: [mergeParents[0], mergeParents[1]],
    changedPathsSinceSource,
    mergeCiConclusion: conclusion(input.mergeCiConclusion),
    postDeploySmokeConclusion: conclusion(input.postDeploySmokeConclusion),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const read = (name: string) => {
    const ix = args.indexOf(`--${name}`);
    return ix >= 0 ? args[ix + 1] : undefined;
  };
  try {
    const identity = readGitReleaseIdentity({
      repo: resolve(read("repo") ?? "."),
      sourceSha: read("source") ?? "",
      baselineSha: read("baseline") ?? "",
      tag: read("tag") ?? "",
      mergeCommit: read("merge") ?? "",
      mergeCiConclusion: read("merge-ci") ?? "unknown",
      postDeploySmokeConclusion: read("post-deploy-smoke") ?? "unknown",
    });
    console.log(JSON.stringify(identity, null, 2));
  } catch (error) {
    // Git errors can contain local paths or remote URLs; print only our own
    // deliberately generic validation messages.
    const known = error instanceof Error && error.message.match(/^[A-Za-z].*(?:\.| )$/);
    console.error(
      known ? error.message : "Release identity could not be verified from local Git objects.",
    );
    process.exitCode = 1;
  }
}
