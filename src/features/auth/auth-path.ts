/**
 * Reads an auth path the way the server behind the proxy could.
 *
 * The proxy forwards the path as it arrived, still encoded, so a guard that
 * compares the literal text is bypassed by `sign-up%2Femail`, `%73ign-up`, a
 * doubled slash or another letter case. Every guard on `/api/auth` compares these
 * plain segments instead.
 */

/** A real path needs one pass. Anything still encoded after this many is hiding something. */
const MAX_DECODE_PASSES = 5;

/**
 * Percent-decodes until the path stops changing. Null when it cannot be decoded
 * or is still changing at the bound, so the caller can refuse what it cannot read.
 */
function fullyDecoded(pathname: string): string | null {
  let current = pathname;
  for (let pass = 0; pass <= MAX_DECODE_PASSES; pass += 1) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) return current;
    current = decoded;
  }
  return null;
}

function resolveDotSegments(segments: readonly string[]): string[] {
  const resolved: string[] = [];
  for (const segment of segments) {
    if (segment === "..") resolved.pop();
    else if (segment !== ".") resolved.push(segment);
  }
  return resolved;
}

export type PlainAuthPath = {
  /** Decoded, lower-case, without empty segments. */
  segments: readonly string[];
  /** The same with `.` and `..` applied. */
  resolved: readonly string[];
};

/** Null when the path has no plain form. Callers treat that as the guarded path. */
export function plainAuthPath(pathname: string): PlainAuthPath | null {
  const decoded = fullyDecoded(pathname);
  if (decoded === null) return null;
  const segments = decoded
    .replaceAll("\\", "/")
    .toLowerCase()
    .split("/")
    .filter((segment) => segment.length > 0);
  return { segments, resolved: resolveDotSegments(segments) };
}
