import type { BuildAttestation } from "./build-attestation";

declare const __KOSSILON_BUILD_ATTESTATION__: BuildAttestation | null;

/**
 * Replaced by Vite's `define` at build time. No runtime environment variable
 * can change the commit recorded in this built deployment.
 */
export const embeddedBuildAttestation: BuildAttestation | null = __KOSSILON_BUILD_ATTESTATION__;
