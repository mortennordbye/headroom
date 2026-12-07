// The Headroom side of a bookmark link (see frame.ts): decode the fragment and
// read its envelope. Hostile input: the fragment is whatever the URL holds.

/** Decode `<base64 of UTF-8 JSON>` from the fragment, or null when it can't be read. */
export function decodeLinkPayload(encoded: string): unknown {
  try {
    const bin = atob(decodeURIComponent(encoded));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder('utf-8').decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

/**
 * The envelope every bookmark sends: `{ v: 1, bv, src, ...fields }`. Returns
 * the record when `v` and `src` match, else null. `bookmarkVersion` is the
 * bookmark's code version, 0 when it sent none or an odd one.
 */
export function readLinkEnvelope(raw: unknown, src: string): { record: Record<string, unknown>; bookmarkVersion: number } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.v !== 1 || r.src !== src) return null;
  const bv = r.bv;
  return { record: r, bookmarkVersion: typeof bv === 'number' && Number.isFinite(bv) && bv > 0 ? Math.floor(bv) : 0 };
}

/** An import from a bookmark older than the current code: the review asks for a new one. */
export const isOutdatedBookmark = (bookmarkVersion: number | undefined, current: number): boolean =>
  (bookmarkVersion ?? 0) < current;
