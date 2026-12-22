import { isValidationFailure } from "@/lib/validation-failure";

/**
 * Messages the case commands throw inside their transaction, before or instead
 * of writing. Seeing one of these means nothing was saved and the reason is
 * known, unlike a lost response, where the write may have gone through and the
 * page must read the case back before anyone repeats the command.
 */
const REFUSALS = [
  /^(?:Forbidden|Unauthorized):/,
  /^Cannot (?:move from|prepare\/approve|complete)\b/,
  /^Completed annual return cases are locked\b/,
  /^Verified checklist items require\b/,
  /^Payment received requires\b/,
  /^Filing receipt has already been accepted\b/,
  /^Filing proof requires\b/,
  /^Duplicate payment proof\b/,
  /^Payment proof needs current\b/,
  /^Payment not found in case\b/,
  /^Returned proof requires\b/,
  /^(?:Annual return case|Checklist item) not found\b/,
];

export function isCaseCommandRefusal(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return isValidationFailure(error) || REFUSALS.some((pattern) => pattern.test(error.message));
}
