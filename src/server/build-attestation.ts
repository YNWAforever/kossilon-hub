export type BuildAttestation = {
  /** Full Git commit SHA embedded by the trusted build pipeline. */
  sha: string;
};

const FULL_COMMIT = /^[0-9a-f]{40}$/i;
export const BUILD_COMMIT_ENV = "KOSSILON_BUILD_COMMIT_SHA";

export function normalizeCommitSha(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim().toLowerCase();
  return FULL_COMMIT.test(candidate) ? candidate : null;
}

/**
 * Runs in the build process, not in the application runtime. Only the value is
 * embedded; the runtime never reads `KOSSILON_BUILD_COMMIT_SHA` directly.
 *
 * Vercel Git builds already provide the platform commit. Other release jobs
 * must supply the full commit explicitly after checking out that reviewed SHA.
 * A short, malformed or conflicting explicit value stops the build rather than
 * emitting an artifact that can only report `unknown`.
 */
export function resolveBuildAttestation(
  env: Record<string, string | undefined>,
): BuildAttestation | null {
  const platform = normalizeCommitSha(env.VERCEL_GIT_COMMIT_SHA);
  const configured = env[BUILD_COMMIT_ENV];
  if (typeof configured !== "string" || configured.trim() === "") {
    return platform ? { sha: platform } : null;
  }
  const explicit = normalizeCommitSha(configured);
  if (!explicit) {
    throw new Error(
      "KOSSILON_BUILD_COMMIT_SHA must be a full 40-character hexadecimal commit SHA.",
    );
  }
  if (platform && platform !== explicit) {
    throw new Error("KOSSILON_BUILD_COMMIT_SHA does not match the platform commit.");
  }
  return { sha: explicit };
}

export type EmbeddedAttestationKind =
  | "vercel-git"
  | "build-embedded"
  | "vercel-git-and-build"
  | "conflict"
  | "missing";

export function resolveAttestedCommit(
  runtimeEnv: Record<string, string | undefined>,
  buildAttestation: BuildAttestation | null | undefined,
): { sha: string; kind: EmbeddedAttestationKind } {
  const platform = normalizeCommitSha(runtimeEnv.VERCEL_GIT_COMMIT_SHA);
  const embedded = normalizeCommitSha(buildAttestation?.sha);
  if (platform && embedded) {
    return platform === embedded
      ? { sha: platform, kind: "vercel-git-and-build" }
      : { sha: "unknown", kind: "conflict" };
  }
  if (embedded) return { sha: embedded, kind: "build-embedded" };
  if (platform) return { sha: platform, kind: "vercel-git" };
  return { sha: "unknown", kind: "missing" };
}
