import { readFileSync } from "node:fs";
import {
  assessControlledPilotRelease,
  CONTROLLED_PILOT_MANIFEST,
} from "../src/features/pilot/controlled-release.ts";

const path = process.argv[2];
if (!path || path.startsWith("--")) {
  console.log(JSON.stringify(CONTROLLED_PILOT_MANIFEST, null, 2));
  process.exit(0);
}
try {
  const evidence = JSON.parse(readFileSync(path, "utf8")) as unknown;
  const assessment = assessControlledPilotRelease(evidence);
  console.log(JSON.stringify(assessment, null, 2));
  process.exit(assessment.readyForFirstFirm ? 0 : 1);
} catch {
  console.error("Controlled release evidence could not be read. No release decision was made.");
  process.exit(2);
}
