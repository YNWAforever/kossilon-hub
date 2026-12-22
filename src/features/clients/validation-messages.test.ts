import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

/** `userErrorMessage` drops English validation text, so an English rule reaches nobody. */
it.each([
  "src/features/clients/server-fns.ts",
  "src/features/annual-return/payment-review-input.ts",
])("%s explains every custom rule in Chinese", (path) => {
  const messages = [...readFileSync(path, "utf8").matchAll(/message:\s*"([^"]+)"/g)];
  expect(messages.length).toBeGreaterThan(0);
  for (const [, message] of messages) expect(message).toMatch(/[\u3400-\u9fff]/);
});
