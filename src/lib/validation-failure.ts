/** A server fn refused its input before running: Zod's issue list as the message. */
export function isValidationFailure(error: Error) {
  if (error.name === "ZodError") return true;
  try {
    const issues: unknown = JSON.parse(error.message);
    return (
      Array.isArray(issues) &&
      issues.length > 0 &&
      issues.every(
        (issue) =>
          typeof issue === "object" && issue !== null && "code" in issue && "path" in issue,
      )
    );
  } catch {
    return false;
  }
}
