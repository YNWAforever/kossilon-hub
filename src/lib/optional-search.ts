import { z } from "zod";

/**
 * A list's search box. Every box opens empty and sends what it holds, so blank
 * means "no search" rather than an invalid request.
 */
export function optionalSearch(maxLength: number) {
  return z
    .string()
    .trim()
    .max(maxLength)
    .transform((value) => value || undefined)
    .optional();
}
