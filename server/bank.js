// Enable Banking (PSD2 AIS) engine — the single home for bank-sync logic, kept
// self-contained CommonJS so it ships in the Node-22 production image (see
// Dockerfile). Drives the in-app link/callback/sync/status flow from
// server/index.js. Pure mapping helpers are unit-tested (bank.test.ts).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { effectiveIntervalHours } = require('./bankSync');

const API_BASE = 'https://api.enablebanking.com';
// Required config: every install registers its own Enable Banking application
// (no shared code default — this repo is self-hosted by several people).
// Env wins; otherwise it's a UI setting stored in eb-config.json (see getAppId).
const ENV_APP_ID = process.env.EB_APP_ID || '';
const COUNTRY = process.env.EB_COUNTRY || 'NO';
const DAYS = Number(process.env.EB_DAYS || 90);
// How far before the last sync each later sync starts, to catch late-booked rows.
const RESYNC_OVERLAP_DAYS = 7;

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '../data');
const KEY_PATH = process.env.EB_KEY_PATH || path.join(DATA_DIR, 'eb-key.pem');
const SESSION_PATH = path.join(DATA_DIR, 'eb-session.json');
const PENDING_PATH = path.join(DATA_DIR, 'eb-pending.json');
const CONFIG_PATH = path.join(DATA_DIR, 'eb-config.json');
const MASTER_KEY_PATH = path.join(DATA_DIR, 'eb-master.key');
// A started BankID link counts as open this long. Settings then offers to finish
// it from a pasted callback address (an http-only install can't receive the
// bank's https redirect itself).
const PENDING_MAX_AGE_MS = 60 * 60 * 1000;

// Encryption secret for the stored key. If EB_KEY_SECRET is set (env / mounted
// secret), it's used — that lives OUTSIDE the data, so a leaked volume is safe.
// Otherwise the app generates and manages its own key so the PEM is always
// encrypted at rest (weaker: the managed key sits in the same volume, so it
// guards against the key file leaking in isolation, not a full-volume breach).
const ENV_KEY_SECRET = process.env.EB_KEY_SECRET || '';
// The bank redirects the browser here after BankID. Env wins; otherwise it's a
// UI setting stored in eb-config.json. Must be HTTPS and registered on the app.
const ENV_REDIRECT = process.env.EB_REDIRECT || '';

// Import not-yet-booked (PDNG) rows so very recent spending is visible before it
// books. Default on — safe because a booked row supersedes its pending twin via
// evictSupersededPending on every merge/save. Set EB_INCLUDE_PENDING=0/false/off
// to keep the old booked-only behaviour.
const INCLUDE_PENDING = !/^(0|false|no|off)$/i.test(process.env.EB_INCLUDE_PENDING || '');

const EB_ID_PREFIX = 'eb-';

// --- low-level API client ---------------------------------------------------

function signJwtWith(privateKey) {
  const appId = getAppId();
  if (!appId) throw new Error('Enable Banking application ID is not set — enter it in Settings (or set EB_APP_ID)');
  const b64 = (s) => Buffer.from(s).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ typ: 'JWT', alg: 'RS256', kid: appId }));
  const payload = b64(JSON.stringify({ iss: 'enablebanking.com', aud: 'api.enablebanking.com', iat: now, exp: now + 3600 }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${payload}`), privateKey);
  return `${header}.${payload}.${b64(sig)}`;
}

// --- at-rest key encryption (AES-256-GCM, scrypt-derived) -------------------

function encryptPem(pem, secret) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = crypto.scryptSync(secret, salt, 32);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([cipher.update(pem, 'utf8'), cipher.final()]);
  return JSON.stringify({
    v: 1, alg: 'aes-256-gcm',
    salt: salt.toString('base64'), iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'), ct: ct.toString('base64'),
  });
}

function decryptPem(envelope, secret) {
  const e = JSON.parse(envelope);
  const key = crypto.scryptSync(secret, Buffer.from(e.salt, 'base64'), 32);
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(e.iv, 'base64'));
  d.setAuthTag(Buffer.from(e.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(e.ct, 'base64')), d.final()]).toString('utf8');
}

function keyIsEncrypted() {
  if (!fs.existsSync(KEY_PATH)) return false;
  return !fs.readFileSync(KEY_PATH, 'utf8').trimStart().startsWith('-----BEGIN');
}

function keySecretSource() {
  return ENV_KEY_SECRET ? 'env' : 'managed';
}

// The secret used to encrypt the stored key. Env secret wins; otherwise an
// app-managed random key is created once (chmod 600) so encryption is always on.
function getKeySecret() {
  if (ENV_KEY_SECRET) return ENV_KEY_SECRET;
  if (!fs.existsSync(MASTER_KEY_PATH)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(MASTER_KEY_PATH, crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    fs.chmodSync(MASTER_KEY_PATH, 0o600);
  }
  return fs.readFileSync(MASTER_KEY_PATH, 'utf8');
}

// Load the PEM, transparently decrypting an encrypted envelope. A plaintext
// key (stored before at-rest encryption, or placed by hand) is re-encrypted in
// place on first read, so the plaintext branch is import-time tolerance rather
// than a persistent state. Best-effort: a read-only key file still works, it
// just stays plaintext.
function loadPem() {
  const raw = fs.readFileSync(KEY_PATH, 'utf8');
  if (raw.trimStart().startsWith('-----BEGIN')) {
    try {
      fs.writeFileSync(KEY_PATH, encryptPem(raw, getKeySecret()), { mode: 0o600 });
      fs.chmodSync(KEY_PATH, 0o600);
      console.log('[bank] re-encrypted plaintext key at rest');
    } catch (err) {
      console.warn(`[bank] could not re-encrypt plaintext key (${err.message}); continuing with it as-is`);
    }
    return raw;
  }
  return decryptPem(raw, getKeySecret());
}

function makeJwt() {
  if (!fs.existsSync(KEY_PATH)) {
    console.error('[bank] private key not found at %s', KEY_PATH);
    throw new Error('private key not found (upload it in Settings or set EB_KEY_PATH)');
  }
  return signJwtWith(loadPem());
}

function hasKey() {
  return fs.existsSync(KEY_PATH);
}

/**
 * Validate + store an uploaded PEM private key (chmod 600). Verifies the key is
 * accepted by Enable Banking before committing so a wrong key is rejected up
 * front. Throws on bad format or an EB rejection. Never reads the key back out.
 */
async function saveKey(pem) {
  // 1. Format check — throws on anything that isn't a private key.
  crypto.createPrivateKey(pem);
  // 2. Verify against Enable Banking (best-effort: a network failure still
  //    stores, but an explicit auth rejection does not).
  let verified = false;
  try {
    const res = await fetch(`${API_BASE}/aspsps?country=${COUNTRY}`, {
      headers: { Authorization: `Bearer ${signJwtWith(pem)}` },
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('key rejected by Enable Banking (wrong key or application id)');
    }
    verified = res.ok;
  } catch (err) {
    if (/rejected by Enable Banking/.test(err.message)) throw err;
    /* network error — store unverified */
  }
  // 3. Store owner-only, always encrypted at rest.
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(KEY_PATH, encryptPem(pem, getKeySecret()), { mode: 0o600 });
  fs.chmodSync(KEY_PATH, 0o600); // enforce regardless of umask
  return { verified, encrypted: true, keySecretSource: keySecretSource() };
}

async function api(method, apiPath, body) {
  const res = await fetch(`${API_BASE}${apiPath}`, {
    method,
    headers: { Authorization: `Bearer ${makeJwt()}`, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    // The answer body can echo request details: keep it in the server log only.
    // The thrown message reaches the client (API errors, sync log, account notes).
    console.error('[bank] Enable Banking %s %s -> %d: %s', method, apiPath, res.status, text);
    const err = new Error(`Enable Banking request failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function listAspsps() {
  const { aspsps = [] } = await api('GET', `/aspsps?country=${COUNTRY}`);
  return aspsps;
}

// Resolve a bank by exact name (from the picker). A name is required — there is
// no default bank; re-linking a legacy connection with an unknown aspsp goes
// through the picker (the client passes its connectionId, see startLink).
async function resolveAspsp(name) {
  if (!name) throw new Error('bank name required');
  const aspsps = await listAspsps();
  const found = aspsps.find((a) => a.name === name);
  if (!found) throw new Error(`ASPSP not found: ${name}`);
  return found.name;
}

// The connectable banks, trimmed to what the picker needs.
async function getAspsps() {
  const aspsps = await listAspsps();
  return aspsps.map((a) => ({ name: a.name, country: a.country, logo: a.logo || null }));
}

// `strategy` 'longest' (Enable Banking): start at the oldest row the bank still
// serves, not before `dateFrom`, in place of an error for a day it no longer has.
async function fetchTransactions(accountUid, dateFrom, strategy) {
  const all = [];
  let cont = null;
  do {
    const q = new URLSearchParams({ date_from: dateFrom, ...(strategy ? { strategy } : {}) });
    if (cont) q.set('continuation_key', cont);
    const page = await api('GET', `/accounts/${accountUid}/transactions?${q}`);
    all.push(...(page.transactions || []));
    cont = page.continuation_key || null;
  } while (cont);
  return all;
}

// --- session / pending-state persistence ------------------------------------

function readJson(p) {
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
}

// Atomic write (tmp + rename): a crash mid-write must never leave a truncated
// store — losing eb-session.json loses every bank connection.
function writeJsonAtomic(p, data) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, p);
}

function writeStore(store) {
  writeJsonAtomic(SESSION_PATH, store);
}

// Read the session store, migrating the legacy single-session shape
// ({ session_id, accounts, ... }) into the multi-connection shape
// ({ connections: [...] }). The migrated connection keeps the bare `eb-` id
// prefix so already-imported rows still match on the next sync (no duplicates).
// The migration is written back to disk immediately, so it runs once instead of
// on every read; a migrated connection may still have `aspsp: null` (the legacy
// store didn't record the bank) until the user re-links it via the picker.
function readStore() {
  const raw = readJson(SESSION_PATH);
  if (!raw) return { connections: [] };
  if (Array.isArray(raw.connections)) return raw;
  if (raw.session_id) {
    const migrated = {
      connections: [
        {
          id: raw.id || 'legacy',
          aspsp: raw.aspsp || null,
          idPrefix: EB_ID_PREFIX,
          session_id: raw.session_id,
          valid_until: raw.valid_until,
          linked_at: raw.linked_at,
          last_sync: raw.last_sync || null,
          needs_relink: Boolean(raw.needs_relink),
          relink_reason: raw.relink_reason,
          accounts: raw.accounts || [],
        },
      ],
    };
    writeStore(migrated);
    console.log('[bank] migrated legacy single-session store to connections[]');
    return migrated;
  }
  return { connections: [] };
}

// Stable per-account key stamped onto every imported transaction, so the client
// can badge and (later) filter by account even across banks with colliding
// account names. `key_uid` is the uid the account had when first linked: the
// ASPSP issues new account uids on a re-link, and keying on the current uid
// would split one real account into two (and orphan its custom name).
function accountKey(connection, acc) {
  return `${connection.id.slice(0, 8)}:${acc.key_uid || acc.uid}`;
}

/**
 * Carry each account's key forward when a connection's account list is replaced
 * (re-link, or the account-list refresh): an account matching a previous one by
 * IBAN, or failing that by uid, keeps that account's key uid. New accounts key
 * on their own uid. Pure.
 */
function carryAccountKeys(prevAccounts, nextAccounts) {
  const prev = Array.isArray(prevAccounts) ? prevAccounts : [];
  return nextAccounts.map((a) => {
    const match = (a.iban && prev.find((p) => p.iban && p.iban === a.iban)) || prev.find((p) => p.uid === a.uid);
    const keyUid = match ? match.key_uid || match.uid : null;
    return keyUid && keyUid !== a.uid ? { ...a, key_uid: keyUid } : a;
  });
}

// Every account a connection has had, the current ones first, with what
// carryAccountKeys needs. A link can share fewer accounts than before, or none;
// the ones left out keep their key here for the link that shares them again.
function knownAccounts(connection) {
  const { accounts, known_accounts: before } = connection || {};
  const byKey = new Map();
  for (const a of [...(accounts || []), ...(before || [])]) {
    const key = a.key_uid || a.uid;
    if (!byKey.has(key)) byKey.set(key, { uid: a.uid, key_uid: a.key_uid, iban: a.iban });
  }
  return [...byKey.values()];
}

// --- redirect URL + app id: env wins, else a UI setting in eb-config.json ---

function getRedirect() {
  return ENV_REDIRECT || (readJson(CONFIG_PATH) || {}).redirectUrl || '';
}

function setRedirect(url) {
  if (!/^https:\/\/.+/.test(url)) throw new Error('redirect URL must be https://');
  const cfg = readJson(CONFIG_PATH) || {};
  cfg.redirectUrl = url;
  writeJsonAtomic(CONFIG_PATH, cfg);
}

// The Enable Banking application ID (a public identifier, not a secret — it
// rides in the JWT header as `kid`).
function getAppId() {
  return ENV_APP_ID || (readJson(CONFIG_PATH) || {}).appId || '';
}

function setAppId(id) {
  const v = String(id).trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) {
    throw new Error('application ID must be a UUID (from the Enable Banking control panel)');
  }
  const cfg = readJson(CONFIG_PATH) || {};
  cfg.appId = v;
  writeJsonAtomic(CONFIG_PATH, cfg);
}

// Daily auto-sync, a UI setting. `null` when it was never set, so the caller
// can fall back to BANK_SYNC_INTERVAL_HOURS (see bankSync.js).
function getAutoSyncDaily() {
  const v = (readJson(CONFIG_PATH) || {}).autoSyncDaily;
  return typeof v === 'boolean' ? v : null;
}

// Whether any connected bank has a consent that has not expired. The scheduled
// sync skips its tick without one, so a schedule left on after the last bank was
// removed, or with every consent expired, makes no bank call and logs no failure
// on each tick or cold start. A connection flagged needs_relink but still valid
// is not skipped: the flag is also set by a passing 401/403, and only a later
// successful fetch clears it, the same as "Sync now" (which checks only
// sessionValid).
function hasSyncableConnection() {
  return readStore().connections.some((c) => sessionValid(c));
}

function setAutoSyncDaily(on) {
  if (typeof on !== 'boolean') throw new Error('autoSyncDaily must be true or false');
  const cfg = readJson(CONFIG_PATH) || {};
  cfg.autoSyncDaily = on;
  writeJsonAtomic(CONFIG_PATH, cfg);
}

function sessionValid(session, now = Date.now()) {
  if (!session || !session.session_id || !session.valid_until) return false;
  const expiry = new Date(session.valid_until).getTime();
  if (!Number.isFinite(expiry)) return false;
  return expiry - now > 60 * 60 * 1000; // 1h margin
}

// --- pure mapping (unit-tested) ---------------------------------------------

// The counterparty (merchant) name, when the feed carries one. Kept separate
// from the description fallback chain so the client categorizer has a clean
// merchant signal to match on.
function pickMerchant(tx) {
  const party = tx.credit_debit_indicator === 'DBIT' ? tx.creditor && tx.creditor.name : tx.debtor && tx.debtor.name;
  return party || undefined;
}

// The counterparty's account number (IBAN, or BBAN / other identification),
// when the feed carries one, whitespace stripped. Lets the client spot a move to
// or from one of the user's own accounts (src/lib/transfers.ts).
function pickCounterpartyAccount(tx, kind) {
  const acct = kind === 'expense' ? tx.creditor_account : tx.debtor_account;
  if (!acct) return undefined;
  const id = acct.iban || acct.bban || (acct.other && acct.other.identification);
  const clean = typeof id === 'string' ? id.replace(/\s+/g, '') : '';
  return clean || undefined;
}

function pickDescription(tx) {
  const party = pickMerchant(tx);
  if (party) return party;
  const remittance = (tx.remittance_information || []).filter(Boolean).join(' ').trim();
  if (remittance) return remittance;
  if (tx.bank_transaction_code && tx.bank_transaction_code.description) return tx.bank_transaction_code.description;
  return 'Unknown';
}

function pickDate(tx) {
  return tx.booking_date || tx.value_date || tx.transaction_date || '';
}

function stableId(tx, prefix) {
  if (tx.entry_reference) return `${prefix}${tx.entry_reference}`;
  const key = [pickDate(tx), tx.credit_debit_indicator, (tx.transaction_amount && tx.transaction_amount.amount) || '', pickDescription(tx).slice(0, 24)].join('|');
  return `${prefix}${key}`;
}

// The currency of a row: its own, else its account's (some banks leave it out).
// 'XXX' (ISO 4217 for no currency) when the bank names one that can't be read,
// so the row is held back instead of counted as kroner.
function pickCurrency(tx, accountCurrency) {
  const read = (c) => (typeof c === 'string' ? c.trim().toUpperCase() : '');
  const known = (c) => /^[A-Z]{3}$/.test(c) && c !== 'XXX';
  const own = read(tx.transaction_amount.currency);
  if (known(own)) return own;
  const account = read(accountCurrency);
  if (known(account)) return account;
  return own ? 'XXX' : 'NOK';
}

// What the bank itself says a row in `currency` is in kroner. `certain`: it gives
// the kroner amount (the payment was made in NOK). A bare rate is less sure: the
// feed names only one of its two currencies, and some banks quote per 100 units,
// so withNokAmounts checks it against the official rate.
function pickBankNok(tx, amount, currency) {
  const fx = tx.exchange_rate;
  if (!fx || typeof fx !== 'object') return {};
  const positive = (v) => { const n = Math.abs(Number(v)); return Number.isFinite(n) && n > 0 ? n : null; };
  const instructed = fx.instructed_amount;
  if (instructed && instructed.currency) {
    const nok = instructed.currency === 'NOK' ? positive(instructed.amount) : null;
    return nok ? { bank: nok, certain: true } : {};
  }
  const rate = positive(fx.exchange_rate);
  if (rate && fx.unit_currency === currency) return { bank: amount * rate, inverse: amount / rate };
  if (rate && fx.unit_currency === 'NOK') return { bank: amount / rate, inverse: amount * rate };
  return {};
}

// The amount the payment was made in, when that is another currency than the
// row's: a card payment is often pending in it and booked in the account's.
function pickInstructed(tx, currency) {
  const paid = tx.exchange_rate && tx.exchange_rate.instructed_amount;
  const amount = Math.abs(Number(paid && paid.amount));
  if (!(amount > 0) || !/^[A-Z]{3}$/.test(paid.currency) || paid.currency === currency) return {};
  return { instructed: { amount, currency: paid.currency } };
}

// How far the bank's own kroner amount may be from the official rate (card
// markup, a rate from another day) before it is read as something else.
const BANK_RATE_TOLERANCE = 1.25;
// No payment is this large: above it, the bank's figure or the rate is broken.
const MAX_NOK = 1e12;

/**
 * Give each row in another currency its kroner amount (`fx.nok`), from the bank's
 * own figure when it has a believable one, else from the official rate of the
 * row's day (`rates`: '<currency>|<day>' to NOK for one unit). A row with neither
 * gets none, and mergeTransactions holds it back. Pure.
 */
function withNokAmounts(rows, rates) {
  return rows.map((t) => {
    if (!t.originalCurrency) return t;
    const { bank, inverse, certain } = t.fx || {};
    const rate = rates.get(`${t.originalCurrency}|${t.date.slice(0, 10)}`);
    const official = rate > 0 ? t.originalAmount * rate : undefined;
    const near = (v) => v <= official * BANK_RATE_TOLERANCE && v >= official / BANK_RATE_TOLERANCE;
    // For a currency close to one krone, a rate read the wrong way round passes
    // too. Then nothing says which way is right.
    const believable = bank !== undefined && (official === undefined ? certain : near(bank) && !near(inverse));
    const nok = Math.round((believable ? bank : official) * 100) / 100;
    // A payment of nothing, or of more than there is, comes from a broken figure.
    const usable = nok <= MAX_NOK && (nok > 0 || t.originalAmount === 0);
    return { ...t, fx: usable ? { nok } : {} };
  });
}

function mapEBTransaction(tx, opts = {}) {
  const prefix = opts.idPrefix || EB_ID_PREFIX;
  const raw = tx.transaction_amount && tx.transaction_amount.amount;
  const parsed = Number(raw);
  // Number('') is 0, not NaN — reject blanks so an empty amount can't slip
  // through as a 0 kr transaction.
  if (raw == null || String(raw).trim() === '' || !Number.isFinite(parsed)) {
    throw new Error(`unparseable amount: ${raw}`);
  }
  // A row with no date at all would store as date:'' — invisible to every
  // 'YYYY-MM' month filter and so undeletable in the UI. Reject it like a bad
  // amount; mapEBTransactions skips it rather than let it poison the ledger.
  const date = pickDate(tx);
  if (!date) throw new Error('transaction has no usable date');
  const merchant = pickMerchant(tx);
  const mcc = tx.merchant_category_code != null ? String(tx.merchant_category_code) : undefined;
  // Direction: honour the explicit indicator; if a feed omits it, fall back to
  // the amount sign (statement convention: inflow positive, outflow negative),
  // so a refund with no indicator counts as income, not a positive expense.
  const indicator = tx.credit_debit_indicator;
  const kind = indicator === 'CRDT' ? 'income'
    : indicator === 'DBIT' ? 'expense'
      : (parsed < 0 ? 'expense' : 'income');
  const counterpartyAccountNumber = pickCounterpartyAccount(tx, kind);
  const currency = pickCurrency(tx, opts.currency);
  return {
    id: stableId(tx, prefix),
    date,
    description: pickDescription(tx),
    amount: Math.abs(parsed),
    kind,
    // In another currency, `amount` is the bank's figure only until
    // mergeTransactions puts the kroner in. `fx` is sync-only.
    ...(currency === 'NOK' ? {} : {
      originalAmount: Math.abs(parsed), originalCurrency: currency, fx: pickBankNok(tx, Math.abs(parsed), currency),
    }),
    // Sync-only too: finds the pending row of a payment that books in another currency.
    ...pickInstructed(tx, currency),
    // Richer bank-feed fields the client categorizer consumes. Categorization
    // itself is client-side; the server never assigns a category.
    ...(merchant ? { merchant } : {}),
    ...(mcc ? { mcc } : {}),
    // Which account/bank this row came from, for the per-account badge. Display
    // only — never touches the money math.
    ...(opts.account ? { account: opts.account } : {}),
    ...(opts.bank ? { bank: opts.bank } : {}),
    ...(opts.accountName ? { accountName: opts.accountName } : {}),
    // Account numbers (this account's, and the other party's) so the client can
    // net out moves between the user's own accounts. Absent when unknown.
    ...(opts.accountNumber ? { accountNumber: opts.accountNumber } : {}),
    ...(counterpartyAccountNumber ? { counterpartyAccountNumber } : {}),
    // The account's ISO 20022 type (CACC, SVGS, LOAN, CARD, ...), when known, so
    // the client keeps payments into loan accounts out of transfer pairing.
    ...(opts.accountType ? { accountType: opts.accountType } : {}),
    // Provisional until the bank books it (only present when includePending let
    // this row through). A booked twin later evicts it — see evictSupersededPending.
    ...(tx.status && tx.status !== 'BOOK' ? { pending: true } : {}),
    // A cancelled or rejected payment moved no money. Sync-only marker:
    // mergeTransactions drops the row, and the pending row stored under its id.
    ...(tx.status === 'CNCL' || tx.status === 'RJCT' ? { cancelled: true } : {}),
  };
}

function mapEBTransactions(txs, opts = {}) {
  const out = [];
  // Rows without an entry_reference fall back to a date|amount|description id
  // (stableId), so two genuinely distinct same-day purchases of the same amount
  // at the same merchant would collide and merge into one row. Suffix repeat
  // occurrences within the batch; the first keeps the unsuffixed id so it still
  // matches what earlier syncs stored.
  const fallbackSeen = new Map();
  // Cancelled rows are numbered after the live ones, so they never take a live row's id.
  const dead = (tx) => tx.status === 'CNCL' || tx.status === 'RJCT';
  for (const tx of [...txs.filter((t) => !dead(t)), ...txs.filter(dead)]) {
    if (!opts.includePending && tx.status !== 'BOOK') continue;
    try {
      const row = mapEBTransaction(tx, opts);
      if (!tx.entry_reference) {
        const n = (fallbackSeen.get(row.id) || 0) + 1;
        fallbackSeen.set(row.id, n);
        if (n > 1) row.id = `${row.id}#${n}`;
      }
      out.push(row);
    } catch {
      /* skip malformed row rather than let NaN leak into the ledger */
    }
  }
  return out;
}

// Drop legacy bare-id rows (eb-<ref>) that now have a connection-prefixed twin
// (eb-<conn8>-<ref>) with the same entry_reference — the duplication left behind
// when a connection went from bare to prefixed. Two *different* prefixed
// connections may reuse a ref, so we never merge across prefixes; only a bare row
// with a prefixed twin is removed. A manual category on the dropped row is
// rescued onto its survivor.
//
// The two rows must also agree on amount and direction: another bank can
// reuse the reference for a payment of its own.
//
// TWIN: `dedupeBankTransactions` in src/lib/bankDedup.ts (TS/ESM) is a
// byte-equivalent copy of this logic, including the regexes below. This CJS
// server can't import from src/, so the two are hand-maintained and MUST stay
// identical — change both or neither.
//
// A legacy bare ref can itself start with 8 hex chars + '-', so the id text alone
// can't tell `eb-<conn8>-<ref>` from `eb-<ref>`. The 8-hex segment counts as a
// connection prefix only when a known connection has it: one named in
// `connectionPrefixes` (see connectionPrefixes() below), or one seen in a row's
// account key (`<conn8>:<uid>`, stamped on every row a prefixed connection
// imports). Otherwise the id is bare.
// The survivor keeps a segment of its own; it takes the dropped twin's segment
// when it has none, and the twin's refunded mark when both are open outlays.
// The twin's opt-out (the user set it back from outlay) wins over an open
// outlay a rule set on the survivor.
// It also takes over which pending row the twin replaced (`replacedPending`).
// TWIN: `withSegmentMark` in src/lib/bankDedup.ts.
function withSegmentMark(row, mark) {
  let out = row;
  if (mark.outlayOptOut && !out.outlayOptOut) {
    if (out.segment === 'outlay' && !out.outlayRefund) {
      const { segment: _s, ...rest } = out;
      out = rest;
    }
    out = { ...out, outlayOptOut: true };
  }
  if (mark.segment && !out.segment) out = { ...out, segment: mark.segment };
  if (mark.outlayRefund && !out.outlayRefund && out.segment === 'outlay' && mark.segment === 'outlay') {
    out = { ...out, outlayRefund: mark.outlayRefund };
  }
  if (mark.replacedPending !== undefined && !out.replacedPending) out = { ...out, replacedPending: mark.replacedPending };
  return out;
}

// One form for the spellings of an account number: no spaces, dots or dashes, and
// a Norwegian IBAN as the 11-digit number in it.
// TWIN: `normalizeAccountNumber` in src/lib/transfers.ts, keep the two equal.
function normalizeAccountNumber(raw) {
  if (typeof raw !== 'string') return '';
  const s = raw.replace(/[\s.-]/g, '').toUpperCase();
  const no = /^NO\d{2}(\d{11})$/.exec(s);
  return no ? no[1] : s;
}

// The amount as the bank sent it. The kroner amount of a row in another currency
// depends on the rate it got, so rows are always matched on this one.
// TWIN: `bankAmount` and `sameMoney` in src/lib/bankDedup.ts, keep them equal.
function bankAmount(t) {
  return t.originalCurrency ? t.originalAmount : t.amount;
}

// Whether `next` can be a later version of the row `prev`. A `prev` with no
// currency can be in kroner, or from before the currency was stored.
function sameMoney(prev, next) {
  return Math.abs(bankAmount(prev) - bankAmount(next)) < 0.005
    && (!prev.originalCurrency || prev.originalCurrency === next.originalCurrency);
}

function dropStaleBareTwins(txs, connectionPrefixes = []) {
  const PREFIXED = /^eb-([0-9a-f]{8})-(.+)$/i;
  const BARE = /^eb-(.+)$/i;
  const CONNECTION_PREFIX = /^eb-([0-9a-f]{8})-$/i;
  const ACCOUNT_CONNECTION = /^([0-9a-f]{8}):/i;
  const known = new Set();
  for (const p of connectionPrefixes) {
    const m = typeof p === 'string' ? CONNECTION_PREFIX.exec(p) : null;
    if (m) known.add(m[1].toLowerCase());
  }
  for (const t of txs) {
    const m = typeof t.account === 'string' ? ACCOUNT_CONNECTION.exec(t.account) : null;
    if (m) known.add(m[1].toLowerCase());
  }
  const prefixedRef = (id) => {
    const m = typeof id === 'string' ? PREFIXED.exec(id) : null;
    return m && known.has(m[1].toLowerCase()) ? m[2] : null;
  };
  const bareRef = (id) => {
    const m = typeof id === 'string' ? BARE.exec(id) : null;
    return m && prefixedRef(id) == null ? m[1] : null;
  };
  // An id can end in the digits of its account (separateAccountIds in server/bank.js).
  const twinKey = (ref, t) => JSON.stringify([ref.replace(/--\d{10}$/, ''), t.kind || 'expense', Math.round(bankAmount(t) * 100)]);
  const prefixed = new Map();
  for (const t of txs) {
    const ref = prefixedRef(t.id);
    if (ref != null) prefixed.set(twinKey(ref, t), [...(prefixed.get(twinKey(ref, t)) || []), t]);
  }
  const taken = new Set();
  const rescue = new Map();
  const segmentRescue = new Map();
  const out = [];
  for (const t of txs) {
    const ref = bareRef(t.id);
    const n = normalizeAccountNumber(t.accountNumber);
    const numberOf = (p) => normalizeAccountNumber(p.accountNumber);
    // The prefixed row with its account number, else one where a number is
    // missing. One that has replaced no bare row yet comes first, for the marks.
    const fits = ref == null ? [] : (prefixed.get(twinKey(ref, t)) || []).filter((p) => !n || !numberOf(p) || numberOf(p) === n);
    const open = fits.filter((p) => !taken.has(p.id));
    const twin = open.find((p) => n && numberOf(p) === n) || open[0] || fits[0];
    if (twin) {
      taken.add(twin.id);
      if (t.categorySource === 'manual' && t.category != null) rescue.set(twin.id, { category: t.category, categorySource: t.categorySource });
      if (t.segment || t.outlayOptOut || t.replacedPending !== undefined) segmentRescue.set(twin.id, { segment: t.segment, outlayRefund: t.outlayRefund, outlayOptOut: t.outlayOptOut, replacedPending: t.replacedPending });
      continue;
    }
    out.push(t);
  }
  if (rescue.size === 0 && segmentRescue.size === 0) return out;
  return out.map((t) => {
    const resc = rescue.get(t.id);
    const s = segmentRescue.get(t.id);
    let row = resc && t.categorySource !== 'manual' ? { ...t, ...resc } : t;
    if (s) row = withSegmentMark(row, s);
    return row;
  });
}

// The idPrefix of every live and removed connection, for dropStaleBareTwins. The
// legacy bare 'eb-' prefix doesn't have the connection-prefix shape and is ignored.
function connectionPrefixes() {
  const store = readStore();
  return [...store.connections, ...(store.removed || [])].map((c) => c.idPrefix);
}

// A pending row and its later BOOKED version can coexist with different ids: a
// pending row often lacks an entry_reference (so it takes the date|amount|desc
// fallback id) or dates off value_date, while the booked one dates off
// booking_date and may gain a reference. Once the booked twin arrives, drop the
// pending row it superseded so the ledger doesn't double-count. Match is
// conservative — same account, same |amount|, same direction, booking within a
// few days — and a manual category or segment on the dropped pending row is rescued onto
// the booked survivor. Amount drift (tips, forex) isn't matched: a rare pending
// row then lingers until manually removed, which is safer than fuzzy matching in
// a money app.
//
// One booked row replaces one pending row, and says which in `replacedPending`, so
// a later equal payment (the same bus ticket the next day) stays visible:
//   1. a pending row a booked row already replaced, sent again, goes again;
//   2. a booked row with no `replacedPending` takes one: with the same text if
//      there is one, the oldest first. The empty string means that it was stored
//      with no pending row to replace; rows from before the field have none;
//   3. a pending row whose equal booked rows are all taken is kept for as long as
//      its own booking can still come, then dropped. It never booked, or it was a
//      second copy, and must not count for ever. Its marks go nowhere.
//
// TWIN: `evictSupersededPending` in src/lib/bankDedup.ts (TS/ESM) is a
// byte-equivalent copy — the server can't import from src/, so change both or
// neither.
const PENDING_SUPERSEDE_DAYS = 6;

// Whether `b` can be the booking of `p`, the amount aside.
function canBook(p, b) {
  return (b.account || '') === (p.account || '')
    && (b.kind || 'expense') === (p.kind || 'expense')
    && Math.abs((Date.parse(b.date) - Date.parse(p.date)) / 864e5) <= PENDING_SUPERSEDE_DAYS;
}

function evictSupersededPending(txs, now = Date.now()) {
  const pendings = txs.filter((t) => t.pending);
  if (pendings.length === 0) return txs;
  const booked = txs.filter((t) => !t.pending);
  const byDate = (x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
  const sameText = (p, b) => p.description === b.description || (!!p.merchant && p.merchant === b.merchant);
  const taken = new Set(booked.filter((b) => b.replacedPending !== undefined).map((b) => b.id));
  const dropped = new Set();
  const rescue = new Map();
  const segmentRescue = new Map();
  const replace = (p, b) => {
    taken.add(b.id);
    dropped.add(p.id);
    if (p.categorySource === 'manual' && p.category != null) rescue.set(b.id, { category: p.category, categorySource: p.categorySource });
    segmentRescue.set(b.id, { segment: p.segment, outlayRefund: p.outlayRefund, outlayOptOut: p.outlayOptOut, replacedPending: p.id });
  };
  const waiting = [];
  for (const p of [...pendings].sort(byDate)) {
    const near = booked.filter((b) => canBook(p, b));
    const equal = near.filter((b) => sameMoney(p, b)).sort(byDate);
    // A booking in another currency has another amount: there the id is enough.
    const again = near.find((b) => b.replacedPending === p.id
      && (sameMoney(p, b) || (p.originalCurrency || 'NOK') !== (b.originalCurrency || 'NOK')));
    if (again) replace(p, again);
    else if (equal.length) waiting.push([p, equal]);
  }
  for (const fits of [sameText, () => true]) {
    for (const [p, equal] of waiting) {
      if (dropped.has(p.id)) continue;
      const free = equal.filter((b) => !taken.has(b.id) && fits(p, b));
      const match = free.find((b) => b.date >= p.date) || free[free.length - 1];
      if (match) replace(p, match);
    }
  }
  // Its booking can be dated the last day of the window and come with a sync the day after.
  for (const [p] of waiting) if ((now - Date.parse(p.date)) / 864e5 >= PENDING_SUPERSEDE_DAYS + 2) dropped.add(p.id);
  if (dropped.size === 0) return txs;
  return txs
    .filter((t) => !dropped.has(t.id))
    .map((t) => {
      const r = rescue.get(t.id);
      const s = segmentRescue.get(t.id);
      let row = r && t.categorySource !== 'manual' ? { ...t, ...r } : t;
      if (s) row = withSegmentMark(row, s);
      return row;
    });
}

// A bank can send one booked transaction under two reference formats on two
// syncs: Handelsbanken first sent a numeric ref (`2026-03-02-0`) with a short
// text, and the next day the same transaction under an `enc!!` ref with the full
// text and the other party's account. The bank uses both formats for different
// rows in the same months too, so this is not only a re-link effect, and
// dropRelinkFormatTwins (re-link window only, same text) misses it. Group the
// non-pending rows of a connection-prefixed id (`eb-<conn8>-<ref>`, conn8 from
// the row's account key) by account, date, direction and amount in øre. A group
// of exactly two rows, one with a numeric ref and one with a tagged ref, is one
// transaction when the texts differ and the numeric row has no counterparty
// account other than the tagged row's: drop the numeric row and keep the tagged
// one, which carries more. A group with as many numeric as tagged rows (several
// payments of one amount on one day) drops its numeric rows too, unless one of
// them has an account or a mark set by hand. Any other group is left alone, so two genuine
// identical rows in one format are never merged, and the result is the same on
// every run (the numeric row may come back on a later sync; it is dropped
// again). A same-text pair is the re-link case: dropRelinkFormatTwins matches it
// inside the re-link window and keeps it as two rows outside it, so a stored row
// that already absorbed one re-sent twin never absorbs a second here. A manual
// category or segment on the dropped row is rescued onto the survivor. The
// tagged row's text can also name the day it was paid ("Betalt: 04.03.26"), one
// to five days before it booked, with the numeric row of the same payment on
// that day: when each is the only row of its group and no other tagged row
// names that day, they are a pair too. Pure.
//
// TWIN: `dropMixedFormatTwins` in src/lib/bankDedup.ts (TS/ESM) is a
// byte-equivalent copy, including the regexes below — change both or neither.
function dropMixedFormatTwins(txs) {
  const ACCOUNT_CONNECTION = /^([0-9a-f]{8}):/i;
  const NUMERIC_REF = /^[\d-]+$/;
  const TAGGED_REF = /^[A-Za-z]+!!/;
  const PAID_ON = /Betalt: (\d\d)\.(\d\d)\.(\d\d)\b/;
  const MAX_PAID_LAG_DAYS = 5;
  const keyOf = (t, date) => JSON.stringify([t.account, date, t.kind || 'expense', Math.round(bankAmount(t) * 100)]);
  const groups = new Map();
  for (const t of txs) {
    if (t.pending || typeof t.id !== 'string' || !Number.isFinite(t.amount)) continue;
    const m = typeof t.account === 'string' ? ACCOUNT_CONNECTION.exec(t.account) : null;
    const head = m ? `eb-${m[1]}-`.toLowerCase() : null;
    if (!head || t.id.slice(0, head.length).toLowerCase() !== head) continue;
    const ref = t.id.slice(head.length);
    const key = keyOf(t, t.date);
    const group = groups.get(key) || [];
    group.push({ t, numeric: NUMERIC_REF.test(ref), tagged: TAGGED_REF.test(ref) });
    groups.set(key, group);
  }
  const pairs = [];
  // A numeric row alone on the day a lone tagged row says it was paid: the
  // tagged rows that name it, so a day two of them name is left alone.
  const paidOnClaims = new Map();
  for (const group of groups.values()) {
    if (group.length === 2) {
      const n = group.find((g) => g.numeric);
      const e = group.find((g) => g.tagged);
      if (n && e) pairs.push([n.t, e.t]);
      continue;
    }
    // Several payments of one amount on one day: as many numeric rows as tagged
    // ones, and no other row. Which belongs to which is not known, so a numeric
    // row with an account or a mark set by hand leaves the group alone.
    const ns = group.filter((g) => g.numeric).map((g) => g.t);
    const es = group.filter((g) => g.tagged).map((g) => g.t);
    if (ns.length > 1 && ns.length === es.length && ns.length + es.length === group.length
      && ns.every((n) => !n.counterpartyAccountNumber && n.categorySource !== 'manual' && !n.segment && !n.outlayOptOut
        && !es.some((e) => e.description === n.description))) {
      ns.forEach((n, i) => pairs.push([n, es[i]]));
      continue;
    }
    if (group.length !== 1 || !group[0].tagged) continue;
    const e = group[0].t;
    const p = PAID_ON.exec(e.description || '');
    if (!p) continue;
    const paid = `20${p[3]}-${p[2]}-${p[1]}`;
    const lag = (Date.parse(e.date) - Date.parse(paid)) / 864e5;
    if (!(lag >= 1 && lag <= MAX_PAID_LAG_DAYS)) continue;
    const other = groups.get(keyOf(e, paid));
    if (!other || other.length !== 1 || !other[0].numeric) continue;
    paidOnClaims.set(other[0].t, [...(paidOnClaims.get(other[0].t) || []), e]);
  }
  for (const [n, claims] of paidOnClaims) if (claims.length === 1) pairs.push([n, claims[0]]);
  const dropped = new Set();
  const rescue = new Map();
  const segmentRescue = new Map();
  for (const [n, e] of pairs) {
    if (n.description === e.description || !sameMoney(n, e)) continue;
    const a = n.counterpartyAccountNumber;
    if (a && a !== e.counterpartyAccountNumber) continue;
    dropped.add(n.id);
    if (n.categorySource === 'manual' && n.category != null) rescue.set(e.id, { category: n.category, categorySource: n.categorySource });
    if (n.segment || n.outlayOptOut || n.replacedPending !== undefined) segmentRescue.set(e.id, { segment: n.segment, outlayRefund: n.outlayRefund, outlayOptOut: n.outlayOptOut, replacedPending: n.replacedPending });
  }
  if (dropped.size === 0) return txs;
  return txs
    .filter((t) => !dropped.has(t.id))
    .map((t) => {
      const r = rescue.get(t.id);
      const s = segmentRescue.get(t.id);
      let row = r && t.categorySource !== 'manual' ? { ...t, ...r } : t;
      if (s) row = withSegmentMark(row, s);
      return row;
    });
}

// The shape of a bank reference, coarse enough that two refs from the same
// scheme compare equal: a scheme tag like `enc!!`, an all-digits-and-dashes ref
// (`2026-08-03-0`), our own date|amount|description fallback, or anything else.
function refFormat(ref) {
  const tag = /^[A-Za-z]+!!/.exec(ref);
  if (tag) return tag[0];
  if (/^[\d-]+$/.test(ref)) return 'numeric';
  if (ref.includes('|')) return 'fallback';
  return 'opaque';
}

// A bank can switch reference formats between consents (Handelsbanken went from
// `2026-08-03-0` to `enc!!…` on a re-link), so the first sync after a re-link
// refetches the 7-day overlap under new ids and imports it again. On the syncs
// whose window still reaches back to the re-link (fetchMappedTransactions stamps
// `relinkPrefix` on the rows while `relinked` is set; recordSync clears it), drop an
// incoming row that matches a stored row of the same account on date, amount,
// direction and description when the two refs are in *different* formats. Two
// rows in the same format are never matched: that is two genuine identical
// purchases. Each stored row absorbs at most one incoming row, and the stored
// row is kept as is, so its category and segment survive. `existing` also
// carries the fingerprints of rows the user deleted (deletedBankTombstones), so
// a deleted row isn't imported again under its new id. Pure.
function dropRelinkFormatTwins(existing, incoming) {
  if (!incoming.some((t) => t.relinkPrefix)) return incoming;
  const incomingIds = new Set(incoming.map((t) => t.id));
  const existingIds = new Set(existing.map((e) => e.id));
  const claimed = new Set();
  const refOf = (id, prefix) => (id.startsWith(prefix) ? id.slice(prefix.length) : null);
  return incoming.filter((t) => {
    const prefix = t.relinkPrefix;
    // A row already stored under this id is a plain re-sync of it; it must not
    // claim a stored twin, or the row that twin really belongs to slips through.
    if (!prefix || existingIds.has(t.id)) return true;
    const ref = refOf(t.id, prefix);
    if (ref == null) return true;
    const twin = existing.find((e) => {
      if (claimed.has(e.id) || incomingIds.has(e.id) || e.pending || t.pending) return false;
      const eRef = refOf(e.id, prefix);
      return eRef != null
        && refFormat(eRef) !== refFormat(ref)
        && (e.account || '') === (t.account || '')
        && e.date === t.date
        && (e.kind || 'expense') === (t.kind || 'expense')
        && sameMoney(e, t)
        && e.description === t.description;
    });
    if (!twin) return true;
    claimed.add(twin.id);
    return false;
  });
}

// Enable Banking: an entry_reference is unique within one account only ("same
// entry references are likely to occur" on different accounts), so two accounts
// of one connection can send two transactions under one id. The first keeps the
// plain id; another account's row gets `<id>--<ten digits of its account key>`
// (digits, so a numeric ref still reads as numeric in dropMixedFormatTwins).
//
// The id is given once. After that the row is found by its account, not by the
// digits, since an account can get a new key when its bank is added again. Of the
// stored and deleted rows with the same reference, an incoming row takes the id of:
//   1. the one of its own account: the same key, or the same account number;
//   2. else one whose account is unknown (its key is not linked any more and a
//      number is missing on either side), only when day, amount, direction and
//      text are the same. A pending row may be up to PENDING_SUPERSEDE_DAYS away,
//      and may have another text when no other row or account has the reference.
// Otherwise it is another payment and gets an id of its own. So without account
// numbers, a row whose text or amount changed together with its key is stored
// beside the old one: that shows a payment twice, but never drops one or moves
// its category to another. An id deleted before tombstones were kept says nothing
// about its account, and stays blocked for every account. Pure.
const OWN_ID_SUFFIX = /--\d{10}$/;
// Whether a stored row `x` and a bank row `t` are of one account, or could be: the
// account of `x` is unknown. A row with no number of its own takes the one seen on
// another row in `rows` with its key. Also used by backfillRows.
function accountMatcher(rows, linked) {
  const numbers = new Map();
  for (const t of rows) if (t.account && t.accountNumber) numbers.set(t.account, normalizeAccountNumber(t.accountNumber));
  const numberOf = (t) => normalizeAccountNumber(t.accountNumber) || numbers.get(t.account) || '';
  return {
    sameAccount: (x, t) => x.account === t.account || (numberOf(x) !== '' && numberOf(x) === numberOf(t)),
    unknownAccount: (x, t) => !linked.has(x.account) && !(numberOf(x) && numberOf(t)),
  };
}
const accountDigits = (key) => String(crypto.createHash('sha256').update(key).digest().readUInt32BE(0)).padStart(10, '0');
function separateAccountIds(existing, incoming, deletedIds, tombstones, linkedAccounts) {
  const linked = new Set([...linkedAccounts, ...incoming.map((t) => t.account)]);
  const storedIds = new Set(existing.map((t) => t.id));
  const gone = tombstones.filter((t) => t && typeof t.id === 'string' && !storedIds.has(t.id));
  const known = [...existing, ...gone];
  const knownIds = new Set(known.map((t) => t.id));
  const blocked = new Set(deletedIds.filter((id) => !knownIds.has(id)));

  const { sameAccount, unknownAccount } = accountMatcher([...known, ...incoming], linked);
  const samePayment = (x, t) => (x.kind || 'expense') === (t.kind || 'expense')
    && sameMoney(x, t)
    && (x.description === t.description || (x.pending && onlyPair(t)))
    && (x.date === t.date || (x.pending && Math.abs(Date.parse(x.date) - Date.parse(t.date)) / 864e5 <= PENDING_SUPERSEDE_DAYS));

  const byRef = new Map();
  for (const t of known) {
    if (typeof t.id !== 'string') continue;
    const ref = t.id.replace(OWN_ID_SUFFIX, '');
    byRef.set(ref, [...(byRef.get(ref) || []), t]);
  }
  // One known row and one incoming account for the reference: no other row to mix up.
  const senders = new Map();
  for (const t of incoming) senders.set(t.id, (senders.get(t.id) || new Set()).add(t.account));
  const onlyPair = (t) => (byRef.get(t.id) || []).length === 1 && senders.get(t.id).size === 1;
  const ids = new Map();
  const claimed = new Set();
  const keyOf = (t) => JSON.stringify([t.id, t.account]);
  const give = (t, id) => { ids.set(keyOf(t), id); claimed.add(id); };
  const open = () => incoming.filter((t) => t.account && !ids.has(keyOf(t)));
  for (const t of open()) {
    const own = (byRef.get(t.id) || []).find((x) => sameAccount(x, t));
    if (own) give(t, own.id);
  }
  for (const t of open()) {
    if (ids.has(keyOf(t))) continue;
    const old = (byRef.get(t.id) || []).find((x) => !claimed.has(x.id) && unknownAccount(x, t) && samePayment(x, t));
    if (old) give(t, old.id);
  }
  for (const t of open()) {
    if (ids.has(keyOf(t)) || blocked.has(t.id)) continue;
    const rows = byRef.get(t.id) || [];
    const own = rows.find((x) => sameAccount(x, t));
    const free = !rows.some((x) => x.id === t.id);
    const id = own ? own.id
      : free ? t.id : `${t.id}--${accountDigits(t.account)}`;
    give(t, id);
    byRef.set(t.id, [...rows, { ...t, id }]);
  }
  return incoming.map((t) => {
    const id = ids.get(keyOf(t));
    return id && id !== t.id ? { ...t, id } : t;
  });
}

// A payment can be pending in the currency it was made in and book in the
// account's own: 100 EUR, then 1 112.40 NOK that names the 100 EUR. Give such a
// booked row the pending row it replaces (the same text first, then the oldest),
// for evictSupersededPending to drop.
function markPaidInPending(byId, paidIn) {
  const used = new Set();
  for (const [id, paid] of paidIn) {
    const b = byId.get(id);
    if (b.replacedPending !== undefined) continue;
    const fits = [...byId.values()].filter((p) => p.pending && !used.has(p.id) && canBook(p, b)
      && (p.originalCurrency || 'NOK') === paid.currency && Math.abs(bankAmount(p) - paid.amount) < 0.005)
      .sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
    const p = fits.find((x) => x.description === b.description) || fits[0];
    if (!p) continue;
    used.add(p.id);
    byId.set(id, { ...b, replacedPending: p.id });
  }
}

// Pending rows that this sync shows are gone, where the bank no longer sends them:
//   - one that waits beside an equal booked row (evictSupersededPending kept it),
//     when its account sent other rows and was asked for its day. A bank that gives
//     a pending payment a new id on every sync leaves such copies;
//   - one in another currency whose booking can no longer be matched. It can have
//     booked in the account's currency for an amount that nothing connects to it.
// One that books later all the same is a new row then, so it is never lost.
function dropGonePending(txs, sent, senders, windows, now = Date.now()) {
  const booked = txs.filter((t) => !t.pending);
  return txs.filter((p) => {
    const w = p.pending ? windows[p.account] : undefined;
    if (!w || sent.has(p.id)) return true;
    if (p.originalCurrency && (now - Date.parse(p.date)) / 864e5 >= PENDING_SUPERSEDE_DAYS + 2) return false;
    return !(senders.has(p.account) && p.date >= w.from && booked.some((b) => canBook(p, b) && sameMoney(p, b)));
  });
}

// `held` collects the rows that can't be stored: in another currency, with no
// kroner amount to be had. A row already stored under the id stays as it is.
//
// `windows` says what was asked for, by account key: `from`, the first day, and
// `overlapFrom`, the first day a normal sync asks for. An account is in it only
// when all its rows were fetched. A held row makes `from` earlier. The rows before
// the overlap are there for the held row alone: they add what is missing, and
// never change a stored row, which can have edits of the user. The one exception
// is a row still stored at face value, which gets its kroner and nothing else.
function mergeTransactions(existing, incoming, deletedIds = [], tombstones = [], knownConnectionPrefixes = [], linkedAccounts = [], held = [], windows = {}) {
  incoming = separateAccountIds(existing, incoming, deletedIds, tombstones, linkedAccounts);
  const deleted = new Set(deletedIds);
  // A row the user soft-deleted in the UI must not come back on the next sync.
  const byId = new Map(existing.filter((t) => !deleted.has(t.id)).map((t) => [t.id, t]));
  // A cancelled payment takes its stored pending row with it, unless the same
  // batch also has a live row under that id.
  const live = incoming.filter((t) => !t.cancelled);
  const liveIds = new Set(live.map((t) => t.id));
  for (const t of incoming) {
    if (t.cancelled && !liveIds.has(t.id) && byId.get(t.id)?.pending) byId.delete(t.id);
  }
  const deletedRows = tombstones.filter((t) => t && typeof t.id === 'string' && !byId.has(t.id));
  // `relinkPrefix` is a sync-only marker; it never reaches the stored ledger.
  incoming = dropRelinkFormatTwins([...byId.values(), ...deletedRows], live)
    .map((t) => {
      if (!('relinkPrefix' in t)) return t;
      const row = { ...t };
      delete row.relinkPrefix;
      return row;
    });
  const sent = new Set(incoming.map((t) => t.id));
  const isOld = (t) => windows[t.account] !== undefined
    && windows[t.account].from < windows[t.account].overlapFrom && t.date < windows[t.account].overlapFrom;
  const replacedIds = new Set([...byId.values()].map((t) => t.replacedPending).filter(Boolean));
  const paidIn = new Map(); // booked row id -> the amount it was paid in, in another currency
  const firstSeen = new Set(); // booked rows the ledger did not have
  for (const t of incoming) {
    if (deleted.has(t.id)) continue; // honor client-side soft-deletes
    const prior = byId.get(t.id);
    const old = isOld(t);
    if (old && !prior && t.pending && replacedIds.has(t.id)) continue;
    if (old && prior && !(t.originalCurrency && !prior.originalCurrency && Math.abs(prior.amount - t.originalAmount) < 0.005)) continue;
    // Re-synced rows come back category-less from the bank. Carry forward any
    // label and segment the client already assigned (auto or manual) so a re-sync
    // never wipes them; the fresh bank fields (amount, etc.) still win.
    let row = t;
    if (t.originalCurrency) {
      // The kroner amount is set once: a new rate must not move a stored payment.
      // Only the booking sets it again, for the rate of the booking date.
      const same = prior && prior.originalCurrency === t.originalCurrency && Math.abs(prior.originalAmount - t.originalAmount) < 0.005;
      const nok = t.fx && t.fx.nok;
      const amount = same && !(prior.pending && !t.pending && nok !== undefined) ? prior.amount : nok;
      if (amount === undefined) { held.push(t); continue; }
      if (old && prior && !(prior.pending && !t.pending)) {
        byId.set(t.id, { ...prior, amount, originalAmount: t.originalAmount, originalCurrency: t.originalCurrency });
        continue;
      }
      row = { ...t, amount };
      delete row.fx;
    }
    if (t.instructed) {
      row = { ...row };
      delete row.instructed;
      if (!t.pending) paidIn.set(t.id, t.instructed);
    }
    if (!prior && !t.pending) firstSeen.add(t.id);
    // Booked under the id of its own pending row: it has replaced that one.
    const replaced = prior && !t.pending ? (prior.pending ? prior.id : prior.replacedPending) : undefined;
    if (replaced !== undefined) row = { ...row, replacedPending: replaced };
    if (prior && prior.category != null) row = { ...row, category: prior.category, categorySource: prior.categorySource };
    if (prior && prior.segment) row = { ...row, segment: prior.segment };
    if (prior && prior.outlayRefund) row = { ...row, outlayRefund: prior.outlayRefund };
    if (prior && prior.outlayOptOut) row = { ...row, outlayOptOut: true };
    byId.set(t.id, row);
  }
  markPaidInPending(byId, paidIn);
  // A booked row stored with no pending row to replace says so: a pending row that
  // turns up on a later sync is another payment.
  const merged = evictSupersededPending(dropMixedFormatTwins(dropStaleBareTwins([...byId.values()], knownConnectionPrefixes)));
  return dropGonePending(merged, sent, new Set(incoming.map((t) => t.account)), windows)
    .map((t) => (firstSeen.has(t.id) && t.replacedPending === undefined ? { ...t, replacedPending: '' } : t));
}

// The fields a re-fetch of older rows may fill in, and only where a row has none.
const BACKFILL_FIELDS = ['account', 'bank', 'accountNumber', 'counterpartyAccountNumber'];
const isBankRow = (t) => Boolean(t) && typeof t.id === 'string' && t.id.startsWith(EB_ID_PREFIX);
const missingFields = (t) => BACKFILL_FIELDS.filter((f) => !t[f]);

// The id prefix of the connection an id names. A bare 'eb-' id can be from any of them.
const prefixReader = (prefixes) => {
  const named = prefixes.filter((p) => p && p !== EB_ID_PREFIX);
  return (id) => named.find((p) => id.startsWith(p)) || EB_ID_PREFIX;
};

/**
 * Fill in the account fields that stored bank rows miss, from `incoming`, a long
 * history of the same accounts. Nothing else changes: no row is added, removed or
 * moved, and a field that has a value keeps it.
 *
 * A stored row and a bank row are the same payment only when that is certain:
 *   - by id (as mergeTransactions gives it, separateAccountIds): of one account,
 *     when amount and text are the stored ones. The user can have edited one of
 *     them: then the day must be the same, with no other bank row that day that
 *     fits as well. When the stored row's account is unknown, rule 2 applies;
 *   - else by content: same day, direction, amount and text, one such row on each
 *     side (a deleted row counts as stored), and an id in an older format.
 * `unanswered` holds the id prefixes of the connections that did not send all
 * their rows. A row of unknown account that can be from one of them is not certain.
 *
 * The balance of a linked credit card is worked out from its rows, so older rows
 * must not join them: a row of `cardAccounts` is left alone, and so is any fill that
 * changes `cardState(rows)`, for example a payment that then becomes a transfer.
 *
 * Returns `rows`, `filled` (each row's id and the fields it got), `uncertain`: how
 * many rows were left alone although the bank sent a row that can be theirs, and
 * `held`: the ids of those left alone because of a linked card. Pure.
 */
function backfillRows(existing, incoming, { deletedIds = [], tombstones = [], prefixes = [], linkedAccounts = [], unanswered = [], cardAccounts = new Set(), cardState = () => '' } = {}) {
  const sent = separateAccountIds(existing, incoming.filter((t) => !t.cancelled), deletedIds, tombstones, linkedAccounts);
  const storedIds = new Set(existing.map((t) => t.id));
  const deleted = new Set(deletedIds);
  const gone = tombstones.filter((t) => t && typeof t.id === 'string' && !storedIds.has(t.id));
  const { sameAccount, unknownAccount } = accountMatcher([...existing, ...gone, ...sent], new Set([...linkedAccounts, ...sent.map((t) => t.account)]));

  const prefixOf = prefixReader(prefixes);
  const refOf = (id) => id.slice(prefixOf(id).length).replace(OWN_ID_SUFFIX, '');
  const samePrefix = (x, t) => prefixOf(x.id) === EB_ID_PREFIX || prefixOf(x.id) === prefixOf(t.id);
  const mayBeUnanswered = (x) => unanswered.some((p) => prefixOf(x.id) === EB_ID_PREFIX || prefixOf(x.id) === p);
  const oldFormat = (x, t) => refOf(x.id) === refOf(t.id) || refFormat(refOf(x.id)) !== refFormat(refOf(t.id));

  const dayKey = (t) => `${String(t.date).slice(0, 10)}|${t.kind || 'expense'}`;
  const group = (rows) => {
    const by = new Map();
    for (const t of rows) by.set(dayKey(t), [...(by.get(dayKey(t)) || []), t]);
    return (t) => by.get(dayKey(t)) || [];
  };
  const sameText = (x, t) => x.description === t.description;
  const samePayment = (x, t) => dayKey(x) === dayKey(t) && sameMoney(x, t) && sameText(x, t);
  const possible = (x, t) => samePrefix(x, t)
    && (sameAccount(x, t) || (unknownAccount(x, t) && !(x.bank && t.bank && x.bank !== t.bank)));

  const byId = new Map();
  for (const t of sent) if (storedIds.has(t.id) && !(byId.has(t.id) && t.pending)) byId.set(t.id, t);
  const sentThatDay = group(sent);

  const sameById = (x, t) => {
    if ((x.kind || 'expense') !== t.kind) return false;
    const twins = sentThatDay(t).filter((o) => o !== t && o.account === t.account);
    // A counter or a date|amount|text id can name another row of an equal pair
    // when the bank sends them in another order.
    if (['numeric', 'fallback'].includes(refFormat(refOf(t.id)))
      && twins.some((o) => samePayment(o, t) && o.counterpartyAccountNumber !== t.counterpartyAccountNumber)) return false;
    if (!sameAccount(x, t)) {
      return possible(x, t) && samePayment(x, t) && !mayBeUnanswered(x) && sentThatDay(t).filter((o) => samePayment(x, o) && possible(x, o)).length === 1;
    }
    const [money, text] = [sameMoney(x, t), sameText(x, t)];
    if (money && text) return true;
    return (money || text) && dayKey(x) === dayKey(t) && !twins.some((o) => (money ? sameMoney(x, o) : sameText(x, o)));
  };
  // A row found by its id takes no part in the search by content, but only when that
  // match is certain: else one of two equal rows would look like the only one.
  const sure = new Map(existing.filter((x) => byId.has(x.id) && sameById(x, byId.get(x.id))).map((x) => [x.id, byId.get(x.id)]));
  const openThatDay = group(sent.filter((t) => !t.pending && !sure.has(t.id) && !deleted.has(t.id)));
  const unmatchedThatDay = group([...existing.filter((t) => isBankRow(t) && !sure.has(t.id)), ...gone]);
  const byContent = (x) => {
    const fits = openThatDay(x).filter((t) => samePayment(x, t) && possible(x, t));
    if (x.pending || fits.length !== 1 || !oldFormat(x, fits[0])) return undefined;
    const [t] = fits;
    if (!sameAccount(x, t) && mayBeUnanswered(x)) return undefined;
    return unmatchedThatDay(x).some((o) => o.id !== x.id && samePayment(o, t) && possible(o, t)) ? undefined : t;
  };

  // A loan account is known by the type on its rows (src/lib/transfers.ts). With no
  // such row stored, its key alone would make a loan payment look like a transfer.
  const typedLoans = new Set(existing.filter((t) => t.accountType === 'LOAN').map((t) => t.account));
  const untypedLoan = (t) => t.accountType === 'LOAN' && !typedLoans.has(t.account);

  let uncertain = 0;
  const held = [];
  const filled = new Map();
  const rows = existing.map((x) => {
    const missing = isBankRow(x) ? missingFields(x) : [];
    if (missing.length === 0) return x;
    const own = byId.get(x.id);
    const t = own ? sure.get(x.id) : byContent(x);
    const offers = (o) => missing.some((f) => o[f]);
    if (!t || untypedLoan(t)) {
      if (t || (own && offers(own)) || openThatDay(x).some((o) => sameMoney(x, o) && possible(x, o) && offers(o))) uncertain += 1;
      return x;
    }
    const fields = missing.filter((f) => t[f]);
    if (fields.length === 0) return x;
    if (cardAccounts.has(t.account) || cardAccounts.has(x.account)) { held.push(x.id); return x; }
    filled.set(x.id, fields);
    return { ...x, ...Object.fromEntries(fields.map((f) => [f, t[f]])) };
  });

  // Every save drops copies of one payment, and it knows them by their account. A
  // row that would go away because of what was filled in is left as it was,
  // together with the filled rows it can be a copy of.
  const kept = (txs) => new Set(evictSupersededPending(dropMixedFormatTwins(dropStaleBareTwins(txs, prefixes))).map((t) => t.id));
  const keptBefore = kept(existing);
  let out = rows;
  for (;;) {
    const keptNow = kept(out);
    const lost = existing.filter((t) => keptBefore.has(t.id) && !keptNow.has(t.id));
    const undo = new Set(out.filter((t) => filled.has(t.id) && lost.some((l) => sameMoney(l, t) || sameMoney(t, l))).map((t) => t.id));
    if (undo.size === 0) break;
    out = out.map((t, i) => (undo.has(t.id) ? existing[i] : t));
    for (const id of undo) filled.delete(id);
    uncertain += undo.size;
  }

  const state = cardState(existing);
  const withFills = (ids) => out.map((t, i) => (filled.has(t.id) && !ids.has(t.id) ? existing[i] : t));
  const fits = (ids) => {
    const txs = withFills(ids);
    const now = kept(txs);
    return cardState(txs) === state && [...keptBefore].every((id) => now.has(id));
  };
  // Halve the fills that do not fit until the ones that change a card are alone.
  let good = new Set();
  const add = (ids) => {
    const next = new Set([...good, ...ids]);
    if (fits(next)) good = next;
    else if (ids.length > 1) { add(ids.slice(0, ids.length / 2)); add(ids.slice(ids.length / 2)); }
  };
  if (cardState(out) !== state) {
    add([...filled.keys()]);
    out = withFills(good);
    for (const id of filled.keys()) {
      if (good.has(id)) continue;
      filled.delete(id);
      held.push(id);
    }
  }
  return { rows: out, filled: [...filled].map(([id, fields]) => ({ id, fields })), uncertain, held };
}

// "Always outlay" rules (blob.outlayRules), applied to the rows a sync adds: a
// new payment to a matching merchant is marked `segment: 'outlay'`. Only money
// out with no segment yet ('notTransfer' counts as none), and a transfer rule wins (a payment to an own account
// is never an outlay), and a row with `outlayOptOut` (the user set it back from
// outlay, possibly on a pending or bare twin) is skipped. Rows already in the
// ledger are left alone. Pure.
// TWIN: `outlayRuleApplies` in src/lib/outlays.ts and `normalizeMatchText` /
// `buildMatchHaystack` in src/lib/text.ts; keep them equal.
function normalizeMatchText(raw) {
  return String(raw == null ? '' : raw).toLowerCase().replace(/[*_]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function matchesAnyRule(tx, rules) {
  if (!Array.isArray(rules) || rules.length === 0) return false;
  const hay = ` ${normalizeMatchText(`${tx.merchant || ''} ${tx.description || ''}`)} `;
  return rules.some((r) => {
    const m = r && typeof r.match === 'string' ? normalizeMatchText(r.match) : '';
    return !!m && hay.includes(m);
  });
}
function outlayRuleApplies(tx, outlayRules, transferRules) {
  const spend = tx.kind !== 'income' && tx.category !== 'income';
  return spend && (!tx.segment || tx.segment === 'notTransfer') && !tx.outlayOptOut && matchesAnyRule(tx, outlayRules) && !matchesAnyRule(tx, transferRules);
}
function applyOutlayRules(txs, newIds, outlayRules, transferRules) {
  if (!Array.isArray(outlayRules) || outlayRules.length === 0) return txs;
  return txs.map((t) => (newIds.has(t.id) && outlayRuleApplies(t, outlayRules, transferRules) ? { ...t, segment: 'outlay' } : t));
}

// --- high-level flow used by the routes -------------------------------------

// Patch one connection in the store as it is on disk now, and only while it
// still holds `sessionId`. A sync works from a snapshot read at its start;
// writing that snapshot back would undo a markRelink, finishLink or
// removeConnection made since. Returns whether the patch applied.
function updateConnection(connId, sessionId, patch) {
  const store = readStore();
  const c = store.connections.find((x) => x.id === connId && x.session_id === sessionId);
  if (!c) return false;
  Object.assign(c, patch);
  writeStore(store);
  return true;
}

function markRelink(connId, sessionId, reason) {
  updateConnection(connId, sessionId, { needs_relink: true, relink_reason: reason });
}

/**
 * Start the BankID flow for a bank; returns the redirect url for the browser.
 * Re-linking a bank that's already connected reuses its connection id and id
 * prefix so its stored rows keep matching (no duplicates on the next sync).
 * An explicit connectionId (re-linking a migrated legacy connection whose
 * aspsp is unknown) wins over the aspsp match; finishLink then stamps the
 * chosen bank onto that connection, backfilling the missing aspsp.
 */
async function startLink(bankName, relinkConnectionId) {
  const redirectUrl = getRedirect();
  if (!redirectUrl) throw new Error('redirect URL not set (add it in Settings and register it on the EB app)');
  const aspspName = await resolveAspsp(bankName);
  const store = readStore();
  // Reuse the id/prefix of a live connection to this bank, or of a removed one
  // (tombstoned by removeConnection) — the ledger keeps its rows on disconnect,
  // so a fresh prefix would re-import the 90-day history as duplicates.
  const match = relinkConnectionId ? (c) => c.id === relinkConnectionId : (c) => c.aspsp === aspspName;
  const existing = store.connections.find(match)
    || (store.removed || []).find(match);
  const connectionId = existing ? existing.id : crypto.randomUUID();
  const idPrefix = existing ? existing.idPrefix : `${EB_ID_PREFIX}${connectionId.slice(0, 8)}-`;
  const state = crypto.randomUUID();
  const validUntil = new Date(Date.now() + DAYS * 864e5).toISOString();
  const auth = await api('POST', '/auth', {
    aspsp: { name: aspspName, country: COUNTRY },
    access: { valid_until: validUntil },
    state,
    redirect_url: redirectUrl,
    psu_type: 'personal',
  });
  writeJsonAtomic(PENDING_PATH, { state, validUntil, aspspName, connectionId, idPrefix });
  return { url: auth.url };
}

// An account entry in the session response can be a full object or (for some
// ASPSPs) a bare uid string. Normalize to the shape we store. The IBAN (or BBAN)
// is captured so accounts with an identical holder name can still be told apart.
// `cash_account_type` (ISO 20022: CACC, SVGS, LOAN, CARD, ...) tells a loan
// account apart from one that holds the user's own money.
function normalizeAccount(a) {
  if (typeof a === 'string') return { uid: a };
  const acctId = a.account_id || {};
  const iban = acctId.iban || acctId.bban || (acctId.other && acctId.other.identification) || a.iban || undefined;
  const type = typeof a.cash_account_type === 'string' && a.cash_account_type ? a.cash_account_type : undefined;
  return {
    uid: a.uid, name: a.name, product: a.product, currency: a.currency,
    ...(iban ? { iban } : {}),
    ...(type ? { cash_account_type: type } : {}),
  };
}

// The account number to stamp on this account's rows, which makes it count as
// one of the user's own accounts in transfer detection (src/lib/transfers.ts).
// Loan accounts are left out: a payment to one is debt service, not a neutral
// move. A card account counts: its purchases are synced and counted as spending
// already, so the payment that clears the card is a move between own accounts.
// An unknown type still counts.
function ownAccountNumber(acc) {
  if (!acc.iban) return undefined;
  if (acc.cash_account_type === 'LOAN') return undefined;
  return String(acc.iban).replace(/\s+/g, '');
}

// Stamp the account type on stored rows that have none, by their `account` key
// (`types` maps key to type). Rows synced before the type was stamped then stop
// pairing as transfers when they pay into a loan account. Rows that
// already carry a type, and rows of accounts with no known type, are left as
// they are. Pure.
function stampAccountTypes(txs, types) {
  if (!types || Object.keys(types).length === 0) return txs;
  return txs.map((t) => {
    const type = t && !t.accountType && typeof t.account === 'string' ? types[t.account] : undefined;
    return type ? { ...t, accountType: type } : t;
  });
}

// Fill in the account type (and IBAN, if missing) for accounts linked before it
// was captured, from GET /accounts/{uid}/details under the existing consent.
// An account whose details can't be fetched is returned unchanged and counted
// in `failed`.
async function enrichAccountTypes(accounts) {
  let failed = 0;
  const out = await Promise.all(accounts.map(async (a) => {
    if (a.cash_account_type) return a;
    try {
      const d = normalizeAccount({ ...(await api('GET', `/accounts/${a.uid}/details`)), uid: a.uid });
      return {
        ...a,
        ...(d.cash_account_type ? { cash_account_type: d.cash_account_type } : {}),
        ...(!a.iban && d.iban ? { iban: d.iban } : {}),
      };
    } catch {
      failed += 1;
      return a;
    }
  }));
  return { accounts: out, failed };
}

// Syncs that may try the account-details fetch before giving up, so a bank that
// keeps failing it doesn't eat into the PSD2 daily request allowance.
const ACCOUNT_TYPE_ATTEMPTS = 3;

// Accounts linked before the account type was captured fetch their details, so a
// loan account stops counting as "own" (ownAccountNumber). Same consent, no
// re-link. Done once it succeeds; at most one try per sync or re-fetch of older
// rows, and ACCOUNT_TYPE_ATTEMPTS in all while calls fail. Updates `c` and the store.
async function readAccountTypes(c) {
  const typeAttempts = c.accounts_type_attempts || 0;
  if (!Array.isArray(c.accounts) || !c.accounts.some((a) => !a.cash_account_type)
    || c.accounts_typed || typeAttempts >= ACCOUNT_TYPE_ATTEMPTS) return;
  const { accounts: typed, failed } = await enrichAccountTypes(c.accounts);
  c.accounts = typed;
  const patch = { accounts: typed };
  if (failed === 0) {
    c.accounts_typed = patch.accounts_typed = true;
  } else {
    c.accounts_type_attempts = patch.accounts_type_attempts = typeAttempts + 1;
    console.log('[bank] %s: account details failed for %d account(s) (attempt %d/%d)', c.aspsp, failed, typeAttempts + 1, ACCOUNT_TYPE_ATTEMPTS);
  }
  updateConnection(c.id, c.session_id, patch);
}

// The known type of every linked account, by row key, so the caller can stamp
// it on rows stored before the type was (stampAccountTypes).
function typesByKey(connections) {
  const types = {};
  for (const c of connections) {
    for (const acc of c.accounts || []) {
      if (acc && acc.cash_account_type) types[accountKey(c, acc)] = acc.cash_account_type;
    }
  }
  return types;
}

// Accounts as returned when the session was created, with a GET fallback for
// ASPSPs that don't inline them in the POST /sessions response. Returns a
// `note` explaining why the list is empty, surfaced in the UI for diagnosis.
async function resolveSessionAccounts(session) {
  let accounts = (session.accounts || []).map(normalizeAccount).filter((a) => a.uid);
  let note = null;
  if (accounts.length === 0) {
    if (!session.session_id) {
      note = 'no-session';
    } else {
      try {
        const s = await api('GET', `/sessions/${session.session_id}`);
        accounts = (s.accounts || []).map(normalizeAccount).filter((a) => a.uid);
        // The consent completed but the bank shared no accounts — almost always
        // account access wasn't granted/selected during BankID.
        if (accounts.length === 0) note = 'no-accounts-granted';
      } catch (err) {
        note = `fetch-failed: ${err.message}`;
      }
    }
  }
  return { accounts, note };
}

/** True when `state` names the link that was started (an empty state never does). */
function isPendingState(state) {
  const pending = readJson(PENDING_PATH);
  return Boolean(pending && pending.state && state === pending.state);
}

/** Complete the BankID flow from the callback's code+state; upserts the connection. */
async function finishLink(code, state) {
  const pending = readJson(PENDING_PATH);
  if (!pending || !pending.state) throw new Error('no pending link');
  // A missing state is a mismatch too: the bank always echoes it, and the desktop
  // app takes this answer from a headroom:// address that any web page can open.
  if (!isPendingState(state)) throw new Error('state mismatch');
  const session = await api('POST', '/sessions', { code });
  const { accounts, note } = await resolveSessionAccounts(session);
  console.log('[bank] linked %s: %d account(s)%s', pending.aspspName, accounts.length, note ? ` (${note})` : '');
  const store = readStore();
  const idx = store.connections.findIndex((c) => c.id === pending.connectionId);
  const removed = (store.removed || []).find((c) => c.id === pending.connectionId);
  const known = knownAccounts(store.connections[idx] || removed);
  const connection = {
    id: pending.connectionId,
    aspsp: pending.aspspName,
    idPrefix: pending.idPrefix || EB_ID_PREFIX,
    session_id: session.session_id,
    valid_until: (session.access && session.access.valid_until) || pending.validUntil,
    linked_at: new Date().toISOString(),
    // Preserve the prior sync time on a re-link so we don't refetch 90 days.
    last_sync: idx >= 0 ? store.connections[idx].last_sync || null : null,
    ...(idx >= 0 && store.connections[idx].held_from ? { held_from: store.connections[idx].held_from } : {}),
    needs_relink: false,
    // A re-link (or a re-add of a removed bank) already has rows in the ledger;
    // the next sync checks its overlap for a changed reference format.
    ...(idx >= 0 || removed ? { relinked: true } : {}),
    accounts: carryAccountKeys(known, accounts),
    known_accounts: known,
    accounts_note: note,
  };
  if (idx >= 0) store.connections[idx] = connection;
  else store.connections.push(connection);
  if (store.removed) store.removed = store.removed.filter((c) => c.id !== connection.id);
  delete store.card_held;
  writeStore(store);
  try {
    fs.unlinkSync(PENDING_PATH);
  } catch {
    /* already gone */
  }
  return { accounts: accounts.length };
}

/**
 * Disconnect a bank. Its already-imported rows stay in the ledger, so the
 * connection's id/prefix is tombstoned for startLink to reuse on a re-add —
 * a fresh prefix would re-import those rows under new ids (duplicates).
 */
function removeConnection(id) {
  const store = readStore();
  const before = store.connections.length;
  const gone = store.connections.find((c) => c.id === id);
  store.connections = store.connections.filter((c) => c.id !== id);
  if (gone && gone.aspsp) {
    store.removed = (store.removed || []).filter((c) => c.aspsp !== gone.aspsp);
    store.removed.push({
      aspsp: gone.aspsp, id: gone.id, idPrefix: gone.idPrefix,
      // The kept rows carry these accounts' keys; a re-add gives them back.
      known_accounts: knownAccounts(gone),
    });
  }
  writeStore(store);
  return { removed: before - store.connections.length };
}

function isFreshPending(mtimeMs, now = Date.now()) {
  return Number.isFinite(mtimeMs) && now - mtimeMs >= 0 && now - mtimeMs < PENDING_MAX_AGE_MS;
}

function pendingLinkOpen() {
  try {
    return isFreshPending(fs.statSync(PENDING_PATH).mtimeMs);
  } catch {
    return false;
  }
}

/** Status for the Settings card. Never throws. */
function getStatus() {
  const redirectUrl = getRedirect();
  const hasRedirect = Boolean(redirectUrl);
  const keyPresent = hasKey();
  const appId = getAppId();
  const base = {
    hasRedirect,
    redirectUrl,
    redirectFromEnv: Boolean(ENV_REDIRECT),
    hasKey: keyPresent,
    keyEncrypted: keyIsEncrypted(),
    keySecretSource: keySecretSource(),
    appId,
    hasAppId: Boolean(appId),
    appIdFromEnv: Boolean(ENV_APP_ID),
    configured: hasRedirect && keyPresent && Boolean(appId),
    pendingLink: pendingLinkOpen(),
    // What really runs: the saved setting, or before it was saved, the env
    // interval (parsed as index.js does). Read per call, so tests can set it.
    autoSyncDaily: effectiveIntervalHours(getAutoSyncDaily(), parseInt(process.env.BANK_SYNC_INTERVAL_HOURS, 10)) > 0,
  };
  const store = readStore();
  const connections = store.connections.map((c) => {
    const expiry = new Date(c.valid_until).getTime();
    const daysLeft = Number.isFinite(expiry) ? Math.max(0, Math.ceil((expiry - Date.now()) / 864e5)) : 0;
    return {
      id: c.id,
      aspsp: c.aspsp || null,
      accounts: (c.accounts || []).map((a) => ({ key: accountKey(c, a), name: a.name, product: a.product, currency: a.currency, iban: a.iban || null })),
      accountsNote: c.accounts_note || null,
      lastSync: c.last_sync || null,
      validUntil: c.valid_until || null,
      daysLeft,
      needsRelink: Boolean(c.needs_relink) || !sessionValid(c),
    };
  });
  // Rolling sync history, newest first, for the Settings card.
  const syncLog = [...(store.syncLog || [])].reverse();
  return { linked: connections.length > 0, connections, syncLog, ...base };
}

// The day of the oldest row of a connection that was held back for want of a rate
// (recordSync), so the next sync asks for it again also when it is past the overlap.
function heldFromMs(connection) {
  const ms = Date.parse(connection.held_from);
  return Number.isFinite(ms) ? ms : Infinity;
}

// How the rows of one account of a connection are mapped.
function mapOptions(c, acc) {
  return {
    includePending: INCLUDE_PENDING,
    idPrefix: c.idPrefix,
    account: accountKey(c, acc),
    bank: c.aspsp || undefined,
    accountName: acc.name || acc.product || '',
    accountNumber: ownAccountNumber(acc),
    accountType: acc.cash_account_type,
    currency: acc.currency,
  };
}

/**
 * Fetch new transactions and return them mapped, as `{ rows, synced }`. `synced`
 * lists each connection the run tried, with the session it used and whether
 * every one of its accounts was fetched (`complete`), so recordSync only marks
 * what was really synced. Throws { needsRelink: true } (Error with .needsRelink)
 * when consent has lapsed.
 */
async function fetchMappedTransactions() {
  const store = readStore();
  if (!store.connections.length) {
    const e = new Error('not linked');
    e.needsRelink = true;
    throw e;
  }
  let mapped = [];
  let anyValid = false;
  const synced = [];
  const windows = {}; // what was asked for, by the key of each account that answered in full
  for (const c of store.connections) {
    // A single expired bank flags itself for re-link but doesn't block the
    // others — we still sync every bank whose consent is live.
    if (!sessionValid(c)) {
      markRelink(c.id, c.session_id, 'consent expired');
      continue;
    }
    anyValid = true;
    // Self-heal: a connection linked while the ASPSP exposed no accounts (or an
    // older link that didn't capture them) re-fetches the account list here so a
    // plain "Sync now" fixes it. Logs the count either way for diagnosis.
    // Re-fetch the account list when it's empty (self-heal), or — once — when
    // accounts exist but none carry an IBAN, so already-connected accounts pick
    // up the identifier that tells same-named accounts apart.
    const hasAccounts = Array.isArray(c.accounts) && c.accounts.length > 0;
    const missingIban = hasAccounts && c.accounts.every((a) => !a.iban);
    if (!hasAccounts || (missingIban && !c.accounts_enriched)) {
      try {
        const { accounts: refreshed, note } = await resolveSessionAccounts({ session_id: c.session_id });
        if (refreshed.length) {
          c.known_accounts = knownAccounts(c);
          c.accounts = carryAccountKeys(c.known_accounts, refreshed);
        }
        c.accounts_note = note;
        if (missingIban) c.accounts_enriched = true;
        updateConnection(c.id, c.session_id, {
          accounts: c.accounts, accounts_note: c.accounts_note, known_accounts: c.known_accounts,
          ...(c.accounts_enriched ? { accounts_enriched: true } : {}),
        });
        console.log('[bank] %s: %d account(s) after refresh%s', c.aspsp, refreshed.length, note ? ` (${note})` : '');
      } catch (err) {
        if (missingIban) c.accounts_enriched = true;
        c.accounts_note = `fetch-failed: ${err.message}`;
        updateConnection(c.id, c.session_id, { accounts_note: c.accounts_note, ...(c.accounts_enriched ? { accounts_enriched: true } : {}) });
        console.log('[bank] account refresh failed for %s: %s', c.aspsp, err.message);
      }
    }
    await readAccountTypes(c);
    const lastSync = c.last_sync ? new Date(c.last_sync).getTime() : null;
    // Never further back than EB_DAYS: a connection whose sync keeps failing
    // keeps its old last_sync, and an ever-growing window would end in an error
    // the bank returns for too old a date_from, failing every bank's sync.
    const oldest = Date.now() - DAYS * 864e5;
    const isoDay = (ms) => new Date(Math.max(ms, oldest)).toISOString().slice(0, 10);
    const overlapFrom = isoDay(lastSync ? lastSync - RESYNC_OVERLAP_DAYS * 864e5 : oldest);
    const from = isoDay(Math.min(Date.parse(overlapFrom), heldFromMs(c)));
    const sync = { connectionId: c.id, sessionId: c.session_id, complete: false };
    synced.push(sync);
    try {
      for (const acc of c.accounts || []) {
        const raw = await fetchTransactions(acc.uid, from);
        windows[accountKey(c, acc)] = { from, overlapFrom };
        mapped = mapped.concat(
          mapEBTransactions(raw, mapOptions(c, acc)).map((row) => (c.relinked ? { ...row, relinkPrefix: c.idPrefix } : row)),
        );
      }
      sync.complete = (c.accounts || []).length > 0;
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        markRelink(c.id, c.session_id, `fetch ${err.status}`);
        continue;
      }
      throw err;
    }
  }
  // Only a hard stop when nothing was syncable at all.
  if (!anyValid) {
    const e = new Error('consent expired');
    e.needsRelink = true;
    throw e;
  }
  const linkedAccounts = store.connections.flatMap((c) => (c.accounts || []).map((acc) => accountKey(c, acc)));
  return { rows: mapped, synced, accountTypes: typesByKey(store.connections), linkedAccounts, windows };
}

// After a bank was asked for its older rows it is not asked again for this long: many
// banks answer only about four requests a day for an account, and the daily sync
// needs its own. After an error at the bank the wait is short. A new link of the bank
// starts afresh (finishLink drops `backfill`).
const BACKFILL_WAIT_MS = 24 * 3600_000;
const BACKFILL_ERROR_WAIT_MS = 3600_000;

/** The keys of the accounts that are a linked credit card (src/lib/cardBills.ts `cardRows`). */
function linkedCardAccounts({ debts, accountLabels, dailyTransactions }) {
  const labels = accountLabels || {};
  const own = readStore().connections.flatMap((c) => (c.accounts || []).map((acc) => ({ account: accountKey(c, acc), accountNumber: ownAccountNumber(acc) })));
  const rows = [...own, ...(Array.isArray(dailyTransactions) ? dailyTransactions : [])];
  const out = new Set();
  for (const d of Array.isArray(debts) ? debts : []) {
    if (!d || d.revolving !== true || !d.bankAccount) continue;
    const same = (t) => t.account === d.bankAccount || Boolean(labels[d.bankAccount] && labels[t.account] === labels[d.bankAccount]);
    const numbers = new Set(rows.filter(same).map((t) => normalizeAccountNumber(t.accountNumber)).filter(Boolean));
    out.add(d.bankAccount);
    for (const t of rows) if (t.account && (same(t) || numbers.has(normalizeAccountNumber(t.accountNumber)))) out.add(t.account);
  }
  return out;
}

/**
 * Remember the rows that backfillRows held back because of a linked card: asking the
 * bank for them again would change nothing. They count again when one of these cards
 * is no longer linked, or a bank is linked again (finishLink drops `card_held`).
 */
function holdForCards(ids, cardAccounts) {
  if (ids.length === 0) return;
  const store = readStore();
  writeStore({ ...store, card_held: { ids: [...new Set([...heldForCards(store, cardAccounts), ...ids])], cards: [...cardAccounts] } });
}
const heldForCards = ({ card_held: h }, cardAccounts) => new Set(h && h.cards.every((k) => cardAccounts.has(k)) ? h.ids : []);

/**
 * Which stored bank rows miss their account or its number, and which banks can be
 * asked for them. Returns `missing`, the count of those a linked account can own,
 * and `banks`, one for each connection that can own one:
 *   - state: 'ready'; 'relink' (no valid consent); 'waiting' (asked a
 *     short time ago, `retryAt` says when it is over); 'tooOld' (all of its
 *     rows are older than what it sent the last time);
 *   - from: the oldest day it sent the last time; older: its rows from before that;
 *   - ask: the accounts to ask, each with the day to ask from.
 * Not missing: rows of a loan, of a linked card (`cardAccounts`), rows held back
 * because of one (holdForCards), and rows of an account whose bank gives no number.
 */
function backfillPlan(txs, cardAccounts, now = Date.now()) {
  const store = readStore();
  const { connections } = store;
  const held = heldForCards(store, cardAccounts);
  const prefixOf = prefixReader(connectionPrefixes());
  const accounts = connections.flatMap((c) => (c.accounts || []).map((acc) => ({ c, acc, key: accountKey(c, acc), number: normalizeAccountNumber(ownAccountNumber(acc)) })));
  const linked = new Set(accounts.map((a) => a.key));
  const settled = new Set([...cardAccounts, ...accounts.filter((a) => !a.number).map((a) => a.key)]);
  const numbers = new Map();
  for (const t of txs) if (t.account && t.accountNumber) numbers.set(t.account, normalizeAccountNumber(t.accountNumber));

  const canOwn = (a, x) => {
    if (linked.has(x.account)) return a.key === x.account;
    if (numbers.has(x.account)) return a.number === numbers.get(x.account);
    return (prefixOf(x.id) === EB_ID_PREFIX || prefixOf(x.id) === a.c.idPrefix) && !(x.bank && a.c.aspsp && x.bank !== a.c.aspsp);
  };
  // What the account sent the last time says that it no longer has a row that old.
  const past = (a, day) => {
    const last = a.c.backfill && a.c.backfill.accounts[a.key];
    return Boolean(last) && day >= last.from && (last.oldest === null || day < last.oldest);
  };

  let missing = 0;
  const work = new Map(connections.map((c) => [c, { rows: 0, older: 0, ask: new Map() }]));
  for (const x of txs) {
    if (!isBankRow(x) || held.has(x.id) || x.accountType === 'LOAN' || (x.account && (x.accountNumber || settled.has(x.account)))) continue;
    const day = String(x.date).slice(0, 10);
    const owners = /^\d{4}-\d{2}-\d{2}$/.test(day) ? accounts.filter((a) => canOwn(a, x)) : [];
    if (owners.length) missing += 1;
    for (const c of new Set(owners.map((a) => a.c))) {
      const w = work.get(c);
      const mine = owners.filter((a) => a.c === c);
      w.rows += 1;
      if (mine.every((a) => past(a, day))) w.older += 1;
      else for (const { acc } of mine) if (!w.ask.has(acc) || day < w.ask.get(acc)) w.ask.set(acc, day);
    }
  }
  const banks = [...work].filter(([, w]) => w.rows > 0).map(([c, w]) => {
    const asked = c.backfill ? Date.parse(c.backfill.askedAt) : NaN;
    const waiting = asked <= now && now < Date.parse(c.backfill.retryAt);
    const oldest = Object.values((c.backfill && c.backfill.accounts) || {}).map((a) => a.oldest).filter(Boolean).sort()[0] || null;
    const state = w.older === w.rows ? 'tooOld' : !sessionValid(c) ? 'relink' : waiting ? 'waiting' : 'ready';
    return {
      connection: c, bank: c.aspsp || null, state, from: oldest, older: w.older, ask: w.ask,
      retryAt: state === 'waiting' ? c.backfill.retryAt : null,
    };
  });
  return { missing, banks };
}

/** `backfillPlan` as the app and the MCP server read it. */
function backfillStatus(txs, cardAccounts) {
  const { missing, banks } = backfillPlan(txs, cardAccounts);
  return { missing, banks: banks.map(({ connection, bank, state, from, older, retryAt }) => ({ id: connection.id, bank, state, from, older, retryAt })) };
}

/**
 * The older rows of the accounts that can own a row in `txs` that misses its account
 * or number, for backfillRows. Each account is asked from its oldest such row, or
 * from the oldest day the bank still serves. Most banks give a year or more in about
 * the first hour after a BankID link, and 90 days after that. The store keeps when a
 * bank was asked and how far back it went; the sync log and the time of the last
 * sync stay as they are.
 *
 * One bank that fails does not stop the others. `asked` says how each one went:
 * status 'ok', 'rateLimited' (the bank takes no more requests now), 'failed', or as
 * the plan's state when it was not asked. An account that fails part-way gives no
 * rows. `unanswered` has the id prefix of each bank that can have more rows than it
 * sent, and `from` is the oldest day it sent. Throws { needsRelink } when no bank has a valid consent.
 */
async function fetchHistory(txs, cardAccounts) {
  const { connections } = readStore();
  const plan = backfillPlan(txs, cardAccounts).banks;
  if (plan.length ? plan.every((b) => b.state === 'relink') : connections.length === 0) {
    const e = new Error(connections.length ? 'consent expired' : 'not linked');
    e.needsRelink = true;
    throw e;
  }
  const rows = [];
  const asked = [];
  // A connection that shares no accounts can have had rows too.
  const unanswered = connections.filter((c) => !(c.accounts || []).length).map((c) => c.idPrefix);
  if (plan.some((b) => b.state === 'ready')) {
    for (const c of connections) if (sessionValid(c)) await readAccountTypes(c);
  }
  for (const b of plan) {
    // The plan has its own copy of the store: take the account types read above.
    const c = connections.find((x) => x.id === b.connection.id);
    let status = b.state === 'ready' ? 'ok' : b.state;
    let answered = false;
    let from = b.state === 'ready' ? null : b.from;
    const reached = {};
    for (const [{ uid }, day] of status === 'ok' ? b.ask : []) {
      const acc = c.accounts.find((a) => a.uid === uid);
      try {
        const got = mapEBTransactions(await fetchTransactions(uid, day, 'longest'), mapOptions(c, acc));
        answered = true;
        rows.push(...got);
        const oldest = got.map((t) => t.date.slice(0, 10)).sort()[0] || null;
        reached[accountKey(c, acc)] = { from: day, oldest };
        if (oldest && (!from || oldest < from)) from = oldest;
      } catch (err) {
        console.error('[bank] history of %s failed:', c.aspsp, err.message);
        if (err.status) answered = true;
        status = err.status === 401 || err.status === 403 ? 'relink' : err.status === 429 ? 'rateLimited' : 'failed';
        if (status !== 'failed') break;
      }
    }
    // A bank that could not be reached used no request, so it can be tried again at once.
    if (answered) {
      const accounts = { ...((c.backfill && c.backfill.accounts) || {}), ...reached };
      const askedAt = new Date();
      const retryAt = new Date(askedAt.getTime() + (status === 'failed' ? BACKFILL_ERROR_WAIT_MS : BACKFILL_WAIT_MS));
      updateConnection(c.id, c.session_id, { backfill: { askedAt: askedAt.toISOString(), retryAt: retryAt.toISOString(), accounts } });
    }
    if (status !== 'ok' && status !== 'tooOld') unanswered.push(c.idPrefix);
    asked.push({ id: c.id, bank: b.bank, status, from });
  }
  const linkedAccounts = connections.flatMap((c) => (c.accounts || []).map((acc) => accountKey(c, acc)));
  return { rows, asked, unanswered, linkedAccounts, accountTypes: typesByKey(connections) };
}

// How many recent sync outcomes to keep in the rolling log (oldest pruned).
const SYNC_LOG_MAX = 20;
// Cap how many added-transaction summaries we store per entry, so a large
// first-time backfill can't bloat the session store.
const SYNC_LOG_ITEMS_MAX = 50;

/** Shape one sync outcome into a compact, bounded log entry. Pure. */
function makeSyncEntry(outcome, nowIso) {
  const ok = outcome.ok !== false;
  const entry = { at: nowIso, ok };
  if (ok) {
    const num = (v) => (Number.isFinite(v) ? v : 0);
    entry.added = num(outcome.added);
    entry.fetched = num(outcome.fetched);
    entry.total = num(outcome.total);
    if (Array.isArray(outcome.held) && outcome.held.length) entry.held = outcome.held.length;
    if (Array.isArray(outcome.items) && outcome.items.length) {
      entry.items = outcome.items.slice(0, SYNC_LOG_ITEMS_MAX).map((it) => ({
        date: typeof it.date === 'string' ? it.date.slice(0, 10) : '',
        description: String(it.description ?? '').slice(0, 80),
        amount: Number.isFinite(it.amount) ? it.amount : 0,
      }));
    }
  } else if (outcome.error) {
    entry.error = String(outcome.error).slice(0, 200);
  }
  return entry;
}

/** Append an entry to a rolling log, keeping at most `max` (newest). Pure. */
function appendSyncLog(log, entry, max = SYNC_LOG_MAX) {
  const next = (Array.isArray(log) ? log : []).concat([entry]);
  return next.slice(Math.max(0, next.length - max));
}

/**
 * Record a sync outcome; always append a rolling log entry (ok or error) so the
 * Settings card can show whether a cron sync ran and what it pulled. On success,
 * stamp `last_sync` and clear `needs_relink` only on the connections in
 * `outcome.synced` (from fetchMappedTransactions) whose every account was
 * fetched, and only while they still hold the session that fetch used. Not on
 * one that hit 401/403 (that would clear the flag the same sync just set, and
 * since a re-link keeps `last_sync`, the window the error hid would never be
 * fetched), one with no accounts, or one re-linked while the sync ran. The
 * relink flag stays until the next sync's window (`last_sync` minus the
 * overlap) starts after the re-link day: until then the bank can still resend
 * pre-re-link rows under new ids.
 */
function recordSync(outcome = {}) {
  const store = readStore();
  const now = new Date().toISOString();
  if (outcome.ok !== false && Array.isArray(outcome.synced)) {
    const overlapFrom = Date.parse(now) - RESYNC_OVERLAP_DAYS * 864e5;
    for (const s of outcome.synced) {
      if (!s.complete) continue;
      const c = store.connections.find((x) => x.id === s.connectionId && x.session_id === s.sessionId);
      if (c) {
        c.last_sync = now;
        c.needs_relink = false;
        const held = (outcome.held || []).filter((t) => String(t.account).startsWith(accountKey(c, { uid: '' })));
        c.held_from = held.map((t) => t.date.slice(0, 10)).sort()[0];
        const nextFrom = new Date(Math.min(overlapFrom, heldFromMs(c))).toISOString().slice(0, 10);
        if (!c.linked_at || nextFrom > String(c.linked_at).slice(0, 10)) delete c.relinked;
      }
    }
  }
  // A sync that fully fetched no connection didn't sync anything: log it as a failure.
  const logged = outcome.ok !== false && Array.isArray(outcome.synced) && !outcome.synced.some((s) => s.complete)
    ? { ok: false, error: 'no bank connection could be fully synced' }
    : outcome;
  store.syncLog = appendSyncLog(store.syncLog, makeSyncEntry(logged, now));
  writeStore(store);
}

// Age in ms of the most recent successful sync across all connections, or
// Infinity when nothing has ever synced. Lets the scheduler delay its first tick
// so frequent restarts don't re-sync early (mirrors backup.js's newestAgeMs).
function lastSyncAgeMs(nowMs = Date.now()) {
  const store = readStore();
  // The newest successful sync in the log, so a connection that never stamps
  // last_sync (no accounts) doesn't trigger a sync on every restart; connection
  // stamps cover a store from before the log.
  let newest = 0;
  for (const e of store.syncLog || []) {
    const t = e && e.ok ? Date.parse(e.at) : 0;
    if (Number.isFinite(t) && t > newest) newest = t;
  }
  for (const c of store.connections) {
    const t = c.last_sync ? Date.parse(c.last_sync) : 0;
    if (Number.isFinite(t) && t > newest) newest = t;
  }
  return newest ? nowMs - newest : Infinity;
}

module.exports = {
  EB_ID_PREFIX,
  // pure helpers (tested)
  mapEBTransaction,
  mapEBTransactions,
  withNokAmounts,
  mergeTransactions,
  backfillRows,
  linkedCardAccounts,
  backfillStatus,
  holdForCards,
  applyOutlayRules,
  dropRelinkFormatTwins,
  dropMixedFormatTwins,
  evictSupersededPending,
  dropStaleBareTwins,
  connectionPrefixes,
  normalizeAccount,
  stampAccountTypes,
  carryAccountKeys,
  lastSyncAgeMs,
  // flow
  getAspsps,
  startLink,
  finishLink,
  isPendingState,
  getStatus,
  isFreshPending,
  fetchMappedTransactions,
  fetchHistory,
  recordSync,
  makeSyncEntry,
  appendSyncLog,
  removeConnection,
  // key management
  hasKey,
  saveKey,
  // redirect config
  getRedirect,
  setRedirect,
  getAppId,
  setAppId,
  getAutoSyncDaily,
  setAutoSyncDaily,
  hasSyncableConnection,
};
