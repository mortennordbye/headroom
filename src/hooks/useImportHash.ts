import { useEffect, useRef } from 'react';

/** Same-origin channel between Headroom tabs: «a bookmark's data opened here». */
const CHANNEL = 'headroom-bookmark-import';

/**
 * A bookmark opens a page at `#<key><payload>` (see lib/bookmarklet/frame.ts).
 * On load and on every hash change: when the fragment starts with `key`, drop it
 * from the address and hand the payload to `onLink`. An empty payload is the
 * waiting import window, opened from another site. When the data opens in
 * another Headroom tab, that tab says so and `onElsewhere` runs here, so a
 * waiting window does not stay open after its data came.
 */
export function useImportHash(key: string, onLink: (encoded: string) => void, onElsewhere?: () => void): void {
  const latest = useRef({ onLink, onElsewhere });
  useEffect(() => {
    latest.current = { onLink, onElsewhere };
  });
  useEffect(() => {
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
    if (channel) channel.onmessage = (e: MessageEvent) => { if (e.data === key) latest.current.onElsewhere?.(); };
    const readHash = () => {
      const hash = window.location.hash;
      if (!hash.startsWith(`#${key}`)) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      const encoded = hash.slice(1 + key.length);
      if (encoded !== '') channel?.postMessage(key);
      latest.current.onLink(encoded);
    };
    readHash();
    window.addEventListener('hashchange', readHash);
    return () => {
      window.removeEventListener('hashchange', readHash);
      channel?.close();
    };
  }, [key]);
}
