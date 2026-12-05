import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';

// server/prices.js and GET /api/prices on the real app (throwaway DATA_DIR,
// ephemeral loopback port) with Yahoo replaced by a stubbed global fetch: no
// network. Made-up ISINs and prices. The test's own requests use node:http, so
// the stub only sees the app's Yahoo calls.
const require = createRequire(import.meta.url);
const Database = require('better-sqlite3');
const { isValidIsin, parseSearch, parseChart } = require('./prices.js');

const ISIN = 'NO0000000001';
const ISIN2 = 'NO0000000002';
const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
const search = (symbol, quoteType = 'MUTUALFUND') => json({ quotes: [{ symbol, quoteType }] });
const chart = (price, currency = 'NOK', time = 1_796_400_000) => json({ chart: { result: [{ meta: { regularMarketPrice: price, currency, regularMarketTime: time } }] } });

/** Stub Yahoo: `bySymbol` maps an ISIN to a ticker, `prices` a ticker to a price or a Response. */
function stubYahoo({ bySymbol = { [ISIN]: 'FUND1.IR', [ISIN2]: 'STOCK.OL' }, prices = { 'FUND1.IR': 110, 'STOCK.OL': 65.4 } } = {}) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    const u = new URL(String(url));
    if (u.pathname.endsWith('/finance/search')) {
      const s = bySymbol[u.searchParams.get('q')];
      return s ? search(s) : json({ quotes: [] });
    }
    const symbol = decodeURIComponent(u.pathname.split('/').pop());
    const p = prices[symbol];
    return p instanceof Response ? p : chart(p);
  });
}

describe('prices parsing', () => {
  it('checks the ISIN format', () => {
    expect(isValidIsin(ISIN)).toBe(true);
    for (const s of ['', 'NO000000000', 'no0000000001', 'NO000000000X', 'NO0000000001,', 'NO00000000011', 42]) expect(isValidIsin(s)).toBe(false);
  });
  it('takes the first share, ETF or fund ticker', () => {
    expect(parseSearch({ quotes: [{ symbol: 'X', quoteType: 'OPTION' }, { symbol: 'NHY.OL', quoteType: 'EQUITY' }] })).toBe('NHY.OL');
    expect(parseSearch({ quotes: [{ symbol: 'bad symbol', quoteType: 'EQUITY' }] })).toBeNull();
    expect(parseSearch(null)).toBeNull();
  });
  it('reads price, currency and time, and refuses a missing field', () => {
    expect(parseChart({ chart: { result: [{ meta: { regularMarketPrice: 65.4, currency: 'NOK', regularMarketTime: 0 } }] } }))
      .toEqual({ price: 65.4, currency: 'NOK', at: '1970-01-01T00:00:00.000Z' });
    for (const meta of [{ currency: 'NOK', regularMarketTime: 0 }, { regularMarketPrice: 0, currency: 'NOK', regularMarketTime: 0 }, { regularMarketPrice: 1, regularMarketTime: 0 }, { regularMarketPrice: 1, currency: 'NOK' }]) {
      expect(() => parseChart({ chart: { result: [{ meta }] } })).toThrow();
    }
  });
});

// ── The route ──────────────────────────────────────────────────────────────

let server;
let dataDir;
let base;

const get = (q) => new Promise((resolve, reject) => {
  http.get(`${base}/api/prices?isin=${q}`, (r) => {
    let s = '';
    r.on('data', (c) => { s += c; });
    r.on('end', () => resolve({ status: r.statusCode, body: s ? JSON.parse(s) : null }));
  }).on('error', reject);
});

async function boot(env = {}) {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-prices-'));
  process.env.DATA_DIR = dataDir;
  delete process.env.DEMO_MODE;
  Object.assign(process.env, env);
  delete require.cache[require.resolve('./index.js')];
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
}

const ageCache = (col, value) => {
  const db = new Database(path.join(dataDir, 'database.sqlite'));
  db.prepare(`UPDATE price_cache SET ${col} = ?`).run(value);
  db.close();
};

describe('GET /api/prices', () => {
  afterEach(async () => {
    vi.restoreAllMocks();
    if (server) await new Promise((resolve) => server.close(resolve));
    server = undefined;
    if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
    dataDir = undefined;
    delete process.env.DATA_DIR;
    delete process.env.DEMO_MODE;
  });

  it('refuses a bad list with 400 before calling Yahoo', async () => {
    await boot();
    const spy = vi.spyOn(globalThis, 'fetch');
    const many = Array.from({ length: 51 }, (_, i) => `NO${String(i).padStart(10, '0')}`).join(',');
    for (const q of ['', 'abc', `${ISIN},x`, encodeURIComponent('NO0000000001/../'), many]) expect((await get(q)).status).toBe(400);
    expect(spy).not.toHaveBeenCalled();
  });

  it('looks the ticker up once, returns prices, and serves the cache within the hour', async () => {
    await boot();
    const spy = stubYahoo();
    const res = await get(`${ISIN},${ISIN2},${ISIN}`);
    expect(res.status).toBe(200);
    expect(res.body.stale).toBe(false);
    expect(res.body.prices[ISIN]).toMatchObject({ price: 110, currency: 'NOK' });
    expect(res.body.prices[ISIN2]).toMatchObject({ price: 65.4 });
    expect(Date.now() - Date.parse(res.body.checkedAt)).toBeLessThan(60_000);
    expect(spy).toHaveBeenCalledTimes(4);
    await get(`${ISIN},${ISIN2}`);
    expect(spy).toHaveBeenCalledTimes(4);
    // An hour later only the prices are fetched again, not the tickers.
    ageCache('fetched_at', 0);
    ageCache('attempt_at', 0);
    await get(ISIN);
    expect(spy).toHaveBeenCalledTimes(5);
  });

  it('leaves out an ISIN Yahoo does not know', async () => {
    await boot();
    stubYahoo({ bySymbol: { [ISIN]: 'FUND1.IR' } });
    const res = await get(`${ISIN},${ISIN2}`);
    expect(Object.keys(res.body.prices)).toEqual([ISIN]);
    expect(res.body.stale).toBe(false);
  });

  it('serves the last price and says stale when Yahoo fails', async () => {
    await boot();
    stubYahoo();
    await get(ISIN);
    vi.restoreAllMocks();
    ageCache('fetched_at', 1000);
    ageCache('attempt_at', 0);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    stubYahoo({ prices: { 'FUND1.IR': new Response('down', { status: 503 }) } });
    const res = await get(ISIN);
    expect(res.body).toMatchObject({ stale: true, prices: { [ISIN]: { price: 110 } }, checkedAt: '1970-01-01T00:00:01.000Z' });
    expect(String(warn.mock.calls[0])).not.toContain(ISIN);
  });

  it('calls nobody on a demo instance', async () => {
    await boot({ DEMO_MODE: '1' });
    const spy = vi.spyOn(globalThis, 'fetch');
    const res = await get(ISIN);
    expect(res.body).toEqual({ prices: {}, stale: false, checkedAt: null });
    expect(spy).not.toHaveBeenCalled();
  });
});
