// Push notifications for the import reminders (see src/lib/reminders.ts).
//
// Each browser that turns push on stores its Web Push subscription here, with
// its own quiet hours. Once a minute the server checks the stored blob: a due
// reminder goes to every device that has not had it for this period yet, and
// is outside that device's quiet hours. The rules, the words and web-push come
// from reminderPush.bundle.js (mcp/reminderPush.ts, built by `npm run
// build:server`), so the push says what the bell says.
//
// Device data lives in its own tables, not in the user blob: a subscription
// belongs to one browser, not to the finances, and must not go into exports.
// The VAPID keys are made on first use and kept in the data volume.

// The push services browsers use. The server POSTs to the subscription's
// endpoint, so only these hosts are accepted (no server-side request forgery).
const PUSH_HOST_SUFFIXES = [
  'fcm.googleapis.com', // Chrome, Edge on Android, other Chromium
  'push.apple.com', // Safari (web.push.apple.com)
  'push.services.mozilla.com', // Firefox
  'notify.windows.com', // Edge on Windows
];

// The VAPID "subject" identifies the sender to the push service. A generic
// project URL, so no personal contact detail goes out.
const VAPID_SUBJECT = 'https://github.com/mortennordbye/headroom';

const REMINDER_IDS = ['payslip', 'skatteetaten', 'holdings', 'card'];
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const KEY_RE = /^[A-Za-z0-9_-]{16,200}={0,2}$/;

function isPushEndpoint(v) {
  if (typeof v !== 'string' || v.length > 1024) return false;
  let url;
  try { url = new URL(v); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

/** A browser PushSubscription JSON, or null when it is not one we accept. */
function parseSubscription(v) {
  if (typeof v !== 'object' || v === null) return null;
  const keys = v.keys;
  if (!isPushEndpoint(v.endpoint) || typeof keys !== 'object' || keys === null) return null;
  if (!KEY_RE.test(keys.p256dh ?? '') || !KEY_RE.test(keys.auth ?? '')) return null;
  return { endpoint: v.endpoint, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

/** Quiet hours: both 'HH:MM', or both null (none). Anything else is invalid. */
function parseQuiet(start, end) {
  if ((start === null || start === undefined) && (end === null || end === undefined)) return { start: null, end: null };
  if (TIME_RE.test(start ?? '') && TIME_RE.test(end ?? '')) return { start, end };
  return null;
}

function migratePush(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS push_config (
      id TEXT PRIMARY KEY,
      public_key TEXT NOT NULL,
      private_key TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      p256dh TEXT NOT NULL,
      auth TEXT NOT NULL,
      quiet_start TEXT,
      quiet_end TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_sent (
      endpoint TEXT NOT NULL,
      reminder_id TEXT NOT NULL,
      period TEXT NOT NULL,
      day TEXT NOT NULL,
      PRIMARY KEY (endpoint, reminder_id)
    );
  `);
}

/**
 * The push service. `loadBundle` returns the reminderPush bundle (or throws when
 * it is missing); `readBlob` the stored blob as { content, rev } or null.
 */
function createPushService({ db, readBlob, loadBundle, log = console.log, clock = () => new Date() }) {
  migratePush(db);
  const st = {
    config: db.prepare('SELECT public_key AS publicKey, private_key AS privateKey FROM push_config WHERE id = ?'),
    setConfig: db.prepare('INSERT INTO push_config (id, public_key, private_key) VALUES (?, ?, ?)'),
    sub: db.prepare('SELECT endpoint, p256dh, auth, quiet_start AS quietStart, quiet_end AS quietEnd FROM push_subscriptions WHERE endpoint = ?'),
    subs: db.prepare('SELECT endpoint, p256dh, auth, quiet_start AS quietStart, quiet_end AS quietEnd FROM push_subscriptions'),
    count: db.prepare('SELECT COUNT(*) AS n FROM push_subscriptions'),
    upsert: db.prepare(`INSERT INTO push_subscriptions (endpoint, p256dh, auth, quiet_start, quiet_end, created_at)
      VALUES (@endpoint, @p256dh, @auth, @quietStart, @quietEnd, @createdAt)
      ON CONFLICT(endpoint) DO UPDATE SET p256dh = @p256dh, auth = @auth, quiet_start = @quietStart, quiet_end = @quietEnd`),
    setQuiet: db.prepare('UPDATE push_subscriptions SET quiet_start = ?, quiet_end = ? WHERE endpoint = ?'),
    del: db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?'),
    delSent: db.prepare('DELETE FROM push_sent WHERE endpoint = ?'),
    sent: db.prepare('SELECT reminder_id AS id, period, day FROM push_sent WHERE endpoint = ?'),
    markSent: db.prepare(`INSERT INTO push_sent (endpoint, reminder_id, period, day) VALUES (?, ?, ?, ?)
      ON CONFLICT(endpoint, reminder_id) DO UPDATE SET period = excluded.period, day = excluded.day`),
  };

  let bundle;
  const getBundle = () => (bundle ??= loadBundle());

  function vapid() {
    let row = st.config.get('vapid');
    if (!row) {
      row = getBundle().newVapidKeys();
      st.setConfig.run('vapid', row.publicKey, row.privateKey);
    }
    return { subject: VAPID_SUBJECT, publicKey: row.publicKey, privateKey: row.privateKey };
  }

  const toSubscription = (row) => ({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } });

  function forget(endpoint) {
    st.del.run(endpoint);
    st.delSent.run(endpoint);
  }

  // The blob parsed once per revision: the check runs every minute, the blob
  // changes far less often.
  let cached = { rev: null, content: null };
  function currentBlob() {
    const stored = readBlob();
    if (!stored) return null;
    if (stored.rev !== cached.rev) cached = { rev: stored.rev, content: stored.content };
    return cached.content;
  }

  let running = false;
  /** Send what is due now. Returns counts only, so logs hold no personal data. */
  async function tick() {
    if (running || st.count.get().n === 0) return { sent: 0, gone: 0, failed: 0 };
    running = true;
    try {
      const blob = currentBlob();
      if (!blob) return { sent: 0, gone: 0, failed: 0 };
      const b = getBundle();
      const devices = st.subs.all().map((row) => {
        const sent = {};
        for (const s of st.sent.all(row.endpoint)) if (REMINDER_IDS.includes(s.id)) sent[s.id] = { period: s.period, day: s.day };
        return { endpoint: row.endpoint, quietStart: row.quietStart, quietEnd: row.quietEnd, sent };
      });
      const messages = b.planPushes(blob, devices, b.localWall(clock()));
      const counts = { sent: 0, gone: 0, failed: 0 };
      for (const m of messages) {
        const row = st.sub.get(m.endpoint);
        if (!row) continue;
        try {
          const r = await b.sendPush(toSubscription(row), { title: m.title, body: m.body, url: m.url, tag: m.tag }, vapid());
          if (r === 'gone') { forget(m.endpoint); counts.gone++; continue; }
          st.markSent.run(m.endpoint, m.id, m.period, m.day);
          counts.sent++;
        } catch (err) {
          counts.failed++;
          log(`[push] send failed: ${err && err.message}`);
        }
      }
      if (counts.sent || counts.gone || counts.failed) {
        log(`[push] ${counts.sent} sent, ${counts.gone} expired subscription(s) removed, ${counts.failed} failed`);
      }
      return counts;
    } finally {
      running = false;
    }
  }

  return {
    publicKey: () => vapid().publicKey,
    subscribe(sub, quiet) {
      st.upsert.run({
        endpoint: sub.endpoint, p256dh: sub.keys.p256dh, auth: sub.keys.auth,
        quietStart: quiet.start, quietEnd: quiet.end, createdAt: clock().getTime(),
      });
    },
    unsubscribe: forget,
    device(endpoint) {
      const row = st.sub.get(endpoint);
      return row ? { subscribed: true, quietStart: row.quietStart, quietEnd: row.quietEnd } : { subscribed: false, quietStart: null, quietEnd: null };
    },
    setQuiet(endpoint, quiet) {
      return st.setQuiet.run(quiet.start, quiet.end, endpoint).changes > 0;
    },
    /** Send a test to one device, in the app's language. Resolves 'ok', 'gone' (removed) or 'unknown'. */
    async sendTest(endpoint) {
      const row = st.sub.get(endpoint);
      if (!row) return 'unknown';
      const b = getBundle();
      const r = await b.sendPush(toSubscription(row), b.testMessage(readBlob()?.content), vapid());
      if (r === 'gone') forget(endpoint);
      return r;
    },
    tick,
  };
}

/** Run `service.tick` every `intervalMs`. The timer never keeps the process alive. */
function startPushSchedule(service, { intervalMs = 60_000, log = console.log } = {}) {
  const run = () => { service.tick().catch((err) => log(`[push] check failed: ${err && err.message}`)); };
  const interval = setInterval(run, intervalMs);
  if (interval.unref) interval.unref();
  return { stop: () => clearInterval(interval) };
}

/**
 * The /api/push routes. Behind the same auth gate as /api/data (mounted after
 * it); writes need the app header. The endpoint travels in the body, never the
 * URL, so it stays out of access logs.
 */
function mountPushRoutes(app, service, { requireAppHeader, testLimiter }) {
  const bad = (res) => res.status(400).json({ error: 'invalid push request' });
  const unavailable = (res, err) => {
    console.error(`[push] unavailable: ${err && err.message}`);
    res.status(503).json({ error: 'push is not available on this server' });
  };

  app.get('/api/push/key', (_req, res) => {
    try { res.json({ publicKey: service.publicKey() }); } catch (err) { unavailable(res, err); }
  });

  app.post('/api/push/subscribe', requireAppHeader, (req, res) => {
    const sub = parseSubscription(req.body?.subscription);
    const quiet = parseQuiet(req.body?.quietStart, req.body?.quietEnd);
    if (!sub || !quiet) return bad(res);
    service.subscribe(sub, quiet);
    res.json({ ok: true });
  });

  app.post('/api/push/unsubscribe', requireAppHeader, (req, res) => {
    if (!isPushEndpoint(req.body?.endpoint)) return bad(res);
    service.unsubscribe(req.body.endpoint);
    res.json({ ok: true });
  });

  app.post('/api/push/device', requireAppHeader, (req, res) => {
    if (!isPushEndpoint(req.body?.endpoint)) return bad(res);
    res.json(service.device(req.body.endpoint));
  });

  app.post('/api/push/quiet', requireAppHeader, (req, res) => {
    const quiet = parseQuiet(req.body?.quietStart, req.body?.quietEnd);
    if (!isPushEndpoint(req.body?.endpoint) || !quiet) return bad(res);
    if (!service.setQuiet(req.body.endpoint, quiet)) return res.status(404).json({ error: 'not subscribed' });
    res.json({ ok: true });
  });

  app.post('/api/push/test', testLimiter, requireAppHeader, async (req, res) => {
    if (!isPushEndpoint(req.body?.endpoint)) return bad(res);
    try {
      const r = await service.sendTest(req.body.endpoint);
      if (r === 'unknown') return res.status(404).json({ error: 'not subscribed' });
      if (r === 'gone') return res.status(410).json({ error: 'subscription expired' });
      res.json({ ok: true });
    } catch (err) {
      console.error(`[push] test failed: ${err && err.message}`);
      res.status(502).json({ error: 'the push service refused the message' });
    }
  });
}

module.exports = { createPushService, startPushSchedule, mountPushRoutes, parseSubscription, parseQuiet, isPushEndpoint, migratePush };
