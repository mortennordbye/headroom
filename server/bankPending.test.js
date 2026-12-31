import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import * as client from '../src/lib/bankDedup';
import bank from './bank.js';

// Equal payments on one account (the same bus ticket every day), from the bank's
// feed through the merge, day by day. The bank gives a payment one id while it is
// pending and another when it is booked.
const DAY = 864e5;
const START = Date.parse('2026-04-01T12:00:00Z');
const iso = (n) => new Date(START + n * DAY).toISOString().slice(0, 10);
const opts = { idPrefix: 'eb-abab1212-', account: 'abab1212:1', includePending: true };
const raw = (ref, n, status, over = {}) => ({
  entry_reference: ref, status, booking_date: iso(n), credit_debit_indicator: 'DBIT',
  transaction_amount: { currency: 'NOK', amount: '44' }, creditor: { name: 'Bus' }, ...over,
});
const P = (k, n, over) => raw(`p${k}`, n, 'PDNG', over);
const B = (k, n, over) => raw(`b${k}`, n, 'BOOK', over);
const ids = (rows) => rows.map((t) => t.id.replace('eb-abab1212-', '')).sort();
const mark = (rows, ref) => rows.map((t) => (t.id.endsWith(`-${ref}`) ? { ...t, category: `mine-${ref}`, categorySource: 'manual' } : t));
const categoryOf = (rows, ref) => rows.find((t) => t.id.endsWith(`-${ref}`))?.category;

let ledger;
const sync = (n, feed) => {
  vi.setSystemTime(START + n * DAY);
  ledger = bank.mergeTransactions(ledger, bank.mapEBTransactions(feed, opts));
  return ids(ledger);
};
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); ledger = []; });
afterEach(() => vi.useRealTimers());

describe('the same bus ticket two days in a row', () => {
  it('shows the second one while it is pending, and keeps each category on its own payment', () => {
    sync(0, [P(1, 0)]);
    ledger = mark(ledger, 'p1');
    expect(sync(1, [B(1, 1), P(2, 1)])).toEqual(['b1', 'p2']);
    ledger = mark(ledger, 'p2');
    expect(sync(1, [B(1, 1), P(2, 1)])).toEqual(['b1', 'p2']);
    expect(sync(2, [B(1, 1), B(2, 2)])).toEqual(['b1', 'b2']);
    expect([categoryOf(ledger, 'b1'), categoryOf(ledger, 'b2')]).toEqual(['mine-p1', 'mine-p2']);
  });

  it('shows it also when the first one was never seen as pending, or booked under its own id', () => {
    sync(0, [B(1, 0), P(3, 0, { transaction_amount: { currency: 'NOK', amount: '60' } })]);
    expect(sync(1, [B(1, 0), P(2, 1), raw('p3', 1, 'BOOK', { transaction_amount: { currency: 'NOK', amount: '60' } })])).toEqual(['b1', 'p2', 'p3']);
    expect(sync(2, [B(1, 0), P(2, 1), raw('p3', 1, 'BOOK', { transaction_amount: { currency: 'NOK', amount: '60' } }), P(4, 2, { transaction_amount: { currency: 'NOK', amount: '60' } })]))
      .toEqual(['b1', 'p2', 'p3', 'p4']);
  });

  it('keeps hiding a pending row the bank still sends after it booked', () => {
    sync(0, [P(1, 0)]);
    for (const n of [1, 2, 3]) expect(sync(n, [P(1, 0), B(1, 1)])).toEqual(['b1']);
  });

  it('takes the pending row with the same text first', () => {
    const shop = (name) => ({ creditor: { name } });
    sync(0, [P(1, 0, shop('Kiosk')), P(2, 0, shop('Bakery'))]);
    expect(sync(1, [B(2, 1, shop('Bakery')), P(1, 0, shop('Kiosk'))])).toEqual(['b2', 'p1']);
  });

  it('writes nothing new when the same rows come again', () => {
    sync(0, [P(1, 0)]);
    sync(1, [B(1, 1), P(2, 1)]);
    const before = JSON.stringify(ledger);
    sync(1, [B(1, 1), P(2, 1)]);
    expect(JSON.stringify(ledger)).toBe(before);
  });
});

describe('a pending row that never books', () => {
  it('goes when its booking can no longer come, and its category goes nowhere', () => {
    sync(0, [P(1, 0)]);
    sync(1, [B(1, 1), P(2, 1)]);
    ledger = mark(ledger, 'p2');
    expect(sync(8, [])).toEqual(['b1', 'p2']);
    expect(sync(9, [])).toEqual(['b1']);
    expect(categoryOf(ledger, 'b1')).toBeUndefined();
  });

  it('goes at once when the bank cancels it', () => {
    sync(0, [P(1, 0)]);
    sync(1, [B(1, 1), P(2, 1)]);
    expect(sync(2, [B(1, 1), raw('p2', 1, 'CNCL')])).toEqual(['b1']);
  });
});

it('a booked row from before the field takes one equal pending row, as before', () => {
  ledger = [{ id: 'eb-abab1212-b1', date: iso(0), description: 'Bus', amount: 44, kind: 'expense', account: opts.account }];
  expect(sync(1, [P(2, 1)])).toEqual(['b1']);
  expect(ledger[0].replacedPending).toBe('eb-abab1212-p2');
  expect(sync(2, [P(2, 1), P(3, 2)])).toEqual(['b1', 'p3']);
});

it('the tagged twin of a booked row takes over the pending row it replaced', () => {
  const acc = { creditor: { name: 'Bus' } };
  sync(0, [raw('p1', 0, 'PDNG', acc)]);
  sync(1, [raw('2026-04-02-0', 1, 'BOOK', acc)]);
  const tagged = raw('enc!!QQ', 1, 'BOOK', { creditor: { name: 'Bus company, full text' } });
  expect(sync(2, [tagged, raw('p1', 0, 'PDNG', acc), P(2, 2)])).toEqual(['enc!!QQ', 'p2']);
  expect(ledger[0].replacedPending).toBe('eb-abab1212-p1');
});

// Random weeks of equal payments. A payment books in the order it was made, under
// a new id, and the bank can still send its pending row for a while.
describe('random weeks', () => {
  const rng = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it.each([false, true])('shows every payment once, with its own category (some never book: %s)', (someNeverBook) => {
    for (let seed = 1; seed <= 400; seed += 1) {
      const rand = rng(seed);
      const lag = Math.floor(rand() * 4);
      const linger = Math.floor(rand() * 3);
      const euro = rand() < 0.3;
      const payments = [];
      const marked = new Set();
      ledger = [];
      for (let n = 0; n < 24; n += 1) {
        // The last days are quiet, so a row that never books has time to go.
        if (n < 14 && rand() < 0.7) payments.push({ k: payments.length, made: n, books: someNeverBook && rand() < 0.3 ? null : n + lag });
        const booked = (p) => p.books !== null && p.books <= n;
        const pendingNow = (p) => (p.books === null ? n - p.made <= 1 : n < p.books + linger);
        const cur = euro ? { transaction_amount: { currency: 'EUR', amount: '44' } } : {};
        const feed = payments.flatMap((p) => [
          ...(booked(p) ? [B(p.k, p.books, cur)] : []),
          ...(pendingNow(p) && !(p.books === p.made) ? [P(p.k, p.made, cur)] : []),
        ]).sort(() => rand() - 0.5);
        vi.setSystemTime(START + n * DAY);
        const priced = bank.withNokAmounts(bank.mapEBTransactions(feed, opts), new Map(euro ? payments.flatMap((p) => [[`EUR|${iso(p.made)}`, 10 + p.made / 10], [`EUR|${iso(p.books ?? 0)}`, 10 + (p.books ?? 0) / 10]]) : []));
        const input = [...ledger, ...priced.filter((t) => !ledger.some((x) => x.id === t.id)).map((t) => ({ ...t, fx: undefined }))];
        expect(bank.evictSupersededPending(input)).toEqual(client.evictSupersededPending(input));
        ledger = bank.mergeTransactions(ledger, priced);

        const at = `seed ${seed}, day ${n}`;
        const have = ids(ledger);
        expect(new Set(have).size, at).toBe(have.length);
        for (const p of payments) {
          if (booked(p)) expect(have, at).toContain(`b${p.k}`);
          else if (!someNeverBook && pendingNow(p)) expect(have, at).toContain(`p${p.k}`);
          if (!someNeverBook && booked(p)) expect(have, at).not.toContain(`p${p.k}`);
        }
        if (!someNeverBook) {
          for (const p of payments) if (booked(p)) expect(categoryOf(ledger, `b${p.k}`), at).toBe(marked.has(p.k) ? `mine-p${p.k}` : undefined);
          for (const p of payments) {
            if (!booked(p) && !marked.has(p.k) && have.includes(`p${p.k}`) && rand() < 0.4) { ledger = mark(ledger, `p${p.k}`); marked.add(p.k); }
          }
        }
        // Saving and loading runs the same clean-up again and must change nothing.
        expect(client.evictSupersededPending(ledger), at).toEqual(ledger);
      }
      // As before: a pending row only stays when no equal booked row is near it.
      const near = (p) => payments.some((q) => q.books !== null && Math.abs(q.books - p.made) <= 6);
      expect(ids(ledger), `seed ${seed}`).toEqual([
        ...payments.filter((p) => p.books !== null).map((p) => `b${p.k}`),
        ...payments.filter((p) => p.books === null && !near(p)).map((p) => `p${p.k}`),
      ].sort());
    }
  }, 30_000);
});
