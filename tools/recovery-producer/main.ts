import { readFileSync } from "node:fs";
import { buildRecoveryReceipt, sendSignedReceipt } from "./receipt.ts";

const path = process.argv[2];
const submit = process.argv.includes("--submit");
if (!path) {
  console.error(
    "Usage: node --experimental-strip-types tools/recovery-producer/main.ts <evidence.json> [--submit]",
  );
  process.exit(2);
}
try {
  const receipt = buildRecoveryReceipt(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!submit) {
    console.log(JSON.stringify(receipt, null, 2));
    process.exit(0);
  }
  const endpoint = process.env.TRUST_RECOVERY_ENDPOINT?.trim();
  const secret = process.env.TRUST_RECOVERY_SECRET?.trim();
  if (!endpoint || !secret) {
    console.error("TRUST_RECOVERY_ENDPOINT and TRUST_RECOVERY_SECRET are required for submission.");
    process.exit(2);
  }
  const result = await sendSignedReceipt({ endpoint, secret, receipt });
  console.log(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
} catch {
  console.error(
    "Recovery receipt was not submitted. Check the local evidence without printing secrets.",
  );
  process.exit(2);
}
