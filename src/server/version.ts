import {
  resolveAttestedCommit,
  type BuildAttestation,
  type EmbeddedAttestationKind,
} from "./build-attestation";

export type DeploymentVersion = {
  /** The commit the running build was produced from. */
  sha: string;
  /** Vercel environment name: production, preview or development. */
  environment: string;
  /** Which data mode the running bundle resolved to. */
  dataMode: "demo" | "production";
  /** Deployment hostname, when the platform supplies one. */
  host: string | null;
  /**
   * How the commit was established. Only vercel-git, build-embedded and
   * vercel-git-and-build are trusted by the pilot release gate.
   */
  attestation: EmbeddedAttestationKind;
};

/**
 * The public deployment identity.
 *
 * Deliberately small: a way to answer "what is live?" without a dashboard login
 * and without exposing env values. Every field is either a commit sha, a
 * platform label or the data-mode flag the bundle was built with.
 */
export function buildDeploymentVersion(input: {
  env: Record<string, string | undefined>;
  dataMode: "demo" | "production";
  buildAttestation?: BuildAttestation | null;
}): DeploymentVersion {
  const identity = resolveAttestedCommit(input.env, input.buildAttestation);
  const environment = input.env.VERCEL_ENV?.trim();
  const host = input.env.VERCEL_URL?.trim();

  return {
    sha: identity.sha,
    environment: environment || "unknown",
    dataMode: input.dataMode,
    host: host || null,
    attestation: identity.kind,
  };
}
