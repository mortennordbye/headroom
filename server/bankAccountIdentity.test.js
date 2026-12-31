import { describe, it, expect, afterAll, afterEach, vi } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { addDeletedBankTombstones } from '../src/lib/bankDedup';

// The whole path of a bank row (link, fetch, merge) on a throwaway DATA_DIR with
// a stubbed bank, where two accounts use the same references and every link
// gives them new uids. bank.js reads its settings when it loads, so set them first.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'headroom-identity-'));
process.env.DATA_DIR = dir;
process.env.EB_APP_ID = '00000000-0000-4000-8000-000000000000';
const bank = createRequire(import.meta.url)('./bank.js');
const file = (name) => path.join(dir, name);
const readStore = () => JSON.parse(fs.readFileSync(file('eb-session.json'), 'utf8'));
fs.writeFileSync(file('eb-key.pem'), crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }));

// Every bank call decrypts the key and signs a token: too slow for the random test.
vi.spyOn(crypto, 'scryptSync').mockReturnValue(Buffer.alloc(32, 1));
vi.spyOn(crypto, 'sign').mockReturnValue(Buffer.from('signature'));

afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
afterEach(() => { vi.unstubAllGlobals(); fs.rmSync(file('eb-session.json'), { force: true }); });

const ID = 'aaaa1111-x';
const IBAN = { a: 'NO1211112222333', b: 'NO3444445555666', c: 'NO5677778888999' };

// `euro`: that account's payments are in EUR; `rate`: today's rate, or null when it can't be had.
function world({ iban = true, euro = null } = {}) {
  let uidNo = 0;
  let sessionNo = 0;
  let shared = {}; // uid -> account name, for the current session
  const w = { rate: null, held: [], payments: [], silent: new Set(), ledger: [], deletedIds: [], tombstones: [] };
  const inline = () => Object.entries(shared).map(([uid, name]) => ({ uid, ...(iban ? { account_id: { iban: IBAN[name] } } : {}) }));
  const ebTx = (p) => ({
    entry_reference: p.ref, status: 'BOOK', booking_date: p.date, credit_debit_indicator: 'DBIT',
    transaction_amount: { currency: p.account === euro ? 'EUR' : 'NOK', amount: String(p.amount) }, creditor: { name: 'Shop' },
  });
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const [, kind, uid, what] = new URL(url).pathname.split('/');
    let body = {};
    if (kind === 'sessions') body = { session_id: `s${sessionNo}`, accounts: inline() };
    else if (what === 'transactions') {
      const name = shared[uid];
      body = { transactions: w.silent.has(name) ? [] : w.payments.filter((p) => p.account === name).map(ebTx) };
    }
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  }));
  w.link = async (names) => {
    sessionNo += 1;
    shared = Object.fromEntries(names.map((n) => [`u${uidNo += 1}`, n]));
    w.shared = names;
    fs.writeFileSync(file('eb-pending.json'), JSON.stringify({
      state: 's', aspspName: 'Bank', connectionId: ID, idPrefix: 'eb-aaaa1111-', validUntil: new Date(Date.now() + 30 * 864e5).toISOString(),
    }));
    await bank.finishLink('code', 's');
  };
  w.remove = ({ beforeUpgrade = false } = {}) => {
    bank.removeConnection(ID);
    if (!beforeUpgrade) return;
    const store = readStore();
    for (const r of store.removed) delete r.known_accounts;
    fs.writeFileSync(file('eb-session.json'), JSON.stringify(store));
  };
  w.sync = async () => {
    const { rows, linkedAccounts, windows } = await bank.fetchMappedTransactions();
    const priced = bank.withNokAmounts(rows, new Map(w.rate ? [['EUR|2026-04-06', w.rate]] : []));
    w.held = [];
    w.ledger = bank.mergeTransactions(w.ledger, priced, w.deletedIds, w.tombstones, bank.connectionPrefixes(), linkedAccounts, w.held, windows);
  };
  w.pay = (account, ref, amount) => w.payments.push({ account, ref, amount, date: '2026-04-06' });
  w.mark = (amount) => { w.ledger = w.ledger.map((t) => (t.amount === amount ? { ...t, category: `mine-${amount}`, categorySource: 'manual' } : t)); };
  w.drop = (amount) => {
    const gone = w.ledger.filter((t) => t.amount === amount);
    w.deletedIds = [...w.deletedIds, ...gone.map((t) => t.id)];
    w.tombstones = addDeletedBankTombstones(w.tombstones, gone);
    w.ledger = w.ledger.filter((t) => t.amount !== amount);
  };
  w.view = () => w.ledger.map((t) => [t.amount, t.category]).sort((x, y) => x[0] - y[0]);
  return w;
}

describe.each([true, false])('two accounts with one reference, account numbers: %s', (iban) => {
  const start = async () => {
    const w = world({ iban });
    w.pay('a', '1', 100);
    w.pay('b', '1', 200);
    await w.link(['a', 'b']);
    await w.sync();
    w.mark(200);
    return w;
  };
  const both = [[100, undefined], [200, 'mine-200']];

  it('a bank removed before the upgrade and added again', async () => {
    const w = await start();
    // Before the upgrade only the last account's row was stored, under the plain id.
    w.ledger = w.ledger.filter((t) => t.amount === 200).map((t) => ({ ...t, id: 'eb-aaaa1111-1' }));
    w.remove({ beforeUpgrade: true });
    await w.link(['a', 'b']);
    await w.sync();
    expect(w.view()).toEqual(both);
    w.drop(200);
    w.remove({ beforeUpgrade: true });
    await w.link(['b', 'a']);
    await w.sync();
    expect(w.view()).toEqual([[100, undefined]]);
  });

  it.each([[['a']], [[]], [['b']]])('a link that shares only %j, then one that shares both', async (part) => {
    const w = await start();
    await w.link(part);
    await w.sync();
    expect(w.view()).toEqual(both);
    await w.link(['a', 'b']);
    await w.sync();
    expect(w.view()).toEqual(both);
  });

  it('removed, added again with no accounts, then linked with both', async () => {
    const w = await start();
    const keys = () => bank.getStatus().connections[0].accounts.map((a) => a.key).sort();
    const before = keys();
    w.remove();
    await w.link([]);
    await w.link(['b', 'a']);
    if (iban) expect(keys()).toEqual(before);
    await w.sync();
    expect(w.view()).toEqual(both);
  });
});

// Every payment has its own amount, so the ledger can be checked row by row.
describe('random histories', () => {
  const rng = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it('never loses, repeats, revives or mislabels a payment', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (let seed = 1; seed <= 100; seed += 1) {
      fs.rmSync(file('eb-session.json'), { force: true });
      const rand = rng(seed);
      const some = (list) => list.filter(() => rand() < 0.5).sort(() => rand() - 0.5);
      const pick = (list) => list[Math.floor(rand() * list.length)];
      const w = world({ iban: seed % 2 === 0 });
      const names = ['a', 'b', 'c'];
      const seen = new Map(); // amount -> category, for every payment that must be in the ledger
      const deleted = new Set();
      const log = [];
      let amount = 0;
      await w.link(names);
      for (let step = 0; step < 14; step += 1) {
        const op = pick(['pay', 'pay', 'mark', 'drop', 'relink', 'readd', 'silent']);
        log.push(op);
        if (op === 'pay') {
          const [account, ref] = [pick(names), pick(['1', '2', 'enc!!A'])];
          if (!w.payments.some((p) => p.account === account && p.ref === ref)) w.pay(account, ref, amount += 10);
        } else if (op === 'mark' && seen.size) {
          const n = pick([...seen.keys()]);
          w.mark(n);
          seen.set(n, `mine-${n}`);
        } else if (op === 'drop' && seen.size) {
          const n = pick([...seen.keys()]);
          w.drop(n);
          seen.delete(n);
          deleted.add(n);
        } else if (op === 'relink') await w.link(some(names));
        else if (op === 'readd') {
          w.remove({ beforeUpgrade: rand() < 0.5 });
          await w.link(rand() < 0.3 ? [] : some(names));
        }
        w.silent = new Set(op === 'silent' ? some(names) : []);
        await w.sync();
        for (const p of w.payments) {
          if (w.shared.includes(p.account) && !w.silent.has(p.account) && !deleted.has(p.amount) && !seen.has(p.amount)) seen.set(p.amount, undefined);
        }
        expect(w.view(), `seed ${seed}: ${log.join(', ')}`).toEqual([...seen].sort((x, y) => x[0] - y[0]));
      }
    }
  }, 30_000);

  // Account c is in euro and the rate changes or is missing on every sync. A
  // payment is stored the first time it has a rate, and keeps those kroner.
  it('keeps the kroner of a payment in euro, whatever the rate does', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    for (let seed = 1; seed <= 100; seed += 1) {
      fs.rmSync(file('eb-session.json'), { force: true });
      const rand = rng(seed);
      const some = (list) => list.filter(() => rand() < 0.5).sort(() => rand() - 0.5);
      const pick = (list) => list[Math.floor(rand() * list.length)];
      const w = world({ iban: seed % 2 === 0, euro: 'c' });
      const mine = (t) => t.originalAmount ?? t.amount;
      const expected = new Map(); // bank amount -> [kroner, category]
      const log = [];
      let amount = 0;
      await w.link(['a', 'b', 'c']);
      for (let step = 0; step < 14; step += 1) {
        const op = pick(['pay', 'pay', 'pay', 'mark', 'relink', 'silent']);
        w.rate = pick([null, 10, 11.5, 12]);
        log.push(`${op}@${w.rate}`);
        if (op === 'pay') {
          const [account, ref] = [pick(['a', 'b', 'c', 'c']), pick(['1', '2', 'enc!!A'])];
          if (!w.payments.some((p) => p.account === account && p.ref === ref)) w.pay(account, ref, amount += 10);
        } else if (op === 'mark' && expected.size) {
          const n = pick([...expected.keys()]);
          w.ledger = w.ledger.map((t) => (mine(t) === n ? { ...t, category: `mine-${n}`, categorySource: 'manual' } : t));
          expected.set(n, [expected.get(n)[0], `mine-${n}`]);
        } else if (op === 'relink') await w.link(some(['a', 'b', 'c']));
        w.silent = new Set(op === 'silent' ? some(['a', 'b', 'c']) : []);
        await w.sync();
        const waiting = [];
        for (const p of w.payments) {
          if (!w.shared.includes(p.account) || w.silent.has(p.account) || expected.has(p.amount)) continue;
          if (p.account !== 'c') expected.set(p.amount, [p.amount, undefined]);
          else if (w.rate) expected.set(p.amount, [p.amount * w.rate, undefined]);
          else waiting.push(p.amount);
        }
        const at = `seed ${seed}: ${log.join(', ')}`;
        const byAmount = (x, y) => x[0] - y[0];
        expect(w.ledger.map((t) => [mine(t), [t.amount, t.category]]).sort(byAmount), at).toEqual([...expected].sort(byAmount));
        expect(w.held.map(mine).sort(), at).toEqual(waiting.sort());
      }
    }
  }, 30_000);
});
