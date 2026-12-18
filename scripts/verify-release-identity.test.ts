import { describe, expect, it } from "vitest";
import { readGitReleaseIdentity } from "./verify-release-identity.ts";

const SOURCE = "a".repeat(40);
const BASELINE = "b".repeat(40);
const TAG_COMMIT = "c".repeat(40);
const MERGE = "d".repeat(40);
const SOURCE_TREE = "1".repeat(40);
const TAG_TREE = "2".repeat(40);
const TAG = "pilot-rc-2026-12-18";

function runner(
  overrides: { paths?: string; parents?: string; tagType?: string; mergeTree?: string } = {},
) {
  const paths =
    overrides.paths ??
    "docs/releases/2026-12-18-h4e-operator-approval-packet.md\0docs/runbooks/production-shadow-opening.md\0";
  return (args: string[]) => {
    if (args[0] === "cat-file") return overrides.tagType ?? "tag";
    if (args[0] === "rev-parse") {
      const ref = args.at(-1)!;
      if (ref.endsWith("^{commit}")) {
        const raw = ref.replace("^{commit}", "").replace("refs/tags/", "");
        return raw === TAG ? TAG_COMMIT : raw;
      }
      if (ref.endsWith("^{tree}")) {
        if (ref.startsWith(MERGE)) return overrides.mergeTree ?? TAG_TREE;
        if (ref.startsWith(TAG_COMMIT)) return TAG_TREE;
        return SOURCE_TREE;
      }
    }
    if (args[0] === "show") return overrides.parents ?? `${BASELINE} ${TAG_COMMIT}`;
    if (args[0] === "diff") return paths;
    throw new Error("Unexpected git invocation");
  };
}

const input = {
  repo: "/repository",
  sourceSha: SOURCE,
  baselineSha: BASELINE,
  tag: TAG,
  mergeCommit: MERGE,
  mergeCiConclusion: "success",
  postDeploySmokeConclusion: "success",
};

describe("release identity Git verification", () => {
  it("derives a docs-only release tag and merge from the actual Git object relationships", () => {
    expect(readGitReleaseIdentity(input, runner())).toEqual({
      sourceSha: SOURCE,
      sourceTree: SOURCE_TREE,
      tag: TAG,
      tagCommit: TAG_COMMIT,
      tagTree: TAG_TREE,
      mergeCommit: MERGE,
      mergeTree: TAG_TREE,
      mergeParents: [BASELINE, TAG_COMMIT],
      changedPathsSinceSource: [
        "docs/releases/2026-12-18-h4e-operator-approval-packet.md",
        "docs/runbooks/production-shadow-opening.md",
      ],
      mergeCiConclusion: "success",
      postDeploySmokeConclusion: "success",
    });
  });

  it("rejects a lightweight tag without a retained annotated tag object", () => {
    expect(() => readGitReleaseIdentity(input, runner({ tagType: "commit" }))).toThrow(/annotated/);
  });

  it("rejects reordered parents, missing parents or a tag swallowed by a fast-forward", () => {
    expect(() =>
      readGitReleaseIdentity(input, runner({ parents: `${TAG_COMMIT} ${BASELINE}` })),
    ).toThrow(/parents/);
    expect(() => readGitReleaseIdentity(input, runner({ parents: BASELINE }))).toThrow(/parents/);
    expect(() =>
      readGitReleaseIdentity(
        { ...input, mergeCommit: TAG_COMMIT },
        runner({ parents: `${BASELINE} ${TAG_COMMIT}` }),
      ),
    ).toThrow(/distinct/);
  });

  it("rejects a merged tree with later edits beyond the approved tag", () => {
    expect(() => readGitReleaseIdentity(input, runner({ mergeTree: "3".repeat(40) }))).toThrow(
      /merged tree/,
    );
  });

  it("rejects source, build, dependency or migration changes after the runtime freeze", () => {
    for (const path of [
      "src/features/pilot/controlled-release.ts",
      "package.json",
      "db/migrations/0098_unreviewed.sql",
      "docs/runbooks/../src/private.ts",
    ]) {
      expect(() => readGitReleaseIdentity(input, runner({ paths: `${path}\0` })), path).toThrow(
        /non-release files/,
      );
    }
  });

  it("only accepts full SHA commit inputs and known check conclusions", () => {
    expect(() => readGitReleaseIdentity({ ...input, sourceSha: "--all" }, runner())).toThrow(
      /40-character/,
    );
    expect(() =>
      readGitReleaseIdentity({ ...input, mergeCiConclusion: "green-ish" }, runner()),
    ).toThrow(/Unsupported/);
  });
});
