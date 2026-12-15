/** Live requests carry the document and a bearer token. Never downgrade to HTTP. */
export function resolveDocumentScannerEndpoint(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const endpoint = value.trim();
  // URL accepts and repairs missing authorities and backslashes. Reject ambiguous input.
  if (!/^https:\/\/[^/]/i.test(endpoint) || /[\\#\s]/.test(endpoint)) return;
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || !url.hostname || url.username || url.password) return;
    return endpoint;
  } catch {
    return;
  }
}
