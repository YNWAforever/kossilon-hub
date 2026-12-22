/**
 * The router parses link values as JSON, so `?q=1200001` arrives as a number and
 * `?q=true` as a boolean. Both are plain text to a search box. Lists and objects
 * are returned untouched for the page's own validation to refuse.
 */
export function searchTextFromUrl(value: unknown): unknown {
  return typeof value === "number" || typeof value === "boolean" ? String(value) : value;
}
