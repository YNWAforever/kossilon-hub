import { runLocalWorkflowValidation } from "./runner.ts";

try {
  const result = await runLocalWorkflowValidation({ log: console.log });
  console.log(
    `Local full-stack workflow validation passed on PostgreSQL ${result.database.version} ` +
      `(${result.runId}, source ${result.source.commit.slice(0, 12)}).`,
  );
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Local full-stack workflow validation failed.",
  );
  process.exitCode = 1;
}
