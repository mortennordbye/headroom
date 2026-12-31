import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fullFixture } from '../mcp/fixture';
import { excludedTransferIds } from '../src/lib/transferRules';

// The re-fetch of older bank rows (POST /api/bank/backfill) on the real app, with a
// throwaway DATA_DIR and a stubbed bank: from the bank's feed to the stored rows.
const require = createRequire(import.meta.url);
const realFetch = globalThis.fetch;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
const saved = { DATA_DIR: process.env.DATA_DIR, EB_APP_ID: process.env.EB_APP_ID };
const FIELDS = ['account', 'bank', 'accountNumber', 'counterpartyAccountNumber'];
const DAILY = '12345678903';
const SAVINGS = '12345678911';
let dir;
let server;
let base;
let bank;
let feeds; // account uid -> rows, or a status code to fail with
let asked;
let beforeAnswer; // runs before the bank answers

const connection = (over = {}) => ({
  id: 'aaaa1111-x', aspsp: 'Bank A', idPrefix: 'eb-aaaa1111-', session_id: 's1', last_sync: '2026-01-01T00:00:00.000Z',
  valid_until: new Date(Date.now() + 30 * 864e5).toISOString(), accounts_enriched: true, accounts_typed: true,
  accounts: [
    { uid: 'daily', name: 'Daily', currency: 'NOK', iban: DAILY, cash_account_type: 'CACC' },
    { uid: 'save', name: 'Savings', currency: 'NOK', iban: SAVINGS, cash_account_type: 'SVGS' },
  ],
  ...over,
});
const other = (over = {}) => connection({
  id: 'bbbb2222-x', aspsp: 'Bank B', idPrefix: 'eb-bbbb2222-', session_id: 's2',
  accounts: [{ uid: 'other', name: 'Other', currency: 'NOK', iban: '12345678938', cash_account_type: 'CACC' }], ...over,
});
const storeFile = () => path.join(dir, 'eb-session.json');
const link = (...connections) => fs.writeFileSync(storeFile(), JSON.stringify({ connections }));
/** One row as the bank sends it. `to` is the other party's account number. */
const raw = (ref, daysAgo, amount, text, { to, income = false, ...over } = {}) => ({
  ...(ref ? { entry_reference: ref } : {}), status: 'BOOK', booking_date: iso(daysAgo), credit_debit_indicator: income ? 'CRDT' : 'DBIT',
  transaction_amount: { currency: 'NOK', amount: String(amount) }, remittance_information: [text],
  ...(to ? { [income ? 'debtor_account' : 'creditor_account']: { bban: to } } : {}), ...over,
});
const row = (id, daysAgo, amount, text, over = {}) => ({ id, date: iso(daysAgo), description: text, amount, kind: 'expense', ...over });

const load = async () => {
  const res = await realFetch(`${base}/api/data`);
  return { blob: await res.json(), rev: Number(res.headers.get('X-Data-Rev')) };
};
const save = async (over) => {
  const { rev } = await load();
  const res = await realFetch(`${base}/api/data`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': String(rev) },
    body: JSON.stringify({ ...fullFixture(), deletedBankIds: [], deletedBankTombstones: [], ...over }),
  });
  expect(res.status).toBe(200);
};
/** Store rows with no bank reconcile: earlier rows go first, by a delete list. */
const store = async (rows, over = {}) => {
  const { blob } = await load();
  const old = (blob?.dailyTransactions ?? []).map((t) => t.id);
  await save({ dailyTransactions: [], deletedBankIds: old });
  await save({ dailyTransactions: rows, ...over });
  expect((await load()).blob.dailyTransactions).toEqual(rows);
};
const post = (url) => realFetch(`${base}${url}`, { method: 'POST', headers: { 'X-Headroom-Source': 'ui' } });
const backfill = async () => {
  const res = await post('/api/bank/backfill');
  expect(res.status).toBe(200);
  return res.json();
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hr-backfill-'));
  Object.assign(process.env, { DATA_DIR: dir, EB_APP_ID: '00000000-0000-4000-8000-000000000000' });
  delete require.cache[require.resolve('./bank.js')];
  delete require.cache[require.resolve('./index.js')];
  fs.writeFileSync(path.join(dir, 'eb-key.pem'), crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));
  bank = require('./bank.js');
  const app = require('./index.js');
  server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const m of ['warn', 'error', 'log']) vi.spyOn(console, m).mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url, init) => {
    const u = new URL(url);
    if (u.hostname === '127.0.0.1') return realFetch(url, init);
    if (u.hostname !== 'api.enablebanking.com') throw new Error(`unexpected host ${u.hostname}`);
    const uid = /^\/accounts\/([^/]+)\/transactions$/.exec(u.pathname)?.[1];
    if (!uid) throw new Error(`unexpected path ${u.pathname}`);
    asked.push([uid, u.searchParams.get('date_from'), u.searchParams.get('strategy')]);
    await beforeAnswer?.(uid);
    const feed = feeds[uid] ?? [];
    if (typeof feed === 'number') return { ok: false, status: feed, text: async () => '{}' };
    // Pages of three; the first is empty with a key, as Enable Banking says can happen.
    const page = u.searchParams.get('continuation_key');
    if (page === null) return { ok: true, status: 200, text: async () => JSON.stringify({ transactions: [], continuation_key: '0' }) };
    const from = Number(page);
    if (feed.failAfter !== undefined && from >= feed.failAfter) return { ok: false, status: 429, text: async () => '{}' };
    return { ok: true, status: 200, text: async () => JSON.stringify({ transactions: feed.slice(from, from + 3), continuation_key: from + 3 < feed.length ? String(from + 3) : null }) };
  }));
});
afterAll(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
  for (const [k, v] of Object.entries(saved)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});
beforeEach(() => {
  asked = [];
  feeds = {};
  beforeAnswer = undefined;
  link(connection());
});

describe('POST /api/bank/backfill', () => {
  it('fills in only the missing fields, keeps every edit, and makes the move a transfer', async () => {
    const rows = [
      { id: 'manual-1', date: iso(300), description: 'Cash', amount: 50, kind: 'expense' },
      // From before the number was stored, with its text, category and mark set by the user.
      row('eb-aaaa1111-r1', 300, 2000, 'To my savings', { account: 'aaaa1111:daily', category: 'other', categorySource: 'manual', segment: 'oneOff' }),
      // From before the account was stored.
      row('eb-aaaa1111-r2', 299, 500, 'Til: Savings'),
      row('eb-aaaa1111-r3', 200, 80, 'Shop', { account: 'aaaa1111:daily', bank: 'Bank A', accountNumber: DAILY }),
    ];
    await store(rows);
    feeds = {
      daily: [
        raw('r1', 300, 2000, 'Til: Savings', { to: SAVINGS }), raw('r2', 299, 500, 'Til: Savings', { to: SAVINGS }),
        raw('r3', 200, 80, 'Shop'), raw('never-stored', 250, 999, 'Not in the app'),
      ],
    };
    const before = fs.readFileSync(storeFile(), 'utf8');
    const r = await backfill();
    expect(asked[0]).toEqual(['daily', iso(300), 'longest']);
    const own = { account: 'aaaa1111:daily', bank: 'Bank A', accountNumber: DAILY, counterpartyAccountNumber: SAVINGS };
    expect(r.dailyTransactions).toEqual([rows[0], { ...rows[1], ...own }, { ...rows[2], ...own }, rows[3]]);
    expect(r.filled).toEqual([
      { id: rows[1].id, fields: ['bank', 'accountNumber', 'counterpartyAccountNumber'] }, { id: rows[2].id, fields: FIELDS },
    ]);
    expect([r.uncertain, r.rev - r.prevRev, r.banks]).toEqual([0, 1, [{ bank: 'Bank A', status: 'ok', from: iso(300) }]]);
    expect((await load()).blob.dailyTransactions).toEqual(r.dailyTransactions);
    // The connection store and the sync log are only read.
    expect(fs.readFileSync(storeFile(), 'utf8')).toBe(before);

    // A second run finds nothing more and writes nothing.
    const again = await backfill();
    expect([again.filled, again.rev]).toEqual([[], r.rev]);
    // One undo takes all of it back.
    expect((await post(`/api/history/${r.rev}/undo`)).status).toBe(200);
    expect((await load()).blob.dailyTransactions).toEqual(rows);
  });

  it('nets an older move once the savings account is known as an own account', async () => {
    const rows = [
      row('eb-aaaa1111-m1', 300, 500, 'Til: Savings'),
      row('eb-aaaa1111-s1', 5, 10, 'Interest', { kind: 'income', account: 'aaaa1111:save', bank: 'Bank A', accountNumber: SAVINGS }),
    ];
    await store(rows);
    feeds = { daily: [raw('m1', 300, 500, 'Til: Savings', { to: SAVINGS })] };
    expect([...excludedTransferIds(rows, [])]).toEqual([]);
    expect([...excludedTransferIds((await backfill()).dailyTransactions, [])]).toEqual(['eb-aaaa1111-m1']);
  });

  it('matches a row with an id in an older format only when it is the one of its kind on both sides', async () => {
    const rows = [
      row('eb-2025-1-0', 300, 100, 'Bus'), // one on each side
      row('eb-2025-2-0', 290, 44, 'Bus'), // the bank has two
      row('eb-2025-3-0', 280, 70, 'Kiosk'), row('eb-2025-3-1', 280, 70, 'Kiosk'), // two are stored
      row('eb-2025-4-0', 270, 60, 'My own text'), // the text was changed
      row('eb-aaaa1111-abc-old', 260, 90, 'Cafe', { account: 'aaaa1111:daily' }), // same format, another reference
      row('eb-2025-5-0', 250, 33, 'Gone'), // the bank no longer has it
    ];
    await store(rows);
    feeds = {
      daily: [
        raw('enc!!1', 300, 100, 'Bus'), raw('enc!!2', 290, 44, 'Bus'), raw('enc!!3', 290, 44, 'Bus'),
        raw('enc!!4', 280, 70, 'Kiosk'), raw('enc!!5', 270, 60, 'Bank text'), raw('abc-new', 260, 90, 'Cafe', { to: '12345678954' }),
      ],
    };
    const r = await backfill();
    expect(r.filled.map((f) => f.id)).toEqual(['eb-2025-1-0']);
    expect(r.uncertain).toBe(5);
    expect(r.dailyTransactions.slice(1)).toEqual(rows.slice(1));
  });

  it('counts a deleted row as stored, and never brings it back', async () => {
    const rows = [row('eb-2025-1-0', 300, 100, 'Bus')];
    const gone = { id: 'eb-2025-1-1', date: iso(300), amount: 100, description: 'Bus', kind: 'expense' };
    await store(rows, { deletedBankIds: [gone.id, 'eb-aaaa1111-enc!!9'], deletedBankTombstones: [gone] });
    feeds = { daily: [raw('enc!!1', 300, 100, 'Bus'), raw('enc!!9', 299, 5, 'Deleted by id')] };
    const r = await backfill();
    expect([r.filled, r.uncertain, r.dailyTransactions]).toEqual([[], 1, rows]);
  });

  it('does not take one account\'s row for another\'s', async () => {
    const fee = (over) => row('eb-aaaa1111-2025-1-0', 300, 49, 'Fee', over);
    link(connection(), other());
    // One reference, amount and text on two accounts: the row can be from either.
    await store([fee()]);
    feeds = { daily: [raw('2025-1-0', 300, 49, 'Fee')], save: [raw('2025-1-0', 300, 49, 'Fee')] };
    let r = await backfill();
    expect([r.filled, r.uncertain]).toEqual([[], 1]);
    // Of one account that is not linked any more, at another bank.
    await store([row('eb-9', 300, 49, 'Fee', { account: 'cccc3333:old', bank: 'Bank C' })]);
    feeds = { daily: [raw('enc!!1', 300, 49, 'Fee')] };
    r = await backfill();
    expect([r.filled, r.uncertain]).toEqual([[], 0]);
    // The id names bank B.
    await store([row('eb-bbbb2222-9', 300, 49, 'Fee')]);
    r = await backfill();
    expect(r.filled).toEqual([]);
  });

  it('does not trust a counter when two equal payments that day went to different accounts', async () => {
    await store([row('eb-aaaa1111-2025-1-0', 300, 500, 'Transfer', { account: 'aaaa1111:daily' })]);
    feeds = { daily: [raw('2025-1-0', 300, 500, 'Transfer', { to: SAVINGS }), raw('2025-1-1', 300, 500, 'Transfer', { to: '12345678954' })] };
    const r = await backfill();
    expect([r.filled, r.uncertain]).toEqual([[], 1]);
  });

  it('leaves a loan row without the account key until the account is known as a loan', async () => {
    const loan = { uid: 'loan', name: 'Loan', currency: 'NOK', iban: '12345678938', cash_account_type: 'LOAN' };
    link(connection({ accounts: [...connection().accounts, loan] }));
    const payment = row('eb-aaaa1111-l1', 300, 9000, 'Payment', { kind: 'income' });
    await store([payment]);
    feeds = { loan: [raw('l1', 300, 9000, 'Payment', { income: true })] };
    expect((await backfill()).filled).toEqual([]);
    await store([payment, row('eb-aaaa1111-l2', 5, 9000, 'Payment', { kind: 'income', account: 'aaaa1111:loan', accountType: 'LOAN', bank: 'Bank A' })]);
    expect((await backfill()).filled).toEqual([{ id: payment.id, fields: ['account', 'bank'] }]);
  });

  it('never makes a row that a save would then drop as a copy', async () => {
    // One payment stored under two reference formats; only the account key tells the app so.
    const rows = [row('eb-aaaa1111-2025-1-0', 300, 750, 'Rent'), row('eb-aaaa1111-enc!!1', 300, 750, 'Til: Landlord', { account: 'aaaa1111:daily' })];
    await store(rows);
    feeds = { daily: [raw('2025-1-0', 300, 750, 'Rent'), raw('enc!!1', 300, 750, 'Til: Landlord')] };
    const r = await backfill();
    expect([r.filled, r.uncertain, r.dailyTransactions]).toEqual([[], 2, rows]);
  });
});

describe('a bank that does not answer in full', () => {
  const rows = [
    row('eb-aaaa1111-r1', 300, 100, 'A', { account: 'aaaa1111:daily' }), row('eb-aaaa1111-r2', 299, 200, 'B', { account: 'aaaa1111:save' }),
    row('eb-bbbb2222-r3', 298, 300, 'C'), row('eb-2025-1-0', 297, 400, 'D'),
  ];
  beforeEach(async () => {
    link(connection(), other());
    await store(rows);
    feeds = {
      daily: [raw('r1', 300, 100, 'A'), raw('enc!!4', 297, 400, 'D')], save: [raw('r2', 299, 200, 'B')], other: [raw('r3', 298, 300, 'C')],
    };
  });

  it('uses what the others sent, and is unsure of a row that can be from the one that failed', async () => {
    const busy = [...feeds.save, raw('x', 200, 1, 'x'), raw('y', 200, 2, 'y'), raw('z', 200, 3, 'z')];
    busy.failAfter = 3; // the second page is refused
    feeds.save = busy;
    let r = await backfill();
    expect(r.filled.map((f) => f.id)).toEqual(['eb-aaaa1111-r1', 'eb-bbbb2222-r3']);
    expect(r.uncertain).toBe(1);
    expect(r.banks).toEqual([{ bank: 'Bank A', status: 'rateLimited', from: iso(300) }, { bank: 'Bank B', status: 'ok', from: iso(298) }]);
    // The next run takes the rest.
    feeds.save = [raw('r2', 299, 200, 'B')];
    r = await backfill();
    expect(r.filled.map((f) => f.id)).toEqual(['eb-aaaa1111-r2', 'eb-2025-1-0']);
  });

  it('stops asking a bank that is rate limited or has no consent, and goes on after another error', async () => {
    for (const [code, status, uids] of [[429, 'rateLimited', ['daily', 'other']], [403, 'relink', ['daily', 'other']], [500, 'failed', ['daily', 'save', 'other']]]) {
      asked = [];
      feeds.daily = code;
      const r = await backfill();
      expect(r.banks[0].status).toBe(status);
      expect([...new Set(asked.map((a) => a[0]))]).toEqual(uids);
    }
  });

  it('answers 409 with needsRelink when no bank has a consent, and leaves the store alone', async () => {
    link(connection({ valid_until: '2026-01-01T00:00:00.000Z' }));
    const before = fs.readFileSync(storeFile(), 'utf8');
    const res = await post('/api/bank/backfill');
    expect([res.status, (await res.json()).needsRelink]).toEqual([409, true]);
    expect(fs.readFileSync(storeFile(), 'utf8')).toBe(before);
    expect((await load()).blob.dailyTransactions).toEqual(rows);
  });

  it('needs the app header', async () => {
    expect((await realFetch(`${base}/api/bank/backfill`, { method: 'POST' })).status).toBe(403);
  });
});

describe('beside other work', () => {
  const missing = row('eb-aaaa1111-r1', 300, 100, 'A', { account: 'aaaa1111:daily' });

  it('asks the bank for nothing when no bank row misses a field', async () => {
    await store([{ ...missing, id: 'manual' }]);
    const r = await backfill();
    expect([asked, r.filled, r.banks]).toEqual([[], [], []]);
  });

  it('keeps an edit saved while the bank answers', async () => {
    await store([missing]);
    feeds = { daily: [raw('r1', 300, 100, 'A', { to: SAVINGS })] };
    beforeAnswer = async () => {
      beforeAnswer = undefined;
      const { blob, rev } = await load();
      await realFetch(`${base}/api/data`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Data-Rev': String(rev) },
        body: JSON.stringify({ ...blob, dailyTransactions: [{ ...missing, category: 'travel', categorySource: 'manual' }] }),
      });
    };
    expect((await backfill()).dailyTransactions[0]).toMatchObject({ category: 'travel', counterpartyAccountNumber: SAVINGS });
  });

  it('two runs at once are one, and a sync waits for it', async () => {
    await store([missing]);
    feeds = { daily: [raw('r1', 300, 100, 'A', { to: SAVINGS })] };
    beforeAnswer = () => new Promise((resolve) => { setTimeout(resolve, 60); });
    const [a, b, s] = await Promise.all([backfill(), backfill(), post('/api/bank/sync').then((r) => r.json())]);
    expect(b).toEqual(a);
    const order = asked.map(([, , strategy]) => strategy ?? 'sync');
    expect(order).toEqual([...order].sort()); // 'longest' before 'sync', never mixed
    expect(order.filter((x) => x === 'longest').length).toBe(4); // two accounts, two pages each, once
    expect(s.prevRev).toBe(a.rev);
  });
});

// Random ledgers and feeds: a few days, amounts and texts, so that equal payments,
// reused references, renamed rows and deleted rows meet all the time.
describe('random histories', () => {
  const rng = (seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const strip = (t) => Object.fromEntries(Object.entries(t).filter(([k]) => !FIELDS.includes(k)));

  it('change nothing but the four fields, and give a row only what its own payment or its only equal has', { timeout: 30_000 }, () => {
    const accounts = [
      { idPrefix: 'eb-aaaa1111-', account: 'aaaa1111:1', bank: 'Bank A', accountNumber: DAILY },
      { idPrefix: 'eb-aaaa1111-', account: 'aaaa1111:2', bank: 'Bank A', accountNumber: SAVINGS },
      { idPrefix: 'eb-', account: 'legacy:3', bank: 'Bank B', accountNumber: '12345678938' },
    ];
    let filledRows = 0;
    let uncertainRows = 0;
    for (let seed = 1; seed <= 1500; seed += 1) {
      const rand = rng(seed);
      const pick = (list) => list[Math.floor(rand() * list.length)];
      const truth = new Map(); // stored id -> the payment it is
      const existing = [];
      const deletedIds = [];
      const tombstones = [];
      const incoming = [];
      accounts.forEach((a, k) => {
        const feed = [];
        const counter = {};
        for (let i = 0; i < 6; i += 1) {
          const day = 300 + Math.floor(rand() * 3);
          counter[day] = (counter[day] ?? -1) + 1;
          const numeric = `${iso(day)}-${counter[day]}`;
          const ref = pick([numeric, `enc!!${seed}-${k}-${i}`, null]);
          feed.push({ numeric, tx: raw(ref, day, pick([50, 100]), pick(['Bus', 'Til: X']), { income: rand() < 0.3, to: pick([undefined, SAVINGS, DAILY, '12345678954']) }) });
        }
        const mapped = bank.mapEBTransactions(feed.map((f) => f.tx), { ...a, includePending: true });
        mapped.forEach((t, i) => {
          if (rand() < 0.9) incoming.push(t); // else the bank no longer has it
          if (rand() < 0.2) return; // never stored
          let x = { ...t };
          if (rand() < 0.3) x.id = `${a.idPrefix}${feed[i].numeric}`; // the older format
          if (rand() < 0.5) delete x.counterpartyAccountNumber;
          if (rand() < 0.5) { delete x.accountNumber; delete x.counterpartyAccountNumber; }
          if (rand() < 0.4) x = strip(x);
          if (existing.some((e) => e.id === x.id) || deletedIds.includes(x.id)) return;
          if (rand() < 0.15) { deletedIds.push(x.id); tombstones.push(x); return; }
          if (rand() < 0.15) x.description = 'Renamed';
          if (rand() < 0.1) x.amount = 12;
          if (rand() < 0.3) { x.category = 'travel'; x.categorySource = 'manual'; }
          truth.set(x.id, t);
          existing.push(x);
        });
      });
      existing.push(row('manual', 300, 50, 'Bus'));
      const before = structuredClone(existing);
      const opts = { deletedIds, tombstones, prefixes: ['eb-aaaa1111-', 'eb-'], linkedAccounts: accounts.map((a) => a.account), unanswered: [] };
      const r = bank.backfillRows(existing, incoming, opts);
      expect(existing).toEqual(before);
      expect(r.rows.map(strip)).toEqual(before.map(strip));
      r.rows.forEach((t, i) => {
        for (const f of FIELDS) if (before[i][f]) expect(t[f]).toBe(before[i][f]);
      });
      expect(r.rows.at(-1)).toEqual(before.at(-1));
      expect(r.filled.map((f) => f.id)).toEqual(r.rows.filter((t, i) => JSON.stringify(t) !== JSON.stringify(before[i])).map((t) => t.id));
      for (const { id, fields } of r.filled) {
        const got = r.rows.find((t) => t.id === id);
        // Its own payment when the bank sent that one, else an equal one no other row has.
        const own = truth.get(id);
        const source = incoming.includes(own) ? [own] : incoming.filter((t) => t.date === own.date && t.amount === own.amount && t.kind === own.kind && t.description === own.description);
        expect(source.some((t) => fields.every((f) => t[f] === got[f])), `seed ${seed} ${id} ${JSON.stringify(got)}`).toBe(true);
      }
      // A save drops no row that it kept before.
      const saved_ = (txs) => bank.evictSupersededPending(bank.dropMixedFormatTwins(bank.dropStaleBareTwins(txs, opts.prefixes))).map((t) => t.id);
      expect(saved_(r.rows)).toEqual(expect.arrayContaining(saved_(before)));
      // Again: nothing more.
      expect(bank.backfillRows(r.rows, incoming, opts).rows.map(strip)).toEqual(before.map(strip));
      filledRows += r.filled.length;
      uncertainRows += r.uncertain;
    }
    expect(filledRows).toBeGreaterThan(3000);
    expect(uncertainRows).toBeGreaterThan(500);
  });
});
