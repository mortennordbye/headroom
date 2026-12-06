import { useEffect, useRef } from 'react';

/**
 * A bookmark opens a page at `#<key><payload>` (see lib/bookmarklet/frame.ts).
 * On load and on every hash change: when the fragment starts with `key`, drop it
 * from the address and hand the payload to `onLink`.
 */
export function useImportHash(key: string, onLink: (encoded: string) => void): void {
  const latest = useRef(onLink);
  useEffect(() => {
    latest.current = onLink;
  });
  useEffect(() => {
    const readHash = () => {
      const hash = window.location.hash;
      if (!hash.startsWith(`#${key}`)) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      latest.current(hash.slice(1 + key.length));
    };
    readHash();
    window.addEventListener('hashchange', readHash);
    return () => window.removeEventListener('hashchange', readHash);
  }, [key]);
}
