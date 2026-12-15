import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { buildDeploymentVersion } from "./version";

describe("buildDeploymentVersion", () => {
  it("reports the deployed commit, environment and data mode", () => {
    expect(
      buildDeploymentVersion({
        env: {
          VERCEL_GIT_COMMIT_SHA: "8020f1c8c05efef8a464d1f9a46041a06c216d69",
          VERCEL_ENV: "production",
          VERCEL_URL: "kossilon-26u2bxfws-ynwaforevers-projects.vercel.app",
        },
        dataMode: "production",
      }),
    ).toEqual({
      sha: "8020f1c8c05efef8a464d1f9a46041a06c216d69",
      environment: "production",
      dataMode: "production",
      host: "kossilon-26u2bxfws-ynwaforevers-projects.vercel.app",
      attestation: "vercel-git",
    });
  });

  it("says unknown instead of inventing a value outside Vercel", () => {
    expect(buildDeploymentVersion({ env: {}, dataMode: "demo" })).toEqual({
      sha: "unknown",
      environment: "unknown",
      dataMode: "demo",
      host: null,
      attestation: "missing",
    });
  });

  it("reports a commit embedded by the trusted build pipeline without a runtime Git variable", () => {
    const sha = "51fa2e3f5b59b7a95893065c9f66ee9d4e613770";
    expect(
      buildDeploymentVersion({
        env: { VERCEL_ENV: "preview", VERCEL_URL: "staging.example.invalid" },
        dataMode: "production",
        buildAttestation: { sha },
      }),
    ).toEqual({
      sha,
      environment: "preview",
      dataMode: "production",
      host: "staging.example.invalid",
      attestation: "build-embedded",
    });
    expect(
      buildDeploymentVersion({
        env: { VERCEL_GIT_COMMIT_SHA: sha, VERCEL_ENV: "production" },
        dataMode: "production",
        buildAttestation: { sha },
      }).attestation,
    ).toBe("vercel-git-and-build");
  });

  it("fails closed when platform and embedded commits disagree or are malformed", () => {
    const sha = "51fa2e3f5b59b7a95893065c9f66ee9d4e613770";
    expect(
      buildDeploymentVersion({
        env: { VERCEL_GIT_COMMIT_SHA: "a".repeat(40) },
        dataMode: "production",
        buildAttestation: { sha },
      }),
    ).toMatchObject({ sha: "unknown", attestation: "conflict" });
    for (const env of [
      { VERCEL_GIT_COMMIT_SHA: "abc123" },
      { VERCEL_GIT_COMMIT_SHA: "g".repeat(40) },
    ]) {
      expect(buildDeploymentVersion({ env, dataMode: "production" })).toMatchObject({
        sha: "unknown",
        attestation: "missing",
      });
    }
  });

  it("is served from the worker entry with no-store caching", () => {
    const server = readFileSync(new URL("../server.ts", import.meta.url), "utf8");

    expect(server).toContain('pathname === "/api/version"');
    expect(server).toContain("buildDeploymentVersion");
    expect(server).toContain("embeddedBuildAttestation");
    expect(server).toContain('"cache-control": "no-store"');
  });

  it("contains no environment values", () => {
    const version = buildDeploymentVersion({
      env: {
        VERCEL_GIT_COMMIT_SHA: "abc123",
        VERCEL_ENV: "production",
        DATABASE_URL: "postgres://must-not-appear",
        NEON_AUTH_COOKIE_SECRET: "must-not-appear",
      },
      dataMode: "production",
    });

    expect(JSON.stringify(version)).not.toContain("must-not-appear");
  });
});
