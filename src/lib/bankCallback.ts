// After BankID the bank sends the browser to the https callback. An install that
// serves plain http (Docker on localhost) can't answer that, so the browser shows
// an error page with the bank's answer still in its address. The user pastes that
// address in Settings; this reads the answer out of it as a query string for
// GET /api/bank/callback. Returns null when the text holds no code and no error.
const CALLBACK_KEYS = ['code', 'state', 'error'] as const;

export function callbackQuery(pasted: string): string | null {
  const text = pasted.trim();
  if (!text) return null;
  const q = text.indexOf('?');
  const raw = (q >= 0 ? text.slice(q + 1) : text).split('#')[0];
  const params = new URLSearchParams(raw);
  const out = new URLSearchParams();
  for (const key of CALLBACK_KEYS) {
    const value = params.get(key);
    if (value) out.set(key, value);
  }
  if (!out.has('code') && !out.has('error')) return null;
  return out.toString();
}
