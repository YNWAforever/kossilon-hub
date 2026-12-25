import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SAFE_SCHEDULED_JOBS } from "@/server/maintenance-trigger-runtime";

/**
 * The operations page tells the operator how much the scheduler actually runs.
 * It said four while the approved job list had already grown to five, so the
 * number on screen understated the execution scope. It printed no error and no
 * test caught it, because nothing tied the sentence to the list.
 *
 * This ties them: the spoken count must equal the number of approved jobs.
 */

const OPERATIONS_SOURCE = readFileSync(
  fileURLToPath(new URL("./operations.tsx", import.meta.url)),
  "utf8",
);

const COUNT_WORDS: Record<number, string> = {
  1: "一",
  2: "二",
  3: "三",
  4: "四",
  5: "五",
  6: "六",
  7: "七",
  8: "八",
  9: "九",
  10: "十",
};

describe("operations execution scope copy", () => {
  it("states the number of scheduled maintenance jobs that actually run", () => {
    const expected = COUNT_WORDS[SAFE_SCHEDULED_JOBS.length];

    expect(expected, `No Chinese numeral for ${SAFE_SCHEDULED_JOBS.length} jobs`).toBeDefined();
    expect(OPERATIONS_SOURCE).toContain(`${expected}項維護`);
  });

  it("still tells the operator what the document pass does and does not do", () => {
    // Scanning is now in the approved job list, bounded to one claim per tick.
    // What has not changed is the honest fallback: with no scanner configured the
    // pass reports the queue and claims nothing, rather than pretending the
    // backlog is zero.
    expect(OPERATIONS_SOURCE).toContain("文件掃描每批一件");
    expect(OPERATIONS_SOURCE).toContain("未配置掃描器時只報告隊列");
  });
});
