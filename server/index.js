const express = require('express');
const helmet = require('helmet');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const Database = require('better-sqlite3');
const path = require('path');
const net = require('net');
const crypto = require('crypto');
const http = require('http');
const fs = require('fs');
const { fetchCpi, withYoy } = require('./ssb');
const { fetchKvmpris, dwellingToBoligtype } = require('./boligPrices');
const { fetchWageStats, fetchOccupationWage, OCCUPATIONS, OCCUPATION_MEASURE } = require('./wageStats');
const { lookupPostnr } = require('./postnummer');
const { isValidOrgnr, fetchBrreg } = require('./brreg');
const { createMarketStore, makeMarketGate, parseBatch, parseListing, parseSale, isPastDay } = require('./market');
const { fetchPolicyRate, fetchExchangeRates, rateOn, isIsoDay } = require('./norgesBank');
const { isValidIsin, lookupSymbol, fetchQuote } = require('./prices');
const bank = require('./bank');
const { startBackupSchedule, parseCount } = require('./backup');
const { createBankSyncController, singleFlight, oneAtATime } = require('./bankSync');
const { resolveAuth, hashPassword, safeEqual, createSessionStore, parseCookies, serializeCookie, makeAuthGate } = require('./auth');
const { isDemoMode, makeDemoGate, parseTrustProxy } = require('./demo');
const { isWindowComplete, osloMonthKey } = require('./cpiWindow');
const { changedKeys, revertChange } = require('./revert');
const { migrateHistory, historyStatements } = require('./history');
const { mountStatic } = require('./staticAssets');
const { isValidFinancePayload } = require('./payload');
const { localMonthKey, runMonthlyWorkOnce, startMonthlyWorkSchedule } = require('./monthlyWorkJob');
const { createPushService, startPushSchedule, mountPushRoutes } = require('./push');
const pkg = require('./package.json');

// Public read-only demo instance (see server/demo.js). Off unless DEMO_MODE is
// set, so a normal deployment is untouched.
const DEMO_MODE = isDemoMode(process.env);

// Build identity. CI passes the commit SHA as BUILD_SHA (see Dockerfile / the
// build workflow's build-args); local runs report 'dev'. Together with the
// package version this makes "what am I running" answerable via /api/version.
const BUILD_SHA = process.env.BUILD_SHA || 'dev';

const app = express();

// Behind a reverse proxy the socket address is the proxy's. TRUST_PROXY names
// the hops/addresses to trust for X-Forwarded-For, so the per-IP rate limits see
// the real client. Unset, forwarded headers are ignored.
// Never `true`: that would let any client pick its own rate-limit key.
// A bad value stops a demo instance (as before). Elsewhere TRUST_PROXY used to
// be ignored, so a bad value there only logs a warning and the app runs without
// trusting any proxy, instead of failing every start after an upgrade.
try {
  const TRUST_PROXY = parseTrustProxy(process.env.TRUST_PROXY);
  if (TRUST_PROXY !== undefined) {
    app.set('trust proxy', TRUST_PROXY);
    if (!DEMO_MODE) {
      console.warn('[proxy] TRUST_PROXY is set: X-Forwarded-For from %j is trusted for the login rate limit. '
        + 'The app port must be reachable only through that proxy, never directly.', TRUST_PROXY);
    }
  }
} catch (err) {
  if (DEMO_MODE) throw err;
  console.warn('[proxy] TRUST_PROXY ignored (%s): forwarded headers are not trusted', err.message);
}

// Security headers. CSP is tailored to what the app actually loads: same-origin
// scripts/assets, inline styles (Tailwind v4 + Recharts inject them), and Google
// Fonts. `connect-src 'self'` keeps the API same-origin only.
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      fontSrc: ["'self'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      workerSrc: ["'self'"],
      manifestSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"],
      // The app is served over plain HTTP by design (loopback / reverse proxy
      // terminates TLS). Don't force sub-resources to https — that would break
      // same-origin asset loads when accessed over http on a non-loopback host.
      upgradeInsecureRequests: null,
    },
  },
  // HSTS is pointless (and can lock users out) for a plain-HTTP loopback service.
  hsts: false,
  // Fonts/assets are same-origin; the default 'require-corp' would block them.
  crossOriginEmbedderPolicy: false,
}));

// Host-header check (a DNS-rebinding guard): a web page on a host name the
// attacker controls can point that name at 127.0.0.1 and then read the API as
// same-origin. Loopback names (localhost, 127.0.0.1, [::1]) and IP literals,
// with any port, are always served. ALLOWED_HOSTS (comma-separated) adds more
// names. With ALLOWED_HOSTS unset, any other name is served only while the
// password is on or on a demo instance, so a host name behind a reverse proxy
// keeps working without new config there.
const ALLOWED_HOSTS = (process.env.ALLOWED_HOSTS || '')
  .split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
const isLoopbackOrIp = (host) =>
  host === 'localhost' || net.isIP(host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host) !== 0;
// The raw Host header, not req.hostname: with `trust proxy` set req.hostname
// comes from X-Forwarded-Host, which a client can spoof past this guard.
// Port stripped the way Express does it, IPv6-literal safe.
function requestHost(req) {
  const raw = req.headers.host || '';
  const portAt = raw.indexOf(':', raw[0] === '[' ? raw.indexOf(']') + 1 : 0);
  return (portAt === -1 ? raw : raw.slice(0, portAt)).toLowerCase();
}
// Whether this host is served with the password off.
const hostServedWithoutPassword = (host) =>
  !host || isLoopbackOrIp(host) || ALLOWED_HOSTS.includes(host) || (ALLOWED_HOSTS.length === 0 && DEMO_MODE);
app.use((req, res, next) => {
  const host = requestHost(req);
  if (hostServedWithoutPassword(host)) return next();
  if (ALLOWED_HOSTS.length === 0 && currentAuth().enabled) return next();
  res.status(421).json({
    error: ALLOWED_HOSTS.length === 0
      ? `host name "${host}" is not served while the password is off and ALLOWED_HOSTS is unset: set ALLOWED_HOSTS=${host} on the server and restart it`
      : `host name "${host}" is not in ALLOWED_HOSTS: add it on the server and restart it`,
  });
});

// The whole dataset is a single JSON blob that grows as transactions/snapshots
// accumulate. Keep the limit generous so a large history doesn't start silently
// 413-ing saves; the size warning below flags when it's getting big.
app.use(express.json({ limit: '10mb' }));

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'database.sqlite');
let db;
try {
  db = new Database(DB_PATH);
} catch (err) {
  // Almost always a permissions problem: the data volume isn't writable by the
  // container user. Fail with a clear, actionable message instead of a raw
  // SQLITE_CANTOPEN stack trace.
  console.error(`[db] Could not open ${DB_PATH}: ${err.message}`);
  console.error(`[db] Ensure DATA_DIR (${DATA_DIR}) is writable by uid ${process.getuid ? process.getuid() : '?'}. ` +
    `For Docker, either let the container start as root (it drops to 'node' after fixing perms) or chown the volume to that user.`);
  process.exit(1);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS finance_data (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS inflation_cache (
    month TEXT PRIMARY KEY,
    cpi_index REAL NOT NULL,
    fetched_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS kvmpris_cache (
    region TEXT NOT NULL,
    boligtype TEXT NOT NULL,
    quarter TEXT NOT NULL,
    price REAL,
    sales REAL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (region, boligtype, quarter)
  );
  CREATE TABLE IF NOT EXISTS policy_rate_cache (
    period TEXT PRIMARY KEY,
    rate REAL NOT NULL,
    fetched_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS exchange_rate_cache (
    currency TEXT NOT NULL,
    day TEXT NOT NULL,
    rate REAL NOT NULL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (currency, day)
  );
  CREATE TABLE IF NOT EXISTS wage_stats_cache (
    year INTEGER PRIMARY KEY,
    median REAL NOT NULL,
    fetched_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS occupation_wage_cache (
    code TEXT NOT NULL,
    year INTEGER NOT NULL,
    median REAL NOT NULL,
    p25 REAL,
    p75 REAL,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (code, year)
  );
  CREATE TABLE IF NOT EXISTS price_cache (
    isin TEXT PRIMARY KEY,
    symbol TEXT,
    price REAL,
    currency TEXT,
    quote_at TEXT,
    fetched_at INTEGER,
    attempt_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS brreg_cache (
    orgnr TEXT PRIMARY KEY,
    body TEXT,
    fetched_at INTEGER,
    attempt_at INTEGER NOT NULL
  );
`);
// Rolling per-write history of the finance blob (schema in ./history).
migrateHistory(db);

// SSB replaced KPI table 03013 (2015=100) with 14700 (2025=100) in Feb 2026.
// Cached cpi_index values from the old table are on a different base and would
// corrupt cross-month ratios if mixed with the new series, so purge them once.
// user_version tracks this migration (0 = pre-switch volumes).
if (db.pragma('user_version', { simple: true }) < 1) {
  db.exec('DELETE FROM inflation_cache; PRAGMA user_version = 1;');
}

// Optimistic-concurrency revision. Existing volumes predate the column, so add
// it if missing (SQLite has no ADD COLUMN IF NOT EXISTS). Every write bumps rev;
// a POST carrying a stale rev is rejected (409) instead of clobbering a newer
// write from another tab/device or the bank-sync cron.
if (!db.prepare('PRAGMA table_info(finance_data)').all().some((c) => c.name === 'rev')) {
  db.exec('ALTER TABLE finance_data ADD COLUMN rev INTEGER NOT NULL DEFAULT 0');
}

// Optional password auth config (single row). Kept OUT of the user data blob so
// the client's whole-blob autosave can't clobber it and the hash never leaks into
// exports/backups. See server/auth.js for the precedence (env > this > off).
db.exec(`
  CREATE TABLE IF NOT EXISTS auth_config (
    id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    salt TEXT,
    hash TEXT
  );
`);
const authGetStmt = db.prepare('SELECT enabled, salt, hash FROM auth_config WHERE id = ?');
const authWriteStmt = db.prepare(
  'INSERT INTO auth_config (id, enabled, salt, hash) VALUES (@id, @enabled, @salt, @hash) ' +
  'ON CONFLICT(id) DO UPDATE SET enabled = @enabled, salt = @salt, hash = @hash'
);
function readAuthConfig() {
  const row = authGetStmt.get('auth');
  return row ? { enabled: !!row.enabled, salt: row.salt, hash: row.hash } : null;
}
// The stored config, held in memory. The host check and the auth gate read it
// on every request, so no request (page assets included) costs a database read.
// Only writeAuthConfig changes the row, and it updates this copy too.
let authConfig = readAuthConfig();
function writeAuthConfig(config) {
  authWriteStmt.run({ id: 'auth', ...config });
  authConfig = readAuthConfig();
}
// The effective auth mode right now (env override beats the stored config).
function currentAuth() {
  return resolveAuth(process.env, authConfig);
}

const SESSION_COOKIE = 'hr_session';
const SESSION_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 days

// Sessions live in the data volume (like auth_config) so a container restart no
// longer logs everyone out. Only sha256(token) is stored (see auth.js), so the
// nightly backups of this file hold nothing that works as a cookie. Separate from
// the user blob so the client's autosave can't touch them and they never export.
// The older `sessions` table held raw tokens: drop it (those users log in again).
db.exec(`
  DROP TABLE IF EXISTS sessions;
  CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL
  );
`);
const sessGetStmt = db.prepare('SELECT expires_at AS exp FROM auth_sessions WHERE token_hash = ?');
const sessSetStmt = db.prepare(
  'INSERT INTO auth_sessions (token_hash, expires_at) VALUES (?, ?) ' +
  'ON CONFLICT(token_hash) DO UPDATE SET expires_at = excluded.expires_at',
);
const sessDelStmt = db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?');
const sessClearStmt = db.prepare('DELETE FROM auth_sessions');
const sessPruneStmt = db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?');
sessPruneStmt.run(Date.now()); // drop anything already expired on boot

// Sessions made under one AUTH_PASSWORD must not outlive it. auth_config row
// 'env' keeps scrypt(env password) salted with a random key in its own file in
// DATA_DIR. The backups copy only the database, so a backup alone gives nothing
// to guess the password against offline. When the env password is new, changed
// or removed since the last start (or the key file is gone), every session ends.
{
  const envPw = process.env.AUTH_PASSWORD;
  const seen = authGetStmt.get('env');
  let fingerprint = null;
  if (envPw) {
    // 32 random bytes as 64 hex characters. Anything else (missing, empty after a
    // full disk, damaged) is replaced; the fingerprint then differs once and the
    // sessions end. Written to a temp file and renamed, so it is never partial.
    const keyPath = path.join(DATA_DIR, 'auth-fingerprint.key');
    let key = fs.existsSync(keyPath) ? fs.readFileSync(keyPath, 'utf8') : '';
    if (!/^[0-9a-f]{64}$/.test(key)) {
      key = crypto.randomBytes(32).toString('hex');
      const tmp = `${keyPath}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, key, { mode: 0o600 });
      fs.renameSync(tmp, keyPath);
    }
    // A slow hash salted with the secret key: a copy of the database alone cannot be
    // used to guess the password (the key file is not in backups).
    fingerprint = crypto.scryptSync(envPw, Buffer.from(key, 'hex'), 32).toString('hex');
  }
  const same = fingerprint ? !!seen && safeEqual(seen.hash || '', fingerprint) : !seen;
  if (!same) {
    sessClearStmt.run();
    if (fingerprint) authWriteStmt.run({ id: 'env', enabled: 1, salt: null, hash: fingerprint });
    else db.prepare('DELETE FROM auth_config WHERE id = ?').run('env');
    console.log('[auth] AUTH_PASSWORD is new, changed or removed since the last start: all sessions ended');
  }
}
const sessionStore = {
  get: (token) => sessGetStmt.get(token)?.exp,
  set: (token, exp) => { sessSetStmt.run(token, exp); },
  delete: (token) => { sessDelStmt.run(token); },
  clear: () => { sessClearStmt.run(); },
};
const sessions = createSessionStore(SESSION_TTL_MS, sessionStore);

// Rate limiting. Single-user, so the API ceiling is one global bucket — a
// generous one that only trips on a pathological flood (the debounced autosave
// stays far below it).
// A public demo has many callers, so there the API ceiling is per client IP
// (IPv6 grouped by /56 via ipKeyGenerator) instead of one bucket any visitor
// could drain for everyone.
// The auth mutations get a strict guard against password guessing that counts
// only failed attempts (4xx/5xx answers): 10 per client IP, so one client can't
// lock the owner out, and 30 in all, the cap on total guessing (also against a
// client that fakes X-Forwarded-For for a new bucket each time). Behind a
// reverse proxy every client shares the proxy's IP unless TRUST_PROXY names it.
const globalKey = () => 'single-user';
const ipKey = (req) => ipKeyGenerator(req.ip || '');
const apiLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 2000, keyGenerator: DEMO_MODE ? ipKey : globalKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, skipSuccessfulRequests: true, keyGenerator: ipKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
const authBackstopLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, skipSuccessfulRequests: true, keyGenerator: globalKey, standardHeaders: false, legacyHeaders: false, validate: false });
app.use('/api/', apiLimiter);
// Per IP first: a request refused there never counts against the backstop, so
// one address adds at most 10 to it.
app.use(['/api/auth/login', '/api/auth/config'], authLimiter, authBackstopLimiter);

const sessionToken = (req) => parseCookies(req.headers.cookie)[SESSION_COOKIE];
// Set Secure only when the request actually arrived over TLS (the app itself is
// served plain-HTTP behind a TLS-terminating proxy).
const cookieSecure = (req) => (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';

// Close the API down to safe reads on a public demo instance. Mounted BEFORE the
// auth gate so the demo is read-only regardless of whether auth is configured —
// this is the security boundary; the client's demo mode is only presentation.
if (DEMO_MODE) {
  console.log('[demo] DEMO_MODE is on — the API is read-only and bank routes are closed');
  app.use(makeDemoGate());
}

// Gate /api/* when auth is on. Static assets and the SPA shell stay public (they
// hold no personal data — the login screen renders from them); health, version
// and the auth endpoints themselves are exempt so login can happen.
const AUTH_EXEMPT = ['/healthz', '/api/version', '/api/config', '/api/auth/status', '/api/auth/login', '/api/auth/logout'];
app.use(makeAuthGate({
  exempt: AUTH_EXEMPT,
  currentAuth,
  isValidSession: (token) => sessions.isValid(token),
  tokenFromReq: sessionToken,
}));

app.get('/api/auth/status', (req, res) => {
  const auth = currentAuth();
  res.json({
    authEnabled: auth.enabled,
    authenticated: !auth.enabled || sessions.isValid(sessionToken(req)),
    source: auth.source,
  });
});

app.post('/api/auth/login', (req, res) => {
  const auth = currentAuth();
  if (!auth.enabled) return res.json({ ok: true }); // nothing to log into
  const password = req.body && req.body.password;
  if (!password || !auth.verify(password)) {
    return res.status(401).json({ error: 'invalid password' });
  }
  const token = sessions.create();
  res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL_MS / 1000, secure: cookieSecure(req) }));
  res.json({ ok: true });
});

app.post('/api/auth/logout', (req, res) => {
  sessions.destroy(sessionToken(req));
  res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: cookieSecure(req) }));
  res.json({ ok: true });
});

// Enable/disable + set the app-level password. Refused when env-forced. Reachable
// unauthenticated only while auth is off (the gate lets it through to bootstrap);
// once on, it needs a valid session like any other protected route.
// Fixed text: the Access card matches it to show its own translated message.
const AUTH_OFF_HOST_ERROR = 'cannot turn the password off from a host name that is not in ALLOWED_HOSTS';
app.post('/api/auth/config', (req, res) => {
  if (process.env.AUTH_PASSWORD) return res.status(409).json({ error: 'auth is managed by server environment' });
  const { enabled, password } = req.body || {};
  if (enabled) {
    if (!password || String(password).length < 4) return res.status(400).json({ error: 'password too short' });
    const { salt, hash } = hashPassword(String(password));
    writeAuthConfig({ enabled: 1, salt, hash });
    // A new password ends every session made under the old one, then logs the
    // caller in (they just set it) so they aren't bounced to the login screen.
    sessions.clear();
    const token = sessions.create();
    res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL_MS / 1000, secure: cookieSecure(req) }));
  } else {
    // With the password off, this host name would get 421 from then on, and the
    // app could not be reached here to turn it back on.
    if (!hostServedWithoutPassword(requestHost(req))) {
      return res.status(409).json({ error: AUTH_OFF_HOST_ERROR });
    }
    writeAuthConfig({ enabled: 0, salt: null, hash: null });
    sessions.clear(); // disabling logs everyone out
    res.setHeader('Set-Cookie', serializeCookie(SESSION_COOKIE, '', { maxAge: 0, secure: cookieSecure(req) }));
  }
  res.json({ ok: true });
});

const getStmt = db.prepare('SELECT content, rev FROM finance_data WHERE id = ?');
const writeStmt = db.prepare(
  'INSERT INTO finance_data (id, content, rev) VALUES (@id, @content, @rev) ' +
  'ON CONFLICT(id) DO UPDATE SET content = @content, rev = @rev'
);
// Revision retention: everything from the last DATA_HISTORY_DAYS, never fewer
// than the newest DATA_HISTORY_MIN, and the stored snapshots never larger than
// DATA_HISTORY_MAX_BYTES in total (a storage ceiling; the nightly backups copy
// this table too).
const DATA_HISTORY_DAYS = 90;
const DATA_HISTORY_MIN = 20;
const DATA_HISTORY_MAX_BYTES = 200 * 1024 * 1024;
// Back-to-back UI autosaves fold into one revision, so an editing session is
// one restore point and can't push other changes out: while the newest revision
// is a UI save younger than UI_FOLD_GAP_MS, made on top of the save before this
// one, and its session started less than UI_FOLD_SESSION_MS ago.
const UI_FOLD_GAP_MS = 10 * 60 * 1000;
const UI_FOLD_SESSION_MS = 30 * 60 * 1000;
// Who may label their own writes via X-Headroom-Source. bank-sync, auto (the
// morning monthly work), restore and undo are set by the server itself.
const CLIENT_SOURCES = new Set(['ui', 'mcp', 'import']);

const {
  insert: historyInsertStmt,
  newest: historyNewestStmt,
  delete: historyDeleteStmt,
  pruneAge: historyPruneAgeStmt,
  pruneBytes: historyPruneBytesStmt,
  list: historyListStmt,
  get: historyGetStmt,
} = historyStatements(db);
const historySourcesSinceStmt = db.prepare('SELECT rev, source, change FROM finance_history WHERE rev > ? ORDER BY rev DESC');
// Writes that replace the data rather than edit it. A client refused with a 409
// takes the server copy after one of these instead of merging its edits into it.
const REPLACING_SOURCES = new Set(['import', 'restore', 'undo']);

/**
 * Who wrote since `clientRev`, for a 409: the newest import, restore or undo
 * among the revisions after it, else the newest revision's source. Null when the
 * history cannot tell: the client's rev is not behind the stored one (a data
 * volume put back from a backup), or the rows do not chain back from `storedRev`
 * to `clientRev` through each row's prevRev (history is best-effort and pruned).
 * The client merges only after a known edit source, so null means "take the
 * server copy".
 */
function sourceSince(clientRev, storedRev) {
  if (!Number.isFinite(clientRev) || !Number.isFinite(storedRev) || clientRev >= storedRev) return null;
  let expected = storedRev;
  let newest = null;
  let replacing = null;
  for (const row of historySourcesSinceStmt.all(clientRev)) {
    if (row.rev !== expected) return null;
    newest ??= row.source;
    if (REPLACING_SOURCES.has(row.source)) replacing ??= row.source;
    const change = parseChange(row.change);
    if (!change) return null; // a legacy row: no chain to follow
    // The first write ever has no revision before it: its chain starts at 0.
    const prevRev = change.prevRev ?? 0;
    if (!Number.isFinite(prevRev)) return null;
    if (prevRev <= clientRev) return replacing ?? newest;
    expected = prevRev;
  }
  return null;
}

/** Parse a stored `change` column ({ keys, prevRev, since }); null for legacy rows. */
function parseChange(raw) {
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

/** Sanitize a client-supplied revision label: printable, trimmed, bounded. */
function cleanLabel(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  return s || null;
}

// Record one revision: who wrote it, which top-level keys it changed versus the
// blob it was saved on top of (`prevRev`, whose snapshot is the undo's "before"),
// folding into the previous UI revision when that's the same editing session.
// One transaction, so a fold never deletes the old row without the new one landing.
const recordHistory = db.transaction((rev, content, prevContent, prevRev, meta) => {
  let prev = null;
  try { prev = prevContent ? JSON.parse(prevContent) : null; } catch { /* corrupt prior: diff against empty */ }
  const now = Date.now();
  let change = { keys: changedKeys(prev, JSON.parse(content)), prevRev, since: new Date(now).toISOString() };
  const newest = historyNewestStmt.get();
  const older = newest ? parseChange(newest.change) : null;
  if (
    meta.source === 'ui' && newest && newest.source === 'ui' && older
    && newest.rev === prevRev
    && now - Date.parse(newest.ts) >= 0 && now - Date.parse(newest.ts) < UI_FOLD_GAP_MS
    && now - Date.parse(older.since) < UI_FOLD_SESSION_MS
  ) {
    change = { keys: [...new Set([...older.keys, ...change.keys])], prevRev: older.prevRev, since: older.since };
    historyDeleteStmt.run(newest.rev);
  }
  historyInsertStmt.run(rev, new Date(now).toISOString(), content, meta.source, meta.label ?? null, JSON.stringify(change), content);
  historyPruneAgeStmt.run(new Date(now - DATA_HISTORY_DAYS * 86400000).toISOString(), DATA_HISTORY_MIN);
  historyPruneBytesStmt.run(DATA_HISTORY_MAX_BYTES, DATA_HISTORY_MIN);
});

// Snapshot a committed revision into the rolling history. Best-effort: a history
// failure must never fail the actual save, so it's guarded (and rolled back whole).
function appendHistory(rev, content, prevContent, prevRev, meta) {
  try {
    recordHistory(rev, content, prevContent, prevRev, meta);
  } catch (err) {
    console.warn('[history] failed to record revision', rev, err.message);
  }
}

// The newest write, when it was an app save that sent an X-Save-Id: its id, the
// rev it wrote and the rev it was based on. Any other write clears it (in
// writeBlob). Memory only: after a restart a save falls back to the plain rev check.
let lastAppSave = null;
const SAVE_ID_RE = /^[A-Za-z0-9_-]{8,64}$/;

// Persist `content` for `id`, bumping rev from `prevRev`. Returns the new rev.
// Writes to the primary 'headroom' blob are snapshotted into finance_history,
// attributed to `meta.source` (ui | mcp | import | bank-sync | auto | restore | undo).
function writeBlob(id, content, prevRev, meta = { source: 'ui' }) {
  if (id === 'headroom') lastAppSave = null;
  const prior = id === 'headroom' ? getStmt.get(id) : null;
  const rev = (prevRev ?? 0) + 1;
  writeStmt.run({ id, content, rev });
  if (id === 'headroom') appendHistory(rev, content, prior ? prior.content : null, prior ? prior.rev : null, meta);
  return rev;
}

// The history routes that change data take no body, so a cross-site form POST
// would reach them as a "simple" request when auth is off. Requiring a custom
// header forces a CORS preflight, which a foreign origin can't pass.
function requireAppHeader(req, res, next) {
  if (!req.get('X-Headroom-Source')) return res.status(403).json({ error: 'missing X-Headroom-Source header' });
  next();
}

// Read + parse the single stored finance blob. Returns { content, rev } or null
// when the row is missing or its JSON is corrupt — callers decide the fallback
// (send null, keep the incoming payload, or 409). Guards the parse that was
// previously unguarded in /api/bank/sync.
function readBlob(id = 'headroom') {
  const row = getStmt.get(id);
  if (!row) return null;
  try {
    return { content: JSON.parse(row.content), rev: row.rev };
  } catch {
    return null;
  }
}

const inflationGetRange = db.prepare(
  'SELECT month, cpi_index AS cpiIndex, fetched_at AS fetchedAt FROM inflation_cache WHERE month >= ? AND month <= ? ORDER BY month ASC'
);
const inflationUpsert = db.prepare(
  'INSERT OR REPLACE INTO inflation_cache (month, cpi_index, fetched_at) VALUES (?, ?, ?)'
);
const inflationLatest = db.prepare(
  'SELECT MAX(fetched_at) AS latest FROM inflation_cache'
);

const kvmprisGet = db.prepare(
  'SELECT quarter, price, sales, fetched_at AS fetchedAt FROM kvmpris_cache WHERE region = ? AND boligtype = ? ORDER BY quarter ASC'
);
const kvmprisUpsert = db.prepare(
  'INSERT OR REPLACE INTO kvmpris_cache (region, boligtype, quarter, price, sales, fetched_at) VALUES (?, ?, ?, ?, ?, ?)'
);

const policyRateGetAll = db.prepare(
  'SELECT period, rate, fetched_at AS fetchedAt FROM policy_rate_cache ORDER BY period ASC'
);
const policyRateUpsert = db.prepare(
  'INSERT OR REPLACE INTO policy_rate_cache (period, rate, fetched_at) VALUES (?, ?, ?)'
);
const policyRateLatest = db.prepare(
  'SELECT MAX(fetched_at) AS latest FROM policy_rate_cache'
);

const exchangeRateGet = db.prepare('SELECT rate FROM exchange_rate_cache WHERE currency = ? AND day = ?');
const exchangeRateUpsert = db.prepare(
  'INSERT OR REPLACE INTO exchange_rate_cache (currency, day, rate, fetched_at) VALUES (?, ?, ?, ?)'
);

const wageStatsGetAll = db.prepare(
  'SELECT year, median, fetched_at AS fetchedAt FROM wage_stats_cache ORDER BY year ASC'
);
const wageStatsUpsert = db.prepare(
  'INSERT OR REPLACE INTO wage_stats_cache (year, median, fetched_at) VALUES (?, ?, ?)'
);
const wageStatsLatest = db.prepare(
  'SELECT MAX(fetched_at) AS latest FROM wage_stats_cache'
);

const occupationWageGet = db.prepare(
  'SELECT year, median, p25, p75, fetched_at AS fetchedAt FROM occupation_wage_cache WHERE code = ? ORDER BY year ASC'
);
const occupationWageUpsert = db.prepare(
  'INSERT OR REPLACE INTO occupation_wage_cache (code, year, median, p25, p75, fetched_at) VALUES (?, ?, ?, ?, ?, ?)'
);

// Brreg lookups (GET /api/brreg/:orgnr). One row per org number: the parsed
// answer, when it was fetched, and when Brreg was last tried (the cooldown).
const brregGet = db.prepare('SELECT body, fetched_at AS fetchedAt, attempt_at AS attemptAt FROM brreg_cache WHERE orgnr = ?');
const brregAttempt = db.prepare(
  'INSERT INTO brreg_cache (orgnr, attempt_at) VALUES (?, ?) ON CONFLICT(orgnr) DO UPDATE SET attempt_at = excluded.attempt_at'
);
const brregStore = db.prepare('UPDATE brreg_cache SET body = ?, fetched_at = ? WHERE orgnr = ?');
const brregPrune = db.prepare('DELETE FROM brreg_cache WHERE attempt_at < ?');

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_TTL_MS = 30 * ONE_DAY_MS;
// Upstream-attempt throttle: at most one SSB call per hour, regardless of
// outcome. Without it, any state that keeps `needsRefresh` true (SSB outage,
// an API change, or a requested range SSB simply doesn't have) turns EVERY
// page load into an SSB hit — log spam at best, a block at worst (SSB's
// limit is 30 req/min/IP). In-memory is fine: one process, and a restart
// granting one fresh attempt is harmless.
const SSB_ATTEMPT_COOLDOWN_MS = 60 * 60 * 1000;
let lastSsbAttemptAt = 0;
// Per-query throttle for the kvmpris endpoint, keyed by `region:boligtype`.
// A single shared timestamp (like inflation's) would let the first fetch block
// every *other* kommune/type combo for an hour — but each combo is a distinct
// SSB query. Keyed instead: each combo may attempt once per hour, and a broken
// or empty one can't hammer SSB. Bounded by kommuner×boligtypes (~1.8k keys).
const kvmprisAttemptAt = new Map();
// Per-code throttle for /api/wage-stats/occupation, as for kvmpris.
const occupationWageAttemptAt = new Map();
// Independent throttle for the Norges Bank policy-rate endpoint.
let lastPolicyRateAttemptAt = 0;
// Independent throttle for the SSB wage-statistics endpoint (single global
// series, so one shared attempt timer is correct — like policy-rate).
let lastWageStatsAttemptAt = 0;

// Cheap liveness probe: exercises the DB so a hung event loop / broken SQLite
// handle fails the healthcheck instead of staying "Up" forever.
const healthStmt = db.prepare('SELECT 1 AS ok');
app.get('/healthz', (_req, res) => {
  try {
    healthStmt.get();
    res.json({ ok: true });
  } catch {
    res.status(500).json({ ok: false });
  }
});

// "What version am I running." version is the single source in package.json;
// sha is the CI-stamped commit ('dev' locally).
app.get('/api/version', (_req, res) => {
  res.json({ version: pkg.version, sha: BUILD_SHA });
});

// Server-side switches the client needs before it decides how to boot. Fetched
// first (ahead of /api/data) so a demo instance can send the visitor straight
// into demo mode instead of loading — and then failing to save — real data.
app.get('/api/config', (_req, res) => {
  res.json({ demoMode: DEMO_MODE });
});

app.get('/api/data', (req, res) => {
  const blob = readBlob();
  // The client echoes this rev back on save so we can detect a stale write.
  res.set('X-Data-Rev', String(blob ? blob.rev : 0));
  res.json(blob ? blob.content : null);
});

const SIZE_WARN_BYTES = 2 * 1024 * 1024; // warn once the blob passes ~2 MB

// Bank-imported transactions carry this id prefix (see server/bank.js).
const EB_ID_PREFIX = bank.EB_ID_PREFIX;

// Anti-clobber: the daily bank sync (scripts/enable-banking/sync.ts) writes
// imported rows straight into the blob. If a client tab was open during a sync,
// its next full-blob autosave would be missing those rows and drop them. Re-add
// any stored eb- rows the incoming payload doesn't have, so the cron can't be
// clobbered. (Trade-off: deleting an imported row in the UI can resurrect it —
// tracked in BACKLOG.md.)
function reconcileBankTransactions(incoming) {
  const blob = readBlob();
  if (!blob) return incoming;
  const stored = blob.content;
  const storedTx = Array.isArray(stored.dailyTransactions) ? stored.dailyTransactions : [];
  const incomingTx = Array.isArray(incoming.dailyTransactions) ? incoming.dailyTransactions : [];
  const incomingIds = new Set(incomingTx.map((t) => t && t.id));
  // A row the user deleted in the UI carries its id in deletedBankIds; don't
  // resurrect it even though it's still in the stored blob.
  const deletedIds = new Set(Array.isArray(incoming.deletedBankIds) ? incoming.deletedBankIds : []);
  const missing = storedTx.filter(
    (t) => t && typeof t.id === 'string' && t.id.startsWith(EB_ID_PREFIX)
      && !incomingIds.has(t.id) && !deletedIds.has(t.id),
  );
  if (missing.length === 0) return incoming;
  console.log(`[data] re-adding ${missing.length} bank tx missing from client payload`);
  return { ...incoming, dailyTransactions: [...incomingTx, ...missing] };
}

// Guard user-authored fields (custom account names, categorization/label rules,
// category budgets, bank-row soft-deletes, billed hours) against a write that omits the field
// entirely — e.g. an older/cached client build that predates the field (a real
// scenario given the PWA stale-service-worker gotcha). Such a write must not
// silently wipe saved data; a dropped deletedBankIds would even resurrect
// deleted bank rows via reconcileBankTransactions. An explicit empty value is
// respected (that's an intentional clear); only a missing field falls back to
// the stored value.
function preserveUserFields(incoming) {
  const blob = readBlob();
  if (!blob) return incoming;
  const stored = blob.content;
  const out = { ...incoming };
  for (const field of ['accountLabels', 'categoryRules', 'labelRules', 'transferRules', 'outlayRules', 'categoryBudgets', 'deletedBankIds', 'deletedBankTombstones', 'billedHours']) {
    const hasStored = stored[field] && (Array.isArray(stored[field]) ? stored[field].length : Object.keys(stored[field]).length);
    if (incoming[field] === undefined && hasStored) {
      console.log(`[data] preserving stored ${field} (incoming payload omitted it)`);
      out[field] = stored[field];
    }
  }
  return out;
}

app.post('/api/data', (req, res) => {
  if (!isValidFinancePayload(req.body)) {
    return res.status(400).json({ error: 'invalid finance payload' });
  }
  // The pagehide beacon flush of older client builds (a PWA can still run one
  // from its cache) can't set headers, so it carries the rev it last saw as
  // `_rev` in the body. Pull it out (and strip it, so it never persists
  // into the stored blob) before the concurrency check below.
  const bodyRev = req.body._rev;
  delete req.body._rev;
  const stored = getStmt.get('headroom');
  // Parse the stored blob defensively. A corrupt row would otherwise lock the
  // user out permanently: GET already serves null (readBlob guards its parse),
  // so the client reports rev 0, which mismatches the corrupt row's real rev
  // and, on the old code, threw inside this 409 branch's JSON.parse — 500ing
  // every save. No read, no write, no recovery. Instead, when the stored blob
  // is unreadable there is no valid prior state to protect: quarantine the
  // corrupt bytes (a truncated blob may be hand-recoverable) and fall through
  // to last-write-wins so this valid payload restores write access.
  let storedContent = null;
  let storedCorrupt = false;
  if (stored) {
    try {
      storedContent = JSON.parse(stored.content);
    } catch {
      storedCorrupt = true;
      console.warn('[data] stored blob is corrupt JSON — quarantining and accepting incoming payload (last-write-wins recovery)');
      writeStmt.run({ id: 'headroom:corrupt', content: stored.content, rev: stored.rev });
    }
  }
  // Optimistic concurrency: if the client sent the rev it last saw (X-Data-Rev
  // header, or `_rev` in the body for the beacon flush) and it no longer
  // matches, a newer write landed in between — reject so we don't clobber it.
  // A request carrying neither (a genuinely old client build), or a corrupt
  // stored blob, keeps the last-write-wins path.
  const clientRev = req.get('X-Data-Rev') ?? (typeof bodyRev === 'number' ? String(bodyRev) : null);
  // A save may name earlier saves of its own whose answer it never got
  // (X-After-Save, comma-separated: timed out, failed, or replaced when the tab
  // was hidden). When one of them is the only write since the rev this one is
  // based on, its content is already in this payload, so this is no conflict.
  const afterSaves = String(req.get('X-After-Save') ?? '').split(',', 20).map((v) => v.trim()).filter((v) => SAVE_ID_RE.test(v));
  const afterOwnSave = lastAppSave != null && stored != null
    && afterSaves.includes(lastAppSave.id) && lastAppSave.rev === stored.rev && lastAppSave.baseRev === Number(clientRev);
  if (stored && !storedCorrupt && clientRev != null && Number(clientRev) !== stored.rev && !afterOwnSave) {
    return res.status(409).json({
      error: 'stale revision — data changed elsewhere',
      currentRev: stored.rev,
      current: storedContent,
      currentSource: sourceSince(Number(clientRev), stored.rev),
    });
  }
  const merged = preserveUserFields(reconcileBankTransactions(req.body));
  // Converge the stored blob: reconcile re-adds any stored eb- row missing from
  // the payload, including legacy bare-id rows the client dropped as twins of a
  // prefixed row (the client dedupes on load but doesn't record those drops in
  // deletedBankIds). Drop them again here, or the blob keeps the dupes and the
  // client/server ping-pong on every save.
  if (Array.isArray(merged.dailyTransactions)) {
    // dropStaleBareTwins: converge legacy bare/prefixed id twins.
    // evictSupersededPending: reconcile re-adds a stored booked row a stale tab
    // dropped, which could sit beside the pending twin that tab still holds —
    // drop the superseded pending row so it doesn't resurrect on save.
    // dropMixedFormatTwins: the same booked row stored under a numeric and a
    // tagged bank ref; a client that dropped the numeric one gets it re-added.
    merged.dailyTransactions = bank.evictSupersededPending(bank.dropMixedFormatTwins(bank.dropStaleBareTwins(merged.dailyTransactions, bank.connectionPrefixes())));
  }
  const content = JSON.stringify(merged);
  if (content.length > SIZE_WARN_BYTES) {
    console.warn(`[data] payload is ${(content.length / 1024 / 1024).toFixed(1)} MB — approaching the body limit`);
  }
  const source = CLIENT_SOURCES.has(req.get('X-Headroom-Source')) ? req.get('X-Headroom-Source') : 'ui';
  const rev = writeBlob('headroom', content, stored ? stored.rev : 0, { source, label: cleanLabel(req.get('X-Headroom-Label')) });
  const saveId = req.get('X-Save-Id');
  if (saveId && SAVE_ID_RE.test(saveId)) lastAppSave = { id: saveId, rev, baseRev: clientRev != null ? Number(clientRev) : null };
  res.set('X-Data-Rev', String(rev));
  res.json({ ok: true, rev });
});

// Rolling revision history (in-volume undo net). Protected like the rest of /api.
// GET /api/history            → recent revisions, newest first (metadata only).
// Each revision says who made it (`source`, `label`), which top-level keys it
// changed (`keys`; null before change tracking), and whether it can be undone on
// its own (`undoable`: the revision it was saved on top of is still kept).
app.get('/api/history', (_req, res) => {
  const rows = historyListStmt.all();
  const kept = new Set(rows.map((r) => r.rev));
  const revisions = rows.map(({ change, ...r }) => {
    const c = parseChange(change);
    return { ...r, keys: c?.keys ?? null, undoable: !!c && c.keys.length > 0 && kept.has(c.prevRev) };
  });
  res.json({ revisions, retentionDays: DATA_HISTORY_DAYS, minKept: DATA_HISTORY_MIN, maxBytes: DATA_HISTORY_MAX_BYTES });
});

// GET /api/history/:rev       → the full finance blob as it was at that revision.
app.get('/api/history/:rev', (req, res) => {
  const row = historyGetStmt.get(Number(req.params.rev));
  if (!row) return res.status(404).json({ error: 'no such revision' });
  let content;
  try {
    content = JSON.parse(row.content);
  } catch {
    return res.status(500).json({ error: 'stored revision is corrupt' });
  }
  const change = parseChange(row.change);
  res.json({ rev: row.rev, ts: row.ts, source: row.source, label: row.label, keys: change?.keys ?? null, content });
});

// POST /api/history/:rev/restore → re-commit a past revision as the new current
// state (itself recorded in history, so a restore is reversible). Faithful
// rollback: the historical bytes are written verbatim after a shape check, with
// no bank-reconcile so the exact old state is what you get back.
app.post('/api/history/:rev/restore', requireAppHeader, (req, res) => {
  const row = historyGetStmt.get(Number(req.params.rev));
  if (!row) return res.status(404).json({ error: 'no such revision' });
  let content;
  try {
    content = JSON.parse(row.content);
  } catch {
    return res.status(500).json({ error: 'stored revision is corrupt' });
  }
  if (!isValidFinancePayload(content)) {
    return res.status(422).json({ error: 'revision is not a valid finance payload' });
  }
  const stored = getStmt.get('headroom');
  const rev = writeBlob('headroom', row.content, stored ? stored.rev : 0, { source: 'restore', label: `#${row.rev}` });
  res.set('X-Data-Rev', String(rev));
  res.json({ ok: true, rev, restoredFrom: row.rev });
});

// POST /api/history/:rev/undo → revert only what that revision changed, keeping
// everything saved after it. A three-way merge (server/revert.js): each touched
// value goes back only if it still equals what that revision wrote; otherwise
// 409 with the conflicting paths and nothing is written. `skipped`: the ids of
// transactions it left out because they were deleted since. Recorded as a new
// revision, so the undo itself can be undone.
app.post('/api/history/:rev/undo', requireAppHeader, (req, res) => {
  const row = historyGetStmt.get(Number(req.params.rev));
  if (!row) return res.status(404).json({ error: 'no such revision' });
  const change = parseChange(row.change);
  if (!change) {
    return res.status(422).json({ error: 'revision predates change tracking; restore it instead' });
  }
  const prevRow = change.prevRev != null ? historyGetStmt.get(change.prevRev) : null;
  if (!prevRow) {
    return res.status(422).json({ error: 'the state before this revision is no longer kept; restore it instead' });
  }
  const current = readBlob();
  if (!current) return res.status(409).json({ error: 'no current data to undo against' });
  let after;
  let before;
  try {
    after = JSON.parse(row.content);
    before = JSON.parse(prevRow.content);
  } catch {
    return res.status(500).json({ error: 'stored revision is corrupt' });
  }
  const result = revertChange(current.content, after, before, change.keys);
  if (result.conflicts) {
    return res.status(409).json({ error: 'changed again since that revision', conflicts: result.conflicts });
  }
  if (!isValidFinancePayload(result.blob)) {
    return res.status(422).json({ error: 'undo would leave an invalid finance payload' });
  }
  const rev = writeBlob('headroom', JSON.stringify(result.blob), current.rev, { source: 'undo', label: `#${row.rev}` });
  res.set('X-Data-Rev', String(rev));
  res.json({ ok: true, rev, undid: row.rev, keys: change.keys, skipped: result.skipped });
});

// In-app restore from a SQLite backup file (what `make backup` copies out), so
// recovery doesn't need a terminal. This only EXTRACTS the JSON blob from the
// uploaded DB and returns it — it never writes the live data. The client feeds
// the returned blob into the normal import preview → confirm flow (which takes a
// safety backup and applies via the usual save path), so there's no second write
// path to keep in sync and no concurrency edge cases here. `express.raw` reads
// the binary body regardless of content type (the global json parser only acts
// on application/json, so it passes a binary upload straight through).
app.post('/api/restore', express.raw({ type: () => true, limit: '50mb' }), (req, res) => {
  const buf = req.body;
  // express.raw yields a Buffer. Reject anything else — a parsed string/array
  // (body-parser type tampering) or a missing body — before any length/byte
  // inspection, so there's no array-vs-string type confusion downstream.
  if (typeof buf !== 'object' || Array.isArray(buf) || !Buffer.isBuffer(buf)) {
    return res.status(400).json({ error: 'not a SQLite backup file' });
  }
  // SQLite files begin with the literal "SQLite format 3\0".
  if (buf.length < 16 || buf.toString('utf8', 0, 15) !== 'SQLite format 3') {
    return res.status(400).json({ error: 'not a SQLite backup file' });
  }
  // Open the uploaded database in memory, read-only — the attacker-controlled
  // bytes never touch disk (no temp file to write or clean up).
  let src;
  try {
    src = new Database(buf, { readonly: true });
    const row = src.prepare("SELECT content FROM finance_data WHERE id = 'headroom'").get();
    if (!row || typeof row.content !== 'string') {
      return res.status(400).json({ error: 'backup contains no finance data' });
    }
    const data = JSON.parse(row.content);
    if (!isValidFinancePayload(data)) {
      return res.status(400).json({ error: 'backup data is not a valid finance blob' });
    }
    res.json({ data });
  } catch (err) {
    console.warn(`[restore] could not read backup: ${err.message}`);
    res.status(400).json({ error: 'could not read the backup database' });
  } finally {
    try { if (src) src.close(); } catch { /* ignore */ }
  }
});

app.get('/api/inflation', async (req, res) => {
  const from = String(req.query.from || '').match(/^\d{4}-\d{2}$/) ? req.query.from : null;
  const to = String(req.query.to || '').match(/^\d{4}-\d{2}$/) ? req.query.to : null;
  if (!from || !to || from > to) {
    return res.status(400).json({ error: 'from/to must be YYYY-MM and from <= to' });
  }

  // Pull a 12-month margin earlier so YoY is defined for the requested window
  const [fy, fm] = from.split('-').map(Number);
  const paddedFrom = `${fy - 1}-${String(fm).padStart(2, '0')}`;

  const cached = inflationGetRange.all(paddedFrom, to);
  const latestRow = inflationLatest.get();
  const latestAt = latestRow?.latest ? Date.parse(latestRow.latest) : 0;
  const ageMs = Date.now() - latestAt;
  // Completeness is measured against what SSB could actually have published,
  // not against `to`. The client asks through the current month, but CPI lands
  // ~10 days after a month ends, so the newest month or two of the window never
  // exists upstream. Counting those as missing made the cache permanently
  // incomplete: a refresh was always due, so every request inside the hourly
  // cooldown fell through to the `else if` below and flagged the data stale —
  // which the client renders as "could not reach SSB", constantly and wrongly.
  // See server/cpiWindow.js.
  const nowMonth = osloMonthKey();
  const haveComplete = isWindowComplete(cached.map(r => r.month), paddedFrom, to, nowMonth);
  const needsRefresh = !haveComplete || ageMs > CACHE_TTL_MS;
  // A user-initiated refresh bypasses the per-hour attempt cooldown (but not the
  // needsRefresh check — nothing to fetch when the cache is already current).
  const force = req.query.force === '1';

  let stale = false;
  if (needsRefresh && (force || Date.now() - lastSsbAttemptAt > SSB_ATTEMPT_COOLDOWN_MS)) {
    lastSsbAttemptAt = Date.now();
    try {
      const points = await fetchCpi(paddedFrom, to);
      const now = new Date().toISOString();
      const tx = db.transaction((pts) => {
        for (const p of pts) inflationUpsert.run(p.month, p.cpiIndex, now);
      });
      tx(points);
    } catch (err) {
      console.warn(`[inflation] SSB fetch failed, serving cache (next attempt in ${Math.round(SSB_ATTEMPT_COOLDOWN_MS / 60000)} min):`, err.message);
      // Only a warning if what we're left serving is actually deficient. A
      // failed fetch while the cache already holds every published month costs
      // the user nothing, so don't tell them the data is unavailable.
      stale = !haveComplete;
    }
  } else if (needsRefresh) {
    // Refresh is due but we attempted recently — serve what we have without
    // touching SSB, flagged stale only if it's genuinely missing months.
    stale = !haveComplete;
  }

  const finalRows = inflationGetRange.all(paddedFrom, to);
  const points = withYoy(finalRows.map(r => ({ month: r.month, cpiIndex: r.cpiIndex })))
    .filter(p => p.month >= from);

  res.json({ points, stale, count: points.length });
});

// Average square-metre price + number of sales for the kommune a postnummer
// belongs to, for one dwelling type (SSB table 14310). Backs the Loan page
// "estimated value" card. Same cache/cooldown/serve-stale shape as inflation.
app.get('/api/kvmpris', async (req, res) => {
  const postnr = String(req.query.postnr || '').match(/^\d{4}$/) ? req.query.postnr : null;
  if (!postnr) {
    return res.status(400).json({ error: 'postnr must be 4 digits' });
  }
  const entry = lookupPostnr(postnr);
  if (!entry) {
    return res.status(404).json({ error: 'unknown postnummer' });
  }
  const region = entry.kommunenr;
  const boligtype = dwellingToBoligtype(String(req.query.type || ''));

  const cached = kvmprisGet.all(region, boligtype);
  const latestAt = cached.reduce((max, r) => Math.max(max, Date.parse(r.fetchedAt) || 0), 0);
  const ageMs = Date.now() - latestAt;
  const needsRefresh = cached.length === 0 || ageMs > CACHE_TTL_MS;
  const force = req.query.force === '1';
  const attemptKey = `${region}:${boligtype}`;
  const lastAttempt = kvmprisAttemptAt.get(attemptKey) || 0;

  let stale = false;
  if (needsRefresh && (force || Date.now() - lastAttempt > SSB_ATTEMPT_COOLDOWN_MS)) {
    kvmprisAttemptAt.set(attemptKey, Date.now());
    try {
      const points = await fetchKvmpris(region, boligtype);
      const now = new Date().toISOString();
      const tx = db.transaction((pts) => {
        for (const p of pts) kvmprisUpsert.run(region, boligtype, p.quarter, p.price, p.sales, now);
      });
      tx(points);
    } catch (err) {
      console.warn(`[kvmpris] SSB fetch failed, serving cache (next attempt in ${Math.round(SSB_ATTEMPT_COOLDOWN_MS / 60000)} min):`, err.message);
      stale = true;
    }
  } else if (needsRefresh) {
    stale = true;
  }

  const rows = kvmprisGet.all(region, boligtype);
  const points = rows.map((r) => ({ quarter: r.quarter, price: r.price, sales: r.sales }));
  const withPrice = points.filter((p) => typeof p.price === 'number');
  const latest = withPrice.length ? withPrice[withPrice.length - 1] : null;

  res.json({
    region,
    poststed: entry.poststed,
    boligtype,
    points,
    latestPrice: latest ? latest.price : null,
    latestSales: latest ? latest.sales : null,
    latestQuarter: latest ? latest.quarter : null,
    stale,
    count: points.length,
  });
});

// Norges Bank key policy rate (styringsrente). Backs the Loan page compare-rate
// card. Same cache/cooldown/serve-stale shape as inflation, but a single global
// series so one shared attempt timer is correct here.
app.get('/api/policyrate', async (req, res) => {
  const cached = policyRateGetAll.all();
  const latestRow = policyRateLatest.get();
  const latestAt = latestRow?.latest ? Date.parse(latestRow.latest) : 0;
  const ageMs = Date.now() - latestAt;
  const needsRefresh = cached.length === 0 || ageMs > CACHE_TTL_MS;
  const force = req.query.force === '1';

  let stale = false;
  if (needsRefresh && (force || Date.now() - lastPolicyRateAttemptAt > SSB_ATTEMPT_COOLDOWN_MS)) {
    lastPolicyRateAttemptAt = Date.now();
    try {
      const points = await fetchPolicyRate();
      const now = new Date().toISOString();
      const tx = db.transaction((pts) => {
        for (const p of pts) policyRateUpsert.run(p.period, p.rate, now);
      });
      tx(points);
    } catch (err) {
      console.warn(`[policyrate] Norges Bank fetch failed, serving cache (next attempt in ${Math.round(SSB_ATTEMPT_COOLDOWN_MS / 60000)} min):`, err.message);
      stale = true;
    }
  } else if (needsRefresh) {
    stale = true;
  }

  const rows = policyRateGetAll.all();
  const points = rows.map((r) => ({ period: r.period, rate: r.rate }));
  const current = points.length ? points[points.length - 1] : null;

  res.json({
    points,
    current: current ? current.rate : null,
    asOf: current ? current.period : null,
    stale,
    count: points.length,
  });
});

// ── SSB wage statistics ──────────────────────────────────────────
// National median gross annual wage, full-time employees, all sectors.
// Live from SSB table 11418 (median månedslønn × 12) via server/wageStats.js,
// cached with the same TTL/cooldown/serve-stale shape as the other SSB series.
// The curated series below is only a cold-cache fallback: if the very first
// fetch fails on an empty cache, we still hand the frontend a plausible series
// instead of nothing.
const WAGE_STATS_STATIC = [
  { year: 2020, median: 547_320 },
  { year: 2021, median: 570_960 },
  { year: 2022, median: 594_480 },
  { year: 2023, median: 630_960 },
  { year: 2024, median: 664_920 },
  { year: 2025, median: 695_640 },
];

app.get('/api/wage-stats', async (req, res) => {
  const cached = wageStatsGetAll.all();
  const latestRow = wageStatsLatest.get();
  const latestAt = latestRow?.latest ? Date.parse(latestRow.latest) : 0;
  const ageMs = Date.now() - latestAt;
  const needsRefresh = cached.length === 0 || ageMs > CACHE_TTL_MS;
  const force = req.query.force === '1';

  let stale = false;
  if (needsRefresh && (force || Date.now() - lastWageStatsAttemptAt > SSB_ATTEMPT_COOLDOWN_MS)) {
    lastWageStatsAttemptAt = Date.now();
    try {
      const points = await fetchWageStats();
      const now = new Date().toISOString();
      const tx = db.transaction((pts) => {
        for (const p of pts) wageStatsUpsert.run(p.year, p.median, now);
      });
      tx(points);
    } catch (err) {
      console.warn(`[wage-stats] SSB fetch failed, serving cache (next attempt in ${Math.round(SSB_ATTEMPT_COOLDOWN_MS / 60000)} min):`, err.message);
      stale = true;
    }
  } else if (needsRefresh) {
    stale = true;
  }

  const rows = wageStatsGetAll.all();
  if (rows.length === 0) {
    // Cold cache and the fetch failed — hand back the curated fallback so the
    // salary timeline still has a benchmark line.
    return res.json({ points: WAGE_STATS_STATIC, source: 'static-fallback', stale: true, count: WAGE_STATS_STATIC.length });
  }
  const points = rows.map((r) => ({ year: r.year, median: r.median }));
  res.json({ points, source: stale ? 'ssb-cache' : 'ssb-live', stale, count: points.length });
});

// Wage for one IT occupation (STYRK-08), private sector, full time, from SSB
// table 11418 via server/wageStats.js: the "Marked" marker on Avansert. Only
// codes from the OCCUPATIONS allowlist reach SSB. Same TTL, per-code cooldown
// and serve-stale shape as kvmpris; no static fallback, so an empty cache with
// a failed fetch is 200 { available: false } (no console error in the browser)
// and the card hides the marker. `cached=1` (the MCP server) reads the cache
// only and never calls SSB; nothing cached is also { available: false }.
const occupationWageLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, keyGenerator: DEMO_MODE ? ipKey : globalKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
const finitePositive = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

app.get('/api/wage-stats/occupation', occupationWageLimiter, async (req, res) => {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  if (!Object.prototype.hasOwnProperty.call(OCCUPATIONS, code)) {
    return res.status(400).json({ error: 'unknown occupation code' });
  }

  const cached = occupationWageGet.all(code);
  const latestAt = cached.reduce((max, r) => Math.max(max, Date.parse(r.fetchedAt) || 0), 0);
  const needsRefresh = cached.length === 0 || Date.now() - latestAt > CACHE_TTL_MS;
  const lastAttempt = occupationWageAttemptAt.get(code) || 0;
  const cacheOnly = req.query.cached === '1';

  let stale = false;
  if (needsRefresh && !cacheOnly && Date.now() - lastAttempt > SSB_ATTEMPT_COOLDOWN_MS) {
    occupationWageAttemptAt.set(code, Date.now());
    try {
      const points = await fetchOccupationWage(code);
      const now = new Date().toISOString();
      const tx = db.transaction((pts) => {
        for (const p of pts) occupationWageUpsert.run(code, p.year, p.median, p.p25, p.p75, now);
      });
      tx(points);
    } catch (err) {
      console.warn('[occupation-wage] SSB fetch failed for %s, serving cache (next attempt in %d min):', code, Math.round(SSB_ATTEMPT_COOLDOWN_MS / 60000), err.message);
      stale = true;
    }
  } else if (needsRefresh) {
    stale = true;
  }

  const latest = occupationWageGet.all(code).filter((r) => Number.isInteger(r.year) && finitePositive(r.median)).pop();
  if (!latest) {
    return res.json({ code, available: false });
  }
  res.json({
    code,
    available: true,
    label: OCCUPATIONS[code],
    year: latest.year,
    median: latest.median,
    ...(finitePositive(latest.p25) ? { p25: latest.p25 } : {}),
    ...(finitePositive(latest.p75) ? { p75: latest.p75 } : {}),
    measure: OCCUPATION_MEASURE,
    source: stale ? 'ssb-cache' : 'ssb-live',
    stale,
  });
});

// Public annual accounts for one org number, from Brønnøysund via
// server/brreg.js: the "Start med regnskapet" card on Avansert. The number is
// validated before anything else; only allowlisted fields come back. A 24 h
// cache per org number in SQLite, with the last attempt on the same row as the
// cooldown, so a failing Brreg is asked at most once per 15 min per number; a
// stale entry is served when Brreg fails. Nothing cached and Brreg down is
// 200 { available: false }. The org number names the user's employer: it is
// never logged. Behind the auth gate, refused in demo mode (server/demo.js).
const BRREG_TTL_MS = ONE_DAY_MS;
const BRREG_COOLDOWN_MS = 15 * 60 * 1000;
const BRREG_KEEP_MS = 30 * ONE_DAY_MS;
const brregLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, keyGenerator: globalKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
const parseCached = (body) => { try { return body ? JSON.parse(body) : null; } catch { return null; } };

app.get('/api/brreg/:orgnr', brregLimiter, async (req, res) => {
  const orgnr = typeof req.params.orgnr === 'string' ? req.params.orgnr : '';
  if (!isValidOrgnr(orgnr)) return res.status(400).json({ error: 'invalid organisation number' });
  res.set('Cache-Control', 'no-store');

  const now = Date.now();
  let row = brregGet.get(orgnr);
  const fresh = row?.body != null && now - row.fetchedAt < BRREG_TTL_MS;
  let stale = false;
  if (!fresh) {
    if (row && now - row.attemptAt < BRREG_COOLDOWN_MS) {
      stale = true;
    } else {
      // The attempt is stored before the fetch, so a second lookup of the same
      // number while this one runs is in its cooldown and may get
      // { available: false }. Accepted: one user, one card.
      brregAttempt.run(orgnr, now);
      try {
        const result = await fetchBrreg(orgnr);
        brregStore.run(JSON.stringify(result), Date.now(), orgnr);
      } catch (err) {
        // err.reason is a fixed word (timeout, status 503, …), never the number.
        console.warn('[brreg] lookup failed (%s), serving cache when there is one', String(err?.reason ?? 'error'));
        stale = true;
      }
      brregPrune.run(now - BRREG_KEEP_MS);
    }
    row = brregGet.get(orgnr);
  }

  const result = parseCached(row?.body);
  if (!result) return res.json({ available: false });
  if (!result.found) return res.status(404).json({ error: 'not found' });
  const base = { available: true, orgnr, entity: result.entity, fetchedAt: new Date(row.fetchedAt).toISOString(), stale };
  if (!result.accounts) return res.json({ ...base, noAccounts: true });
  res.json({ ...base, accounts: result.accounts });
});

// Latest prices for the holdings card, by ISIN (server/prices.js). One row per
// ISIN: the Yahoo ticker (looked up once) and the last price. A price is kept
// for an hour; when Yahoo fails, the last one is served. A demo instance never
// calls out and returns no prices.
const PRICE_TTL_MS = 60 * 60 * 1000;
const PRICE_COOLDOWN_MS = 15 * 60 * 1000;
const PRICE_KEEP_MS = 30 * ONE_DAY_MS;
const MAX_PRICE_ISINS = 50;
const pricesLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, keyGenerator: globalKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
const priceGet = db.prepare('SELECT symbol, price, currency, quote_at AS quoteAt, fetched_at AS fetchedAt, attempt_at AS attemptAt FROM price_cache WHERE isin = ?');
const priceAttempt = db.prepare(
  'INSERT INTO price_cache (isin, attempt_at) VALUES (?, ?) ON CONFLICT(isin) DO UPDATE SET attempt_at = excluded.attempt_at'
);
const priceSymbol = db.prepare('UPDATE price_cache SET symbol = ? WHERE isin = ?');
const priceStore = db.prepare('UPDATE price_cache SET price = ?, currency = ?, quote_at = ?, fetched_at = ? WHERE isin = ?');
const priceMiss = db.prepare('UPDATE price_cache SET fetched_at = ? WHERE isin = ?');
const pricePrune = db.prepare('DELETE FROM price_cache WHERE attempt_at < ?');

/** Refresh one ISIN when its price is old. Returns true when Yahoo failed. */
async function refreshPrice(isin, now) {
  const row = priceGet.get(isin);
  if (row?.fetchedAt != null && now - row.fetchedAt < PRICE_TTL_MS) return false;
  if (row && now - row.attemptAt < PRICE_COOLDOWN_MS) return true;
  priceAttempt.run(isin, now);
  try {
    let symbol = row?.symbol ?? null;
    if (!symbol) {
      symbol = await lookupSymbol(isin);
      if (!symbol) { priceMiss.run(now, isin); return false; }
      priceSymbol.run(symbol, isin);
    }
    const q = await fetchQuote(symbol);
    priceStore.run(q.price, q.currency, q.at, now, isin);
    return false;
  } catch (err) {
    // err.reason is a fixed word (timeout, status 503, …), never the ISIN.
    console.warn('[prices] fetch failed (%s), serving the last price when there is one', String(err?.reason ?? 'error'));
    return true;
  }
}

app.get('/api/prices', pricesLimiter, async (req, res) => {
  const raw = typeof req.query.isin === 'string' ? req.query.isin : '';
  const isins = [...new Set(raw.split(',').filter(Boolean))];
  if (isins.length === 0 || isins.length > MAX_PRICE_ISINS || !isins.every(isValidIsin)) {
    return res.status(400).json({ error: 'invalid isin list' });
  }
  res.set('Cache-Control', 'no-store');
  if (DEMO_MODE) return res.json({ prices: {}, stale: false, checkedAt: null });
  const now = Date.now();
  const failed = await Promise.all(isins.map((isin) => refreshPrice(isin, now)));
  pricePrune.run(now - PRICE_KEEP_MS);
  const prices = {};
  let checked = 0;
  for (const isin of isins) {
    const row = priceGet.get(isin);
    if (row?.price != null) prices[isin] = { price: row.price, currency: row.currency, at: row.quoteAt };
    if (row?.fetchedAt != null && row.fetchedAt > checked) checked = row.fetchedAt;
  }
  // checkedAt: when Yahoo last answered for any of these ISINs (null: never).
  res.json({ prices, stale: failed.some(Boolean), checkedAt: checked ? new Date(checked).toISOString() : null });
});

// ── Housing-market data (opt-in) ─────────────────────────────────
// Listings and sold comparables the user imports (usually via MCP). Store and
// validation in server/market.js. Always off on a demo instance.
const market = createMarketStore(db);
const marketEnabled = () => !DEMO_MODE && market.isEnabled();
app.use(makeMarketGate(marketEnabled));

app.get('/api/market/status', (_req, res) => {
  res.json({ ...market.status(), enabled: marketEnabled() });
});

// Turn the feature on or off. Turning it off with { wipe: true } also deletes
// every imported row.
app.post('/api/market/config', requireAppHeader, (req, res) => {
  const { enabled, wipe } = req.body || {};
  if (typeof enabled !== 'boolean' || (wipe !== undefined && typeof wipe !== 'boolean')) {
    return res.status(400).json({ error: 'expected { enabled: boolean, wipe?: boolean }' });
  }
  if (DEMO_MODE) return res.status(403).json({ error: 'not available in demo mode' });
  market.setEnabled(enabled);
  if (!enabled && wipe) market.wipe();
  res.json(market.status());
});

app.post('/api/market/listings', requireAppHeader, (req, res) => {
  const { listings, seenOn } = req.body || {};
  if (seenOn !== undefined && !isPastDay(seenOn)) return res.status(400).json({ error: 'seenOn must be YYYY-MM-DD, not in the future' });
  const parsed = parseBatch(listings, parseListing);
  if (parsed.errors) return res.status(400).json({ error: 'invalid listings', details: parsed.errors });
  const day = seenOn || new Date().toISOString().slice(0, 10);
  res.json({ ...market.importListings(parsed.rows, day), seenOn: day });
});

app.post('/api/market/sales', requireAppHeader, (req, res) => {
  const parsed = parseBatch((req.body || {}).sales, parseSale);
  if (parsed.errors) return res.status(400).json({ error: 'invalid sales', details: parsed.errors });
  res.json(market.importSales(parsed.rows));
});

app.get('/api/market/listings', (_req, res) => {
  res.json({ listings: market.listings() });
});

app.get('/api/market/sales', (req, res) => {
  const postnr = String(req.query.postnr || '');
  if (!/^\d{4}$/.test(postnr)) return res.status(400).json({ error: 'postnr must be 4 digits' });
  res.json({ sales: market.salesForPostnr(postnr) });
});

// ── Bank sync (Enable Banking) ───────────────────────────────────
// Drives the in-app link/re-link/sync flow. Engine in server/bank.js.

// Wrap a bank route so a thrown error becomes `status` + { error: message }
// instead of a repeated try/catch. Server faults (5xx) are logged; client
// faults (4xx) aren't. Routes with bespoke error handling — the callback
// redirect and sync's needsRelink 409 — keep their own try/catch.
function bankRoute(status, handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (err) {
      // Enable Banking's own answer stays in the server log (bank.js); the
      // message here is short and safe to show.
      if (status >= 500) console.error('[bank] %s failed:', req.path, err.message);
      res.status(status).json({ error: err.message });
    }
  };
}

const rowsOf = (blob) => (Array.isArray(blob.dailyTransactions) ? blob.dailyTransactions : []);
// With which older rows miss their account, when there are any, and which banks can be asked for them.
const bankStatus = () => {
  const content = readBlob()?.content ?? {};
  const olderRows = bank.backfillStatus(rowsOf(content), bank.linkedCardAccounts(content));
  return { ...bank.getStatus(), ...(olderRows.missing > 0 ? { olderRows } : {}) };
};
app.get('/api/bank/status', (_req, res) => {
  res.json(bankStatus());
});

// The connectable banks for the picker (proxied so the client never needs the key).
app.get('/api/bank/aspsps', bankRoute(500, async (_req, res) => {
  res.json({ aspsps: await bank.getAspsps() });
}));

// Disconnect one bank. Its already-imported rows stay in the ledger.
app.delete('/api/bank/connection/:id', bankRoute(400, (req, res) => {
  res.json({ ok: true, ...bank.removeConnection(String(req.params.id)), ...bankStatus() });
}));

// Upload the app's private key (write-only — never read back). Validates the
// PEM and verifies it against Enable Banking before storing it (chmod 600,
// encrypted at rest when EB_KEY_SECRET is set).
app.post('/api/bank/key', bankRoute(400, async (req, res) => {
  const pem = req.body && req.body.pem;
  if (typeof pem !== 'string' || !pem.includes('PRIVATE KEY')) {
    return res.status(400).json({ error: 'expected a PEM private key' });
  }
  const { verified, encrypted } = await bank.saveKey(pem);
  res.json({ ok: true, verified, encrypted, ...bankStatus() });
}));

// Set non-secret bank settings stored server-side: the redirect (callback)
// URL, the Enable Banking application ID and/or the daily auto-sync switch.
// Each is applied only when present in the body, so the client can save them
// independently. A changed auto-sync value restarts the schedule at once.
app.post('/api/bank/config', bankRoute(400, (req, res) => {
  const body = req.body || {};
  // Checked before anything is saved, so a bad value changes nothing.
  if (body.autoSyncDaily !== undefined && typeof body.autoSyncDaily !== 'boolean') {
    return res.status(400).json({ error: 'autoSyncDaily must be true or false' });
  }
  if (body.redirectUrl !== undefined) bank.setRedirect(String(body.redirectUrl || ''));
  if (body.appId !== undefined) bank.setAppId(String(body.appId || ''));
  if (body.autoSyncDaily !== undefined) {
    bank.setAutoSyncDaily(body.autoSyncDaily);
    applyBankSyncSchedule();
  }
  res.json({ ok: true, ...bankStatus() });
}));

// Start BankID for the chosen bank: returns the redirect url the client sends the browser to.
app.post('/api/bank/link', bankRoute(500, async (req, res) => {
  const aspsp = req.body && req.body.aspsp;
  const connectionId = req.body && req.body.connectionId;
  res.json(await bank.startLink(
    typeof aspsp === 'string' ? aspsp : undefined,
    typeof connectionId === 'string' ? connectionId : undefined,
  ));
}));

// BankID redirect lands here; exchange the code, save the session, bounce to Settings.
app.get('/api/bank/callback', async (req, res) => {
  try {
    const state = String(req.query.state || '');
    // Check the state first: an `error` that does not name the started link is not
    // the bank's answer (any web page can open the desktop app's headroom:// link).
    if (!bank.isPendingState(state)) throw new Error('state mismatch');
    if (req.query.error) throw new Error(String(req.query.error));
    await bank.finishLink(String(req.query.code || ''), state);
    res.redirect('/settings?bank=linked');
  } catch (err) {
    console.error('[bank] callback failed:', err.message);
    res.redirect(`/settings?bank=error&reason=${encodeURIComponent(err.message)}`);
  }
});

// The official NOK rate for each day a bank row in another currency needs, as
// '<currency>|<day>' to NOK for one unit: the rate of that day, or the latest one
// before it. A past day keeps its rate in the cache; today's can still change, so
// it is asked for again. When Norges Bank can't be reached, or has no such
// currency, the rate is missing and the row is held back (bank.mergeTransactions).
async function nokRatesFor(rows) {
  const rates = new Map();
  const missing = [];
  for (const { originalCurrency: currency, date } of rows) {
    const day = date.slice(0, 10);
    const key = `${currency}|${day}`;
    if (!currency || currency === 'XXX' || !isIsoDay(day) || rates.has(key)) continue;
    const cached = exchangeRateGet.get(currency, day);
    if (cached) rates.set(key, cached.rate);
    else missing.push({ key, currency, day });
  }
  if (missing.length === 0) return rates;
  const days = missing.map((m) => m.day).sort();
  try {
    const points = await fetchExchangeRates([...new Set(missing.map((m) => m.currency))].sort(), days[0], days[days.length - 1]);
    const now = new Date().toISOString();
    for (const { key, currency, day } of missing) {
      const rate = rateOn(points, currency, day);
      if (rate === null) continue;
      rates.set(key, rate);
      if (day < now.slice(0, 10)) exchangeRateUpsert.run(currency, day, rate, now);
    }
  } catch (err) {
    console.warn('[bank] exchange rates unavailable, rows without one are held back:', err.message);
  }
  return rates;
}

// Fetch new bank rows and merge them into the finance blob. Shared by the manual
// POST /api/bank/sync route and the optional scheduled sync (bankSync.js), so
// both take the same merge/record path. Records the outcome (success or failure)
// to the rolling sync log, then returns a summary or rethrows. A missing blob
// throws `.noBlob` (the app was never opened) and is not logged as a failure.
async function runBankSyncUnlocked() {
  try {
    const { rows, synced, accountTypes, linkedAccounts, windows } = await bank.fetchMappedTransactions();
    const mapped = bank.withNokAmounts(rows, await nokRatesFor(rows));
    const stored = readBlob();
    if (!stored) { const e = new Error('no finance data yet — open the app first'); e.noBlob = true; throw e; }
    const blob = stored.content;
    const priorJson = JSON.stringify(blob);
    const existing = Array.isArray(blob.dailyTransactions) ? blob.dailyTransactions : [];
    const before = existing.length;
    const existingIds = new Set(existing.map((tx) => tx.id));
    const deletedIds = Array.isArray(blob.deletedBankIds) ? blob.deletedBankIds : [];
    const tombstones = Array.isArray(blob.deletedBankTombstones) ? blob.deletedBankTombstones : [];
    // Rows stored before the account type was stamped get it from the account
    // list, so payments into loan accounts stop pairing as transfers.
    const held = [];
    const merged = bank.stampAccountTypes(
      bank.mergeTransactions(existing, mapped, deletedIds, tombstones, bank.connectionPrefixes(), linkedAccounts, held, windows), accountTypes,
    );
    // New rows to a merchant the user marked "always outlay" become outlays.
    blob.dailyTransactions = bank.applyOutlayRules(
      merged, new Set(merged.filter((tx) => !existingIds.has(tx.id)).map((tx) => tx.id)), blob.outlayRules, blob.transferRules,
    );
    // Bump rev so *other* open tabs see the change and refetch the freshly-synced
    // rows. The caller returns the new rev and the rev it was written on top of
    // (prevRev): the tab that triggered the sync adopts the new rev only when it
    // already holds prevRev, else it reloads the whole blob, so it can't save its
    // stale copy over a write it never saw.
    // Nothing new: keep the rev and skip the write, so idle syncs don't fill the
    // revision history and push real restore points out.
    const nextJson = JSON.stringify(blob);
    const rev = nextJson === priorJson
      ? stored.rev
      : writeBlob('headroom', nextJson, stored.rev, { source: 'bank-sync', label: null });
    const added = blob.dailyTransactions.length - before;
    const total = blob.dailyTransactions.length;
    // The rows genuinely new this sync (id not in the prior ledger), so the
    // Settings sync-history can list *what* was pulled in, not just how many.
    const items = blob.dailyTransactions.filter((tx) => !existingIds.has(tx.id));
    bank.recordSync({ ok: true, added, fetched: mapped.length, total, items, synced, held });
    return { added, fetched: mapped.length, total, held: held.length, dailyTransactions: blob.dailyTransactions, rev, prevRev: stored.rev };
  } catch (err) {
    // Log the failed attempt too, so a silent (cron or manual) failure is visible
    // in-app — except a missing blob, which just means the app isn't set up yet.
    if (!err.noBlob) { try { bank.recordSync({ ok: false, error: err.message }); } catch { /* store write best-effort */ } }
    throw err;
  }
}

// Single flight: a manual "Sync now" during a scheduled sync (or a double click)
// joins the running sync instead of starting a second one, so two syncs can't
// interleave their blob writes and session-store updates. A sync and a re-fetch of
// older rows wait for each other.
const bankQueue = oneAtATime();
const runBankSync = singleFlight(() => bankQueue(runBankSyncUnlocked));

// The re-fetch of older bank rows (bank.backfillRows): ask the banks that can have
// them for the history of the rows that miss their account, and fill it in. The data
// is read again after the fetch, so an edit made meanwhile is kept. All of it is one
// revision, so one undo takes it back. Nothing to fill in: no request, no write.
// The stored rows of a loan account also get its type, as a sync gives them: without
// it a payment to the loan would count as a transfer.
async function runBankBackfillUnlocked() {
  const start = readBlob();
  if (!start) { const e = new Error('no finance data yet — open the app first'); e.noBlob = true; throw e; }
  cardStateReader(start.content); // a server without the bundle stops here, before it asks a bank
  const history = await bank.fetchHistory(rowsOf(start.content), bank.linkedCardAccounts(start.content));
  const stored = readBlob();
  const blob = stored.content;
  const cardState = cardStateReader(blob);
  const cardAccounts = bank.linkedCardAccounts(blob);
  const loans = Object.fromEntries(Object.entries(history.accountTypes).filter(([, type]) => type === 'LOAN'));
  const { rows, filled, uncertain, held } = bank.backfillRows(bank.stampAccountTypes(rowsOf(blob), loans), history.rows, {
    deletedIds: Array.isArray(blob.deletedBankIds) ? blob.deletedBankIds : [],
    tombstones: Array.isArray(blob.deletedBankTombstones) ? blob.deletedBankTombstones : [],
    prefixes: bank.connectionPrefixes(),
    linkedAccounts: history.linkedAccounts,
    unanswered: history.unanswered,
    cardAccounts,
    cardState,
  });
  const dailyTransactions = filled.length === 0 ? rowsOf(blob) : rows;
  const rev = filled.length === 0
    ? stored.rev
    : writeBlob('headroom', JSON.stringify({ ...blob, dailyTransactions }), stored.rev, { source: 'bank-sync', label: null });
  bank.holdForCards(held, cardAccounts);
  const olderRows = bank.backfillStatus(dailyTransactions, cardAccounts);
  const now = new Map(olderRows.banks.map((b) => [b.id, b]));
  const banks = history.asked.map(({ id, ...b }) => ({ ...b, older: now.get(id)?.older ?? 0, retryAt: now.get(id)?.retryAt ?? null }));
  return { filled, uncertain, cards: held.length, banks, olderRows, dailyTransactions, rev, prevRev: stored.rev };
}
// What the linked cards of a blob say today with other bank rows, as one text to
// compare, or undefined when no card is linked.
function cardStateReader(content) {
  if (!Array.isArray(content.debts) || !content.debts.some((d) => d && d.revolving === true && d.bankAccount)) return undefined;
  const { linkedCardStates } = require(MONTHLY_WORK_BUNDLE);
  const today = new Date();
  const day = `${localMonthKey(today)}-${String(today.getDate()).padStart(2, '0')}`;
  return (txs) => JSON.stringify(linkedCardStates({ ...content, dailyTransactions: txs }, day));
}
const runBankBackfill = singleFlight(() => bankQueue(runBankBackfillUnlocked));

// The in-process bank-sync schedule (see bankSync.js). Created only when the
// server runs directly and not in demo mode (below); until then, and in tests
// that import the app, applying it is a no-op.
let bankSyncController = null;
function applyBankSyncSchedule() {
  if (!bankSyncController) return;
  const handle = bankSyncController.apply();
  console.log(handle ? `[bank] scheduled sync enabled → every ${handle.intervalHours}h` : '[bank] scheduled sync off');
}

// Run a bank job for a request and send its result with the rev it left.
const bankJobRoute = (name, job) => async (_req, res) => {
  try {
    const r = await job();
    res.set('X-Data-Rev', String(r.rev));
    res.json({ ok: true, ...r });
  } catch (err) {
    if (err.noBlob) return res.status(409).json({ error: err.message });
    if (err.needsRelink) return res.status(409).json({ error: err.message, needsRelink: true });
    console.error('[bank] %s failed:', name, err.message);
    res.status(500).json({ error: err.message });
  }
};
app.post('/api/bank/sync', requireAppHeader, bankJobRoute('sync', runBankSync));
app.post('/api/bank/backfill', requireAppHeader, bankJobRoute('backfill', runBankBackfill));

// The monthly work (mcp/monthlyWork.ts, bundled by `npm run build:server`) on
// the stored blob for this local month (see monthlyWorkJob.js), saved as one `auto` revision when it
// changed something. Synchronous from read to write, so no request can save in
// between. The bundle loads on first use, so a server without it still starts.
const MONTHLY_WORK_BUNDLE = path.join(__dirname, 'monthlyWork.bundle.js');
function runMonthlyWorkJob(month = localMonthKey()) {
  const { runMonthlyWork } = require(MONTHLY_WORK_BUNDLE);
  return runMonthlyWorkOnce({
    readBlob,
    writeBlob: (content, prevRev) => writeBlob('headroom', content, prevRev, { source: 'auto', label: null }),
    runMonthlyWork,
    month,
  });
}

// Import reminder pushes (see push.js). The rules come from the bundle
// (mcp/reminderPush.ts); it loads on first use, so a server without it starts.
const PUSH_BUNDLE = path.join(__dirname, 'reminderPush.bundle.js');
const pushService = createPushService({ db, readBlob, loadBundle: () => require(PUSH_BUNDLE) });
// A test push goes out to a third-party push service: a few per quarter hour is plenty.
const pushTestLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, keyGenerator: globalKey, standardHeaders: 'draft-7', legacyHeaders: false, validate: false });
mountPushRoutes(app, pushService, { requireAppHeader, testLimiter: pushTestLimiter });

const DIST = path.join(__dirname, 'dist');
if (fs.existsSync(DIST)) mountStatic(app, DIST);

// Last stop for any error a route did not answer itself. Express's default
// handler sends the stack trace (with absolute paths) to the client; this logs
// the full error here and sends only a short JSON error. Client faults keep
// their 4xx status (body-parser: invalid JSON 400, too large 413).
app.use((err, req, res, next) => {
  const status = Number(err.status || err.statusCode);
  const code = status >= 400 && status < 500 ? status : 500;
  if (code === 500) console.error('[http] %s %s failed:', req.method, req.path, err);
  // body-parser errors carry a `type`; their message can quote the body (a
  // password, financial data), so only the type is logged.
  else if (typeof err.type === 'string') console.warn('[http] %s %s → %d (%s)', req.method, req.path, code, err.type);
  else console.warn('[http] %s %s → %d: %s', req.method, req.path, code, err.message);
  if (res.headersSent) return next(err);
  res.status(code).json({ error: code === 500 ? 'internal server error' : (http.STATUS_CODES[code] || 'bad request').toLowerCase() });
});

// Start the listener + on-disk backups only when run directly (node index.js).
// When required (integration tests import the app for supertest), skip both so
// no port is bound and no backup timer/files are created.
if (require.main === module) {
  // The schedules are pointless on a demo instance — its volume is ephemeral
  // and holds no real data, and it has no bank credentials to sync with.
  // BACKUP_INTERVAL_HOURS=0 / BANK_SYNC_INTERVAL_HOURS=0 / MONTHLY_WORK_DAILY=0 have the same effect;
  // forcing them here means the demo can't be misconfigured into doing either.
  if (!DEMO_MODE) {
    // Rotating on-disk backups (see backup.js). BACKUP_INTERVAL_HOURS=0 disables it.
    const backupSchedule = startBackupSchedule(db, DATA_DIR, {
      intervalHours: parseCount(process.env.BACKUP_INTERVAL_HOURS, 24),
      keep: parseCount(process.env.BACKUP_KEEP, 7),
    });
    if (backupSchedule) console.log(`[backup] rotating snapshots enabled → ${backupSchedule.dir}`);

    // Optional in-process bank sync (see bankSync.js). The Settings switch
    // "sync every day" decides once set; before that BANK_SYNC_INTERVAL_HOURS
    // does (0, the default, is off). The manual "Sync now" button and any
    // external cron still work regardless.
    bankSyncController = createBankSyncController({
      envIntervalHours: parseCount(process.env.BANK_SYNC_INTERVAL_HOURS, 0),
      getAutoSyncDaily: bank.getAutoSyncDaily,
      runSync: runBankSync,
      lastSyncAgeMs: bank.lastSyncAgeMs,
      shouldRun: bank.hasSyncableConnection,
    });
    const bankSyncSchedule = bankSyncController.apply();
    if (bankSyncSchedule) console.log(`[bank] scheduled sync enabled → every ${bankSyncSchedule.intervalHours}h`);

    // The monthly work every morning (see monthlyWorkJob.js), so this month's
    // automatic transfers post even when nobody opens the app.
    // MONTHLY_WORK_DAILY=0 turns it off.
    if (process.env.MONTHLY_WORK_DAILY === '0') console.log('[monthly] morning run off (MONTHLY_WORK_DAILY=0)');
    else if (fs.existsSync(MONTHLY_WORK_BUNDLE)) startMonthlyWorkSchedule({ run: runMonthlyWorkJob });
    else console.warn('[monthly] monthlyWork.bundle.js is missing (run `npm run build:server`): the morning run is off');

    // Import reminder pushes, checked every minute (see push.js).
    if (fs.existsSync(PUSH_BUNDLE)) startPushSchedule(pushService);
    else console.warn('[push] reminderPush.bundle.js is missing (run `npm run build:server`): reminder pushes are off');
  }

  const PORT = process.env.PORT || 3001;
  // Optional bind address. The desktop build sets BIND_HOST=127.0.0.1 so the app
  // is never reachable from the LAN; unset (Docker, where compose maps the port
  // to loopback) keeps the previous all-interfaces bind. Deliberately not named
  // HOST — plenty of shells and platforms already export that.
  const BIND_HOST = process.env.BIND_HOST;
  app.listen(PORT, BIND_HOST, () => console.log(`API running on :${PORT}`));
}

module.exports = app;
module.exports.runMonthlyWorkJob = runMonthlyWorkJob;
