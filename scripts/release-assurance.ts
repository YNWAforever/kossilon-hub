import { readFileSync } from "node:fs";
import { assessPilotRelease } from "../src/features/pilot/release-readiness.ts";

const path = process.argv[2];
if (!path) {
  console.error(
    "Usage: node --experimental-strip-types scripts/release-assurance.ts <evidence.json>",
  );
  process.exit(2);
}
try {
  const evidence = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const result = assessPilotRelease(evidence);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.ready ? 0 : 1);
} catch {
  console.error("Release evidence could not be read. No release decision was made.");
  process.exit(2);
}
