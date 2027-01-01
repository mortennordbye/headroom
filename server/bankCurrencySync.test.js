import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';

// The real app on a throwaway DATA_DIR, with the bank and Norges Bank stubbed: a
// euro account through POST /api/bank/sync, from the request to the stored row.
const require = createRequire(import.meta.url);
const realFetch = globalThis.fetch;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
const saved = { DATA_DIR: process.env.DATA_DIR, EB_APP_ID: process.env.EB_APP_ID };
let dir;
let server;
let base;
let bankRows = [];
let rates = {}; // day -> rate for one euro, as published
let down = false;
let asked = { bank: [], norgesBank: [] };

const readStore = () => JSON.parse(fs.readFileSync(path.join(dir, 'eb-session.json'), 'utf8'));
const euro = (ref, day, over = {}) => ({
  entry_reference: ref, status: 'BOOK', booking_date: day, credit_debit_indicator: 'DBIT',
  transaction_amount: { currency: 'EUR', amount: '100.00' }, creditor: { name: 'Hotel Private Name' }, ...over,
});
const exr = () => {
  const days = Object.keys(rates).sort();
  return {
    data: {
      dataSets: [{ series: { '0:0:0:0': { attributes: [0], observations: Object.fromEntries(days.map((d, i) => [i, [String(rates[d])]])) } } }],
      structure: {
        dimensions: {
          series: [{ id: 'FREQ', values: [{ id: 'B' }] }, { id: 'BASE_CUR', values: [{ id: 'EUR' }] }, { id: 'QUOTE_CUR', values: [{ id: 'NOK' }] }, { id: 'TENOR', values: [{ id: 'SP' }] }],
          observation: [{ id: 'TIME_PERIOD', values: days.map((id) => ({ id })) }],
        },
        attributes: { series: [{ id: 'UNIT_MULT', values: [{ id: '0' }] }] },
      },
    },
  };
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-bankfx-'));
  Object.assign(process.env, { DATA_DIR: dir, EB_APP_ID: '00000000-0000-4000-8000-000000000000' });
  delete require.cache[require.resolve('./bank.js')];
  delete require.cache[require.resolve('./index.js')];
  fs.writeFileSync(path.join(dir, 'eb-key.pem'), crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, init);
    if (u.hostname === 'data.norges-bank.no') {
      asked.norgesBank.push({ url: String(url), init });
      if (down) throw new Error('timeout');
      return { ok: true, status: 200, json: async () => exr() };
    }
    if (u.hostname !== 'api.enablebanking.com') throw new Error(`unexpected host ${u.hostname}`);
    asked.bank.push(u.searchParams.get('date_from'));
    return { ok: true, status: 200, text: async () => JSON.stringify({ transactions: bankRows }) };
  }));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

beforeEach(async () => {
  asked = { bank: [], norgesBank: [] };
  down = false;
  fs.writeFileSync(path.join(dir, 'eb-session.json'), JSON.stringify({ connections: [{
    id: 'ffff6666-x', aspsp: 'Bank', idPrefix: 'eb-ffff6666-', session_id: 's', last_sync: new Date().toISOString(),
    valid_until: new Date(Date.now() + 30 * 864e5).toISOString(), accounts_enriched: true,
    accounts: [{ uid: 'u1', currency: 'EUR', cash_account_type: 'CACC' }],
  }] }));
  const res = await realFetch(`${base}/api/data`);
  await res.json();
  const post = await realFetch(`${base}/api/data`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': res.headers.get('X-Data-Rev') },
    body: JSON.stringify({ ...fullFixture(), dailyTransactions: [], deletedBankIds: (await (await realFetch(`${base}/api/data`)).json())?.dailyTransactions?.map((t) => t.id) ?? [] }),
  });
  expect(post.status).toBe(200);
});

const sync = async () => {
  const res = await realFetch(`${base}/api/bank/sync`, { method: 'POST', headers: { 'X-Headroom-Source': 'ui' } });
  expect(res.status).toBe(200);
  const body = await res.json();
  return { ...body, bank: body.dailyTransactions.filter((t) => t.account === 'ffff6666:u1') };
};

describe('POST /api/bank/sync with a euro account', () => {
  it('stores the kroner of the booking day, and asks Norges Bank for currency and dates only', async () => {
    rates = { [iso(5)]: 10.5, [iso(3)]: 10.625 };
    bankRows = [euro('a1', iso(3)), euro('a2', iso(4))];
    const r = await sync();
    expect(r.held).toBe(0);
    expect(r.bank.map((t) => [t.amount, t.originalAmount, t.originalCurrency])).toEqual([[1062.5, 100, 'EUR'], [1050, 100, 'EUR']]);
    expect(asked.norgesBank).toHaveLength(1);
    expect(asked.norgesBank[0].url).toBe(`https://data.norges-bank.no/api/data/EXR/B.EUR.NOK.SP?format=sdmx-json&startPeriod=${iso(18)}&endPeriod=${iso(3)}`);
    expect(asked.norgesBank[0].init.body).toBeUndefined();
    expect(asked.norgesBank[0].init.signal).toBeInstanceOf(AbortSignal);
    // A past day is cached: no new request, and nothing new to write.
    rates = { [iso(5)]: 99 };
    const again = await sync();
    expect(asked.norgesBank).toHaveLength(1);
    expect(again.rev).toBe(again.prevRev);
  });

  it('holds a row back while there is no rate, says so, and asks the bank for it again', async () => {
    down = true;
    bankRows = [euro('b1', iso(6), { transaction_amount: { currency: 'EUR', amount: '40' } }), euro('b2', iso(0), { transaction_amount: { currency: 'NOK', amount: '55' } })];
    const r = await sync();
    expect([r.held, r.added]).toEqual([1, 1]);
    expect(r.bank.map((t) => t.amount)).toEqual([55]);
    let store = readStore();
    expect(store.syncLog.at(-1).held).toBe(1);
    expect(store.connections[0].held_from).toBe(iso(6));

    // Ten days later the row is past the usual overlap, but still asked for.
    store.connections[0].held_from = iso(16);
    fs.writeFileSync(path.join(dir, 'eb-session.json'), JSON.stringify(store));
    down = false;
    rates = { [iso(6)]: 10 };
    const later = await sync();
    expect(asked.bank.at(-1)).toBe(iso(16));
    expect(later.held).toBe(0);
    expect(later.bank.map((t) => t.amount).sort()).toEqual([400, 55]);
    store = readStore();
    expect(store.connections[0]).not.toHaveProperty('held_from');
    expect(store.syncLog.at(-1)).not.toHaveProperty('held');
  });

  // A currency with no rate holds its row back at every sync, 40 days on, so each
  // one asks for all the days since.
  it('changes no stored row before the normal overlap while it asks for a held one', async () => {
    rates = { [iso(35)]: 10, [iso(32)]: 10, [iso(3)]: 10 };
    const nok = (ref, day, amount, name = 'Shop') => euro(ref, day, { transaction_amount: { currency: 'NOK', amount }, creditor: { name } });
    bankRows = [
      euro('held', iso(40), { transaction_amount: { currency: 'AED', amount: '70' } }),
      nok('edited', iso(30), '900'), nok('deleted', iso(30), '901'), nok('missing', iso(29), '902'), nok('recent', iso(2), '903', 'New text'),
      euro('face', iso(31)), euro('faceEdited', iso(31)), euro('fresh', iso(2)),
    ];
    const row = (ref, day, over) => ({ id: `eb-ffff6666-${ref}`, date: day, description: 'My part', amount: 300, kind: 'expense', account: 'ffff6666:u1', accountType: 'CACC', category: 'travel', categorySource: 'manual', ...over });
    const edited = row('edited', iso(28));
    const face = row('face', iso(31), { amount: 100 });
    const faceEdited = row('faceEdited', iso(31), { amount: 1170 });
    const cur = await realFetch(`${base}/api/data`);
    const blob = await cur.json();
    expect((await realFetch(`${base}/api/data`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': cur.headers.get('X-Data-Rev') },
      body: JSON.stringify({ ...blob, dailyTransactions: [edited, face, faceEdited, row('recent', iso(2))], deletedBankIds: [...blob.deletedBankIds, 'eb-ffff6666-deleted'] }),
    })).status).toBe(200);
    const store = readStore();
    store.connections[0].held_from = iso(40);
    fs.writeFileSync(path.join(dir, 'eb-session.json'), JSON.stringify(store));

    for (let i = 0; i < 2; i += 1) {
      const r = await sync();
      expect(asked.bank.at(-1)).toBe(iso(40));
      const by = Object.fromEntries(r.bank.map((t) => [t.id.replace('eb-ffff6666-', ''), t]));
      expect(Object.keys(by).sort()).toEqual(['edited', 'face', 'faceEdited', 'fresh', 'missing', 'recent']);
      expect(by.edited).toEqual(edited);
      expect(by.faceEdited).toEqual(faceEdited);
      expect(by.face).toEqual({ ...face, amount: 1000, originalAmount: 100, originalCurrency: 'EUR' });
      expect(by.recent).toMatchObject({ amount: 903, description: 'New text', category: 'travel' });
      expect(r.held).toBe(1); // the unknown currency holds back only itself
    }
  });

  it('saves the converted rows through POST /api/data, and refuses half a pair or junk', async () => {
    const save = async (row) => {
      const cur = await realFetch(`${base}/api/data`);
      const blob = await cur.json();
      return (await realFetch(`${base}/api/data`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': cur.headers.get('X-Data-Rev') },
        body: JSON.stringify({ ...blob, dailyTransactions: [{ id: 'eb-ffff6666-s', date: iso(2), description: 'x', amount: 1, account: 'ffff6666:u1', ...row }] }),
      })).status;
    };
    expect(await save({ originalAmount: 0.1, originalCurrency: 'EUR', replacedPending: '' })).toBe(200);
    for (const bad of [{ originalAmount: 1 }, { originalCurrency: 'EUR' }, { originalAmount: -1, originalCurrency: 'EUR' }, { originalAmount: '1', originalCurrency: 'EUR' }, { originalAmount: 1, originalCurrency: '<b>' }, { replacedPending: 1 }]) {
      expect(await save(bad), JSON.stringify(bad)).toBe(400);
    }
  });
});
