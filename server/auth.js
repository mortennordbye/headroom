// Optional single-user password auth. Pure, dependency-free helpers (Node crypto
// only) so index.js holds just the wiring and this stays unit-testable.
//
// Two ways to turn auth on, resolved by `resolveAuth` in strict precedence:
//   1. env AUTH_PASSWORD (plaintext, e.g. a k8s Secret) — forces auth on and
//      locks the in-app toggle.
//   2. the app's stored config (a scrypt hash the user set in Settings).
//   3. neither → auth off (the app's default; current behaviour unchanged).
//
// Sessions are opaque tokens; the store keeps only their sha256 (index.js backs
// it with SQLite). Nothing here touches Express or SQLite.
const crypto = require('crypto');

const KEYLEN = 64;

/** scrypt a password → { salt, hash } (hex). */
function hashPassword(plain) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(plain), salt, KEYLEN).toString('hex');
  return { salt, hash };
}

/** Constant-time verify of a password against a stored scrypt salt+hash. */
function verifyPassword(plain, salt, hash) {
  if (!plain || !salt || !hash) return false;
  let derived;
  try {
    derived = crypto.scryptSync(String(plain), salt, KEYLEN);
  } catch {
    return false;
  }
  const stored = Buffer.from(hash, 'hex');
  return derived.length === stored.length && crypto.timingSafeEqual(derived, stored);
}

/** Constant-time string equality (for the env plaintext password). */
function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

/**
 * Resolve the effective auth mode from the environment and the stored app config.
 * Returns { enabled, source: 'env'|'app'|'none', verify(plain) }. `verify` is a
 * closure so the caller never has to know which source won.
 */
function resolveAuth(env, stored) {
  const envPw = env && env.AUTH_PASSWORD;
  if (envPw) {
    return { enabled: true, source: 'env', verify: (p) => safeEqual(p, envPw) };
  }
  if (stored && stored.enabled && stored.salt && stored.hash) {
    return { enabled: true, source: 'app', verify: (p) => verifyPassword(p, stored.salt, stored.hash) };
  }
  return { enabled: false, source: 'none', verify: () => false };
}

/** sha256 of a session token (hex): what the store keeps instead of the token. */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Session store over opaque tokens → expiry. `store` is any object exposing the
 * Map subset used here (`get`/`set`/`delete`/`clear`); it defaults to an in-memory
 * Map (single-process, lost on restart). Pass a persistent-backed store (e.g.
 * SQLite) to keep sessions alive across restarts so users aren't logged out.
 * The store is keyed by sha256(token), never the token itself, so a copy of the
 * store (a backup file) holds nothing that works as a cookie.
 */
function createSessionStore(ttlMs, store = new Map()) {
  const sessions = store; // sha256(token) → expiresAt (ms epoch)
  return {
    create() {
      const token = crypto.randomBytes(32).toString('hex');
      sessions.set(hashToken(token), Date.now() + ttlMs);
      return token;
    },
    isValid(token) {
      if (!token) return false;
      const key = hashToken(token);
      const exp = sessions.get(key);
      if (!exp) return false;
      if (exp <= Date.now()) { sessions.delete(key); return false; }
      return true;
    },
    destroy(token) { if (token) sessions.delete(hashToken(token)); },
    clear() { sessions.clear(); },
  };
}

/** Parse a Cookie header into a plain object (avoids a cookie-parser dep). */
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    // A bad escape (e.g. `100%`) in some other cookie must not fail the request.
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* skip it */ }
  }
  return out;
}

/** Serialize a Set-Cookie value. `maxAge` in seconds; `secure` adds the flag. */
function serializeCookie(name, value, { maxAge, secure } = {}) {
  let c = `${name}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/`;
  if (maxAge != null) c += `; Max-Age=${maxAge}`;
  if (secure) c += '; Secure';
  return c;
}

/**
 * Build the `/api/*` auth gate middleware. The path is lowercased before every
 * comparison because Express matches routes case-insensitively by default — a
 * case-sensitive check let `/API/data` skip the gate yet still reach the
 * `/api/data` handler (an auth bypass). Pure factory (deps injected) so the gate
 * logic is unit-testable without booting Express.
 */
function makeAuthGate({ exempt, currentAuth, isValidSession, tokenFromReq }) {
  const exemptSet = new Set([...exempt].map((p) => p.toLowerCase()));
  return (req, res, next) => {
    const path = (req.path || '').toLowerCase();
    if (!path.startsWith('/api/')) return next();   // static / SPA shell stays public
    if (exemptSet.has(path)) return next();
    const auth = currentAuth();
    if (!auth.enabled) return next();
    if (isValidSession(tokenFromReq(req))) return next();
    return res.status(401).json({ error: 'authentication required' });
  };
}

module.exports = {
  hashPassword,
  verifyPassword,
  safeEqual,
  resolveAuth,
  createSessionStore,
  parseCookies,
  serializeCookie,
  makeAuthGate,
};
