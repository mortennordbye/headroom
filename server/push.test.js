import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import express from 'express';
import { createPushService, mountPushRoutes, parseSubscription, parseQuiet, isPushEndpoint } from './push.js';

const KEY = 'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM';
const AUTH = 'tBHItJI5svbpez7KI4CCXg';
const EP = 'https://fcm.googleapis.com/fcm/send/abc123';
const sub = (endpoint = EP) => ({ endpoint, keys: { p256dh: KEY, auth: AUTH } });

describe('isPushEndpoint', () => {
  it('accepts the browser push services only, over https', () => {
    for (const ok of [EP, 'https://web.push.apple.com/QGx', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-db5p.notify.windows.com/w/?token=x']) {
      expect(isPushEndpoint(ok), ok).toBe(true);
    }
    for (const bad of ['http://fcm.googleapis.com/x', 'https://evil.example/fcm.googleapis.com', 'https://fcm.googleapis.com.evil.example/x',
      'https://user:pw@fcm.googleapis.com/x', 'https://fcm.googleapis.com:8443/x', 'https://127.0.0.1/x', 'not a url', 42, `https://fcm.googleapis.com/${'a'.repeat(1100)}`]) {
      expect(isPushEndpoint(bad), String(bad).slice(0, 60)).toBe(false);
    }
  });
});

describe('parseSubscription / parseQuiet', () => {
  it('keeps only endpoint and keys, and rejects bad keys', () => {
    expect(parseSubscription({ ...sub(), expirationTime: null, extra: 1 })).toEqual(sub());
    expect(parseSubscription({ endpoint: EP, keys: { p256dh: 'x', auth: AUTH } })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
  });

  it('quiet hours are both times or both empty', () => {
    expect(parseQuiet('22:00', '07:00')).toEqual({ start: '22:00', end: '07:00' });
    expect(parseQuiet(null, undefined)).toEqual({ start: null, end: null });
    expect(parseQuiet('22:00', null)).toBeNull();
    expect(parseQuiet('25:00', '07:00')).toBeNull();
  });
});

// A fake bundle: one message per device per tick unless already sent.
function fakeBundle(send) {
  return {
    newVapidKeys: () => ({ publicKey: 'PUB', privateKey: 'PRIV' }),
    localWall: () => ({ y: 2026, m: 12, d: 7, h: 9, mi: 0 }),
    planPushes: (_blob, devices) => devices
      .filter((d) => !d.sent.payslip)
      .map((d) => ({ endpoint: d.endpoint, id: 'payslip', period: '2026-11-21', day: '2026-12-07', title: 'T', body: 'B', url: '/#reminder=payslip', tag: 'x' })),
    sendPush: send,
    testMessage: () => ({ title: 'Headroom', body: 'test', url: '/', tag: 'headroom-test' }),
  };
}

describe('push service', () => {
  let db;
  let sends;
  let logs;
  const blob = { content: { lang: 'nb' }, rev: 1 };
  const service = (send = async (s) => { sends.push(s.endpoint); return 'ok'; }) =>
    createPushService({ db, readBlob: () => blob, loadBundle: () => fakeBundle(send), log: (m) => logs.push(m) });

  beforeEach(() => { db = new Database(':memory:'); sends = []; logs = []; });
  afterEach(() => { db.close(); });

  it('makes VAPID keys once and keeps them', () => {
    const s = service();
    expect(s.publicKey()).toBe('PUB');
    expect(db.prepare('SELECT COUNT(*) AS n FROM push_config').get().n).toBe(1);
    expect(service().publicKey()).toBe('PUB');
  });

  it('sends a due reminder once per period and remembers it per device', async () => {
    const s = service();
    s.subscribe(sub(), { start: null, end: null });
    expect(await s.tick()).toEqual({ sent: 1, gone: 0, failed: 0 });
    expect(await s.tick()).toEqual({ sent: 0, gone: 0, failed: 0 });
    expect(sends).toEqual([EP]);
    expect(logs).toEqual(['[push] 1 sent, 0 expired subscription(s) removed, 0 failed']);
  });

  it('does nothing without devices', async () => {
    expect(await service().tick()).toEqual({ sent: 0, gone: 0, failed: 0 });
  });

  it('forgets a subscription the push service says is gone', async () => {
    const s = service(async () => 'gone');
    s.subscribe(sub(), { start: null, end: null });
    expect(await s.tick()).toEqual({ sent: 0, gone: 1, failed: 0 });
    expect(s.device(EP).subscribed).toBe(false);
  });

  it('logs a failure by message only and tries again next time', async () => {
    let fail = true;
    const s = service(async () => { if (fail) throw new Error('timeout'); return 'ok'; });
    s.subscribe(sub(), { start: null, end: null });
    expect(await s.tick()).toEqual({ sent: 0, gone: 0, failed: 1 });
    expect(logs[0]).toBe('[push] send failed: timeout');
    fail = false;
    expect(await s.tick()).toEqual({ sent: 1, gone: 0, failed: 0 });
  });

  it('stores quiet hours per device and removes the device with its history', () => {
    const s = service();
    s.subscribe(sub(), { start: '22:00', end: '07:00' });
    expect(s.device(EP)).toEqual({ subscribed: true, quietStart: '22:00', quietEnd: '07:00' });
    expect(s.setQuiet(EP, { start: null, end: null })).toBe(true);
    expect(s.device(EP).quietStart).toBeNull();
    s.unsubscribe(EP);
    expect(s.device(EP).subscribed).toBe(false);
    expect(s.setQuiet(EP, { start: null, end: null })).toBe(false);
  });
});

describe('push routes', () => {
  let db;
  let server;
  let base;
  const pass = (_req, _res, next) => next();
  const needHeader = (req, res, next) => (req.get('X-Headroom-Source') ? next() : res.status(403).json({}));

  beforeEach(async () => {
    db = new Database(':memory:');
    const app = express();
    app.use(express.json());
    const svc = createPushService({ db, readBlob: () => ({ content: {}, rev: 1 }), loadBundle: () => fakeBundle(async () => 'ok'), log: () => {} });
    mountPushRoutes(app, svc, { requireAppHeader: needHeader, testLimiter: pass });
    await new Promise((r) => { server = app.listen(0, r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });
  afterEach(async () => { await new Promise((r) => server.close(r)); db.close(); });

  const post = (path, body, headers = { 'X-Headroom-Source': 'ui' }) =>
    fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  it('subscribe → device → quiet → test → unsubscribe', async () => {
    expect((await (await fetch(`${base}/api/push/key`)).json())).toEqual({ publicKey: 'PUB' });
    expect((await post('/api/push/subscribe', { subscription: sub(), quietStart: '22:00', quietEnd: '07:00' })).status).toBe(200);
    expect(await (await post('/api/push/device', { endpoint: EP })).json()).toEqual({ subscribed: true, quietStart: '22:00', quietEnd: '07:00' });
    expect((await post('/api/push/quiet', { endpoint: EP, quietStart: null, quietEnd: null })).status).toBe(200);
    expect((await post('/api/push/test', { endpoint: EP })).status).toBe(200);
    expect((await post('/api/push/unsubscribe', { endpoint: EP })).status).toBe(200);
    expect((await post('/api/push/test', { endpoint: EP })).status).toBe(404);
  });

  it('rejects a foreign endpoint, bad quiet hours and a missing app header', async () => {
    expect((await post('/api/push/subscribe', { subscription: sub('https://evil.example/x') })).status).toBe(400);
    expect((await post('/api/push/subscribe', { subscription: sub(), quietStart: '22:00' })).status).toBe(400);
    expect((await post('/api/push/subscribe', { subscription: sub() }, {})).status).toBe(403);
  });
});
