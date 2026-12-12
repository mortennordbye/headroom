import { describe, it, expect, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

// Boots the real app (index.js reads its env when it loads) on a throwaway
// DATA_DIR and an ephemeral loopback port, like rateLimit.test.js.
const require = createRequire(import.meta.url);
const ENV_KEYS = ['DATA_DIR', 'DEMO_MODE', 'TRUST_PROXY', 'ALLOWED_HOSTS', 'AUTH_PASSWORD'];
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
let server;
let dataDir;
let base;

// node:http rather than fetch, so Host and Cookie can be set freely.
const request = (method, url, { headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request(`${base}${url}`, { method, headers }, (r) => {
    let text = '';
    r.setEncoding('utf8');
    r.on('data', (c) => { text += c; });
    r.on('end', () => resolve({ status: r.statusCode, headers: r.headers, text }));
  });
  req.on('error', reject);
  if (body !== undefined) req.write(body);
  req.end();
});
const postJson = (url, data, headers = {}) =>
  request('POST', url, { headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(data) });
const cookieOf = (res) => /hr_session=([^;]*)/.exec(res.headers['set-cookie']?.[0] || '')?.[1];

async function stop() {
  if (server) await new Promise((resolve) => server.close(resolve));
  server = undefined;
}

// Start (or restart, keeping DATA_DIR) the app with this env.
async function boot(env = {}, { keepData = false } = {}) {
  await stop();
  for (const k of ENV_KEYS) delete process.env[k];
  if (!keepData) dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-hardening-'));
  Object.assign(process.env, { DATA_DIR: dataDir }, env);
  delete require.cache[require.resolve('./index.js')];
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
}

afterEach(async () => {
  await stop();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
  dataDir = undefined;
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.restoreAllMocks();
});

describe('sessions', () => {
  it('a password change ends the sessions made under the old password', async () => {
    await boot();
    const first = await postJson('/api/auth/config', { enabled: true, password: 'first-pw' });
    const oldCookie = cookieOf(first);
    expect(oldCookie).toBeTruthy();
    const second = await postJson('/api/auth/config', { enabled: true, password: 'second-pw' }, { Cookie: `hr_session=${oldCookie}` });
    expect(second.status).toBe(200);
    const newCookie = cookieOf(second);
    expect((await request('GET', '/api/data', { headers: { Cookie: `hr_session=${oldCookie}` } })).status).toBe(401);
    expect((await request('GET', '/api/data', { headers: { Cookie: `hr_session=${newCookie}` } })).status).toBe(200);
  });

  it('a changed AUTH_PASSWORD ends the stored sessions at the next start', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await boot({ AUTH_PASSWORD: 'one' });
    const cookie = cookieOf(await postJson('/api/auth/login', { password: 'one' }));
    const asUser = () => request('GET', '/api/data', { headers: { Cookie: `hr_session=${cookie}` } });
    expect((await asUser()).status).toBe(200);
    await boot({ AUTH_PASSWORD: 'one' }, { keepData: true });
    expect((await asUser()).status).toBe(200); // same password: still logged in
    await boot({ AUTH_PASSWORD: 'two' }, { keepData: true });
    expect((await asUser()).status).toBe(401);
  });

  it('keeps only a scrypt hash of AUTH_PASSWORD in the database, salted with a key file outside it', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await boot({ AUTH_PASSWORD: 'one' });
    const keyPath = path.join(dataDir, 'auth-fingerprint.key');
    expect(fs.statSync(keyPath).mode & 0o777).toBe(0o600);
    const Database = require('better-sqlite3');
    const db = new Database(path.join(dataDir, 'database.sqlite'), { readonly: true });
    const row = db.prepare("SELECT salt, hash FROM auth_config WHERE id = 'env'").get();
    db.close();
    expect(row.salt).toBeNull();
    expect(row.hash).toBe(crypto.scryptSync('one', Buffer.from(fs.readFileSync(keyPath, 'utf8'), 'hex'), 32).toString('hex'));
  });

  it('replaces an empty fingerprint key file (sessions end once)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await boot({ AUTH_PASSWORD: 'one' });
    const cookie = cookieOf(await postJson('/api/auth/login', { password: 'one' }));
    const keyPath = path.join(dataDir, 'auth-fingerprint.key');
    fs.writeFileSync(keyPath, '');
    await boot({ AUTH_PASSWORD: 'one' }, { keepData: true });
    const key = fs.readFileSync(keyPath, 'utf8');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(fs.readdirSync(dataDir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect((await request('GET', '/api/data', { headers: { Cookie: `hr_session=${cookie}` } })).status).toBe(401);
    // The new key holds from then on: same password, same key, session kept.
    const again = cookieOf(await postJson('/api/auth/login', { password: 'one' }));
    await boot({ AUTH_PASSWORD: 'one' }, { keepData: true });
    expect(fs.readFileSync(keyPath, 'utf8')).toBe(key);
    expect((await request('GET', '/api/data', { headers: { Cookie: `hr_session=${again}` } })).status).toBe(200);
  });

  it('a cookie with a bad escape next to a valid session does not fail the request', async () => {
    await boot({ AUTH_PASSWORD: 'pw' });
    const cookie = cookieOf(await postJson('/api/auth/login', { password: 'pw' }));
    const res = await request('GET', '/api/data', { headers: { Cookie: `other=100%; hr_session=${cookie}` } });
    expect(res.status).toBe(200);
  });
});

describe('errors', () => {
  it('answers invalid JSON with a short JSON 400, no stack trace or paths', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await boot();
    const res = await request('POST', '/api/data', { headers: { 'Content-Type': 'application/json' }, body: '{bad' });
    expect(res.status).toBe(400);
    expect(res.headers['content-type']).toMatch(/application\/json/);
    expect(JSON.parse(res.text)).toEqual({ error: 'bad request' });
    expect(res.text).not.toContain(path.sep + 'node_modules');
  });

  it('never logs the body of a malformed request (it can hold a password)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot();
    const res = await request('POST', '/api/auth/login', { headers: { 'Content-Type': 'application/json' }, body: '{"password": hunter2-secret}' });
    expect(res.status).toBe(400);
    const logged = [...warn.mock.calls, ...error.mock.calls].flat().map(String).join(' ');
    expect(logged).toContain('entity.parse.failed');
    expect(logged).not.toContain('hunter2-secret');
  });

  it('keeps the 413 of a body over the size limit', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await boot();
    const res = await request('POST', '/api/data', { headers: { 'Content-Type': 'application/json' }, body: `"${'x'.repeat(11 * 1024 * 1024)}"` });
    expect(res.status).toBe(413);
    expect(JSON.parse(res.text)).toEqual({ error: 'payload too large' });
  });
});

describe('Host check (DNS rebinding)', () => {
  const status = async (host) => (await request('GET', '/api/config', { headers: { Host: host } })).status;

  it('without a password or ALLOWED_HOSTS, serves only loopback names and IP literals', async () => {
    await boot();
    for (const host of ['localhost:8080', '127.0.0.1:3001', '[::1]:3001', '192.168.1.5', '[fd00::1]:8080']) {
      expect(await status(host), host).toBe(200);
    }
    const res = await request('GET', '/api/config', { headers: { Host: 'evil.test:8080' } });
    expect(res.status).toBe(421);
    expect(JSON.parse(res.text).error).toContain('the password is off and ALLOWED_HOSTS is unset: set ALLOWED_HOSTS=evil.test on the server');
    expect(await status('localhost.evil.test')).toBe(421);
  });

  it('ALLOWED_HOSTS adds names and is enforced even with the password on', async () => {
    await boot({ ALLOWED_HOSTS: 'finance.example.com', AUTH_PASSWORD: 'pw' });
    expect(await status('finance.example.com:443')).toBe(200);
    expect(await status('localhost')).toBe(200);
    expect(await status('evil.test')).toBe(421);
  });

  it('with the password on and ALLOWED_HOSTS unset, any name still reaches the app', async () => {
    await boot({ AUTH_PASSWORD: 'pw' });
    expect(await status('finance.example.com')).toBe(200); // /api/config is public
  });

  it('refuses to turn the password off from a host name that would then get 421', async () => {
    await boot();
    const cookie = cookieOf(await postJson('/api/auth/config', { enabled: true, password: 'pw-1234' }));
    const asUser = { Cookie: `hr_session=${cookie}` };
    const off = await postJson('/api/auth/config', { enabled: false }, { ...asUser, Host: 'finance.example.com' });
    expect(off.status).toBe(409);
    expect(JSON.parse(off.text).error).toBe('cannot turn the password off from a host name that is not in ALLOWED_HOSTS');
    // Still on, so the host name still reaches the app.
    expect(await status('finance.example.com')).toBe(200);
    expect((await request('GET', '/api/auth/status', { headers: asUser })).text).toContain('"authEnabled":true');
    // From a loopback name it is allowed.
    expect((await postJson('/api/auth/config', { enabled: false }, asUser)).status).toBe(200);
  });

  it('sees a password change at once and after a restart', async () => {
    await boot();
    expect(await status('finance.example.com')).toBe(421);
    const cookie = cookieOf(await postJson('/api/auth/config', { enabled: true, password: 'pw-1234' }));
    expect(await status('finance.example.com')).toBe(200);
    await boot({}, { keepData: true });
    expect(await status('finance.example.com')).toBe(200);
    const again = cookieOf(await postJson('/api/auth/login', { password: 'pw-1234' }));
    expect(again).toBeTruthy();
    expect((await postJson('/api/auth/config', { enabled: false }, { Cookie: `hr_session=${again}` })).status).toBe(200);
    expect(await status('finance.example.com')).toBe(421);
    expect(cookie).toBeTruthy();
  });

  it('allows turning the password off from a host name in ALLOWED_HOSTS', async () => {
    await boot({ ALLOWED_HOSTS: 'finance.example.com' });
    const cookie = cookieOf(await postJson('/api/auth/config', { enabled: true, password: 'pw-1234' }));
    const off = await postJson('/api/auth/config', { enabled: false }, { Cookie: `hr_session=${cookie}`, Host: 'finance.example.com' });
    expect(off.status).toBe(200);
  });

  it('a demo instance without ALLOWED_HOSTS serves any name', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await boot({ DEMO_MODE: '1' });
    expect(await status('demo.example.com')).toBe(200);
  });
});

describe('CSRF guard', () => {
  it('refuses POST /api/bank/sync without the X-Headroom-Source header', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await boot();
    expect((await request('POST', '/api/bank/sync')).status).toBe(403);
    expect((await request('POST', '/api/bank/sync', { headers: { 'X-Headroom-Source': 'ui' } })).status).not.toBe(403);
  });
});

describe('login rate limit', () => {
  // Behind a trusted proxy (loopback here), so X-Forwarded-For picks the client.
  const bootLimited = async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await boot({ AUTH_PASSWORD: 'pw', TRUST_PROXY: 'loopback' });
  };
  const login = (ip, password = 'wrong') => postJson('/api/auth/login', { password }, { 'X-Forwarded-For': ip });

  it('refuses the 11th failed login from one IP, while another IP still gets 401', async () => {
    await bootLimited();
    for (let i = 0; i < 10; i++) expect((await login('203.0.113.1')).status).toBe(401);
    expect((await login('203.0.113.1')).status).toBe(429);
    expect((await login('203.0.113.2')).status).toBe(401);
  });

  it('logins refused per IP do not count against the global cap', async () => {
    await bootLimited();
    for (let i = 0; i < 50; i++) await login('203.0.113.1');
    expect((await login('203.0.113.2')).status).toBe(401);
  });

  it('caps failed logins at 30 in all, spread over several IPs', async () => {
    await bootLimited();
    for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
      for (let i = 0; i < 10; i++) expect((await login(ip)).status).toBe(401);
    }
    expect((await login('203.0.113.4')).status).toBe(429);
  });

  it('a successful login does not count', async () => {
    await bootLimited();
    for (let i = 0; i < 9; i++) expect((await login('203.0.113.1')).status).toBe(401);
    for (let i = 0; i < 5; i++) expect((await login('203.0.113.1', 'pw')).status).toBe(200);
    expect((await login('203.0.113.1')).status).toBe(401); // the 10th failure
    expect((await login('203.0.113.1')).status).toBe(429);
  });
});

describe('TRUST_PROXY', () => {
  it('a bad value outside demo mode logs a warning and does not stop the start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const value of ['true', '0', '11']) {
      await boot({ TRUST_PROXY: value });
      expect((await request('GET', '/api/config')).status).toBe(200);
    }
    expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[proxy] TRUST_PROXY ignored'))).toHaveLength(3);
  });

  it('a valid value outside demo mode warns that the port must not be reachable directly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await boot({ TRUST_PROXY: '10.0.0.1' });
    expect(warn.mock.calls.some((c) => String(c[0]).includes('must be reachable only through that proxy'))).toBe(true);
  });

  it('a bad value still stops a demo instance', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await expect(boot({ DEMO_MODE: '1', TRUST_PROXY: '0' })).rejects.toThrow(/1-10/);
  });
});
