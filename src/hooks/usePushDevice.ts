import { useCallback, useEffect, useState } from 'react';
import { IS_IOS, isStandalone } from '../lib/platform';

/** What this browser can do with push, and whether it is on. */
export type PushState = 'loading' | 'unsupported' | 'install' | 'denied' | 'off' | 'on';

export interface QuietHours { start: string | null; end: string | null }

const DEFAULT_QUIET: QuietHours = { start: '22:00', end: '07:00' };

const post = (path: string, body: unknown) => fetch(path, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Headroom-Source': 'ui' },
  body: JSON.stringify(body),
});

/** The VAPID public key (base64url) as the bytes PushManager wants. */
function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | undefined> {
  if (!('serviceWorker' in navigator)) return undefined;
  return navigator.serviceWorker.getRegistration();
}

/**
 * Push on this device: turn it on (asks the browser for permission and stores
 * the subscription on the server), off, send a test, and set quiet hours.
 */
export function usePushDevice() {
  const [state, setState] = useState<PushState>('loading');
  const [quiet, setQuietState] = useState<QuietHours>(DEFAULT_QUIET);
  const [busy, setBusy] = useState(false);
  const [endpoint, setEndpoint] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const done = (s: PushState) => { if (!cancelled) setState(s); };
      // iOS has push only in the Home Screen app; a Safari tab has no PushManager.
      if (IS_IOS && !isStandalone()) return done('install');
      if (!('PushManager' in window) || !('Notification' in window)) return done('unsupported');
      const reg = await registration();
      if (!reg) return done('unsupported');
      if (Notification.permission === 'denied') return done('denied');
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return done('off');
      try {
        const res = await post('/api/push/device', { endpoint: sub.endpoint });
        const d = res.ok ? await res.json() as { subscribed: boolean; quietStart: string | null; quietEnd: string | null } : null;
        if (cancelled) return;
        if (d?.subscribed) {
          setEndpoint(sub.endpoint);
          setQuietState({ start: d.quietStart, end: d.quietEnd });
          return done('on');
        }
      } catch { /* offline: show it as off */ }
      done('off');
    })();
    return () => { cancelled = true; };
  }, []);

  const enable = useCallback(async (): Promise<boolean> => {
    setBusy(true);
    try {
      const reg = await registration();
      if (!reg) { setState('unsupported'); return false; }
      const permission = await Notification.requestPermission();
      if (permission !== 'granted') { setState(permission === 'denied' ? 'denied' : 'off'); return false; }
      const keyRes = await fetch('/api/push/key');
      if (!keyRes.ok) return false;
      const { publicKey } = await keyRes.json() as { publicKey: string };
      const sub = (await reg.pushManager.getSubscription())
        ?? await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
      const res = await post('/api/push/subscribe', { subscription: sub.toJSON(), quietStart: quiet.start, quietEnd: quiet.end });
      if (!res.ok) return false;
      setEndpoint(sub.endpoint);
      setState('on');
      return true;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }, [quiet]);

  const disable = useCallback(async () => {
    setBusy(true);
    try {
      const sub = await (await registration())?.pushManager.getSubscription();
      if (sub) {
        await post('/api/push/unsubscribe', { endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setEndpoint(null);
      setState('off');
    } finally {
      setBusy(false);
    }
  }, []);

  const sendTest = useCallback(async (): Promise<boolean> => {
    if (!endpoint) return false;
    setBusy(true);
    try {
      return (await post('/api/push/test', { endpoint })).ok;
    } catch {
      return false;
    } finally {
      setBusy(false);
    }
  }, [endpoint]);

  const setQuiet = useCallback(async (next: QuietHours) => {
    setQuietState(next);
    if (endpoint) await post('/api/push/quiet', { endpoint, quietStart: next.start, quietEnd: next.end }).catch(() => undefined);
  }, [endpoint]);

  return { state, quiet, busy, enable, disable, sendTest, setQuiet };
}
