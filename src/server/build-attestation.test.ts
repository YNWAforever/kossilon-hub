import { describe, expect, it } from "vitest";
import { resolveBuildAttestation } from "./build-attestation";

const SHA = "51fa2e3f5b59b7a95893065c9f66ee9d4e613770";
const OTHER = "a".repeat(40);

describe("build-time commit attestation", () => {
  it("embeds only an explicit full commit, or the platform commit when present", () => {
    expect(resolveBuildAttestation({})).toBeNull();
    expect(resolveBuildAttestation({ VERCEL_GIT_COMMIT_SHA: SHA })).toEqual({ sha: SHA });
    expect(resolveBuildAttestation({ KOSSILON_BUILD_COMMIT_SHA: SHA.toUpperCase() })).toEqual({
      sha: SHA,
    });
    expect(
      resolveBuildAttestation({
        KOSSILON_BUILD_COMMIT_SHA: SHA,
        VERCEL_GIT_COMMIT_SHA: SHA,
      }),
    ).toEqual({ sha: SHA });
  });

  it("refuses a short, malformed or conflicting release-supplied attestation", () => {
    for (const value of ["abc123", "unknown", "g".repeat(40), SHA + "0"]) {
      expect(() => resolveBuildAttestation({ KOSSILON_BUILD_COMMIT_SHA: value })).toThrow(
        /full 40-character hexadecimal commit/i,
      );
      expect(() => resolveBuildAttestation({ KOSSILON_BUILD_COMMIT_SHA: value })).not.toThrow(
        new RegExp(value),
      );
    }
    expect(() =>
      resolveBuildAttestation({
        KOSSILON_BUILD_COMMIT_SHA: SHA,
        VERCEL_GIT_COMMIT_SHA: OTHER,
      }),
    ).toThrow(/does not match the platform commit/i);
  });
});
