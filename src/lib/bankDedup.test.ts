import { describe, it, expect } from 'vitest';
import type { DailyTransaction } from '../context/FinanceContext';
import serverBank from '../../server/bank.js';
import type { MappedTransaction } from '../../server/bank';
import { dedupeBankTransactions, evictSupersededPending, dropMixedFormatTwins, addDeletedBankTombstones, forgetRestoredBankRows } from './bankDedup';

const tx = (over: Partial<DailyTransaction>): DailyTransaction => ({
  id: 'x', date: '2026-06-28', description: 'REMA 1000', amount: 100, kind: 'expense', ...over,
});

describe('dedupeBankTransactions', () => {
  it('drops a legacy bare row when a prefixed twin exists, keeping the prefixed one', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-3600000001', amount: 77.3 }),
      tx({ id: 'eb-dddd4444-3600000001', amount: 77.3, account: 'dddd4444:acc', bank: 'Bank Norwegian' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('eb-dddd4444-3600000001');
    expect(out[0].account).toBe('dddd4444:acc');
  });

  it('gives the same result on a second run when one prefixed row has two legacy rows', () => {
    const once = dedupeBankTransactions([
      tx({ id: 'eb-9' }), tx({ id: 'eb-9--0000000077' }), tx({ id: 'eb-aaaa1111-9', account: 'aaaa1111:a' }),
    ]);
    expect(dedupeBankTransactions(once)).toEqual(once);
    expect(once.map((t) => t.id)).toEqual(['eb-aaaa1111-9']);
  });

  it('takes two spellings of one account number for one account', () => {
    for (const accountNumber of ['1111.22.22333', 'NO12 1111 2222 333']) {
      const out = dedupeBankTransactions([
        tx({ id: 'eb-9', accountNumber }), tx({ id: 'eb-aaaa1111-9', account: 'aaaa1111:a', accountNumber: '11112222333' }),
      ]);
      expect(out.map((t) => t.id)).toEqual(['eb-aaaa1111-9']);
    }
  });

  it('reads only ten digits after the double dash as account digits', () => {
    const rows = [tx({ id: 'eb-R--1' }), tx({ id: 'eb-aaaa1111-R', account: 'aaaa1111:a' })];
    expect(dedupeBankTransactions(rows)).toEqual(rows);
  });

  it('keeps a legacy row when another bank only reuses its reference', () => {
    const rows = [
      tx({ id: 'eb-2026-06-28-0', amount: 500, account: 'legacy:a', category: 'housing', categorySource: 'manual' }),
      tx({ id: 'eb-dddd4444-2026-06-28-0', amount: 77.3, account: 'dddd4444:b' }),
      tx({ id: 'eb-2026-06-29-0', amount: 90, kind: 'income', account: 'legacy:a' }),
      tx({ id: 'eb-dddd4444-2026-06-29-0', amount: 90, account: 'dddd4444:b' }),
    ];
    expect(dedupeBankTransactions(rows)).toEqual(rows);
  });

  it('NEVER merges two different prefixed connections that reuse an entry_reference', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-aaaa1111-ref-1', account: 'aaaa1111:a' }),
      tx({ id: 'eb-bbbb2222-ref-1', account: 'bbbb2222:b' }),
    ]);
    expect(out).toHaveLength(2);
  });

  it('rescues a manual category from the dropped bare twin onto its survivor', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-999', category: 'groceries', categorySource: 'manual' }),
      tx({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc', category: 'other', categorySource: 'auto' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('eb-aaaaaaaa-999');
    expect(out[0].category).toBe('groceries');
    expect(out[0].categorySource).toBe('manual');
  });

  it('rescues a segment from the dropped bare twin onto its survivor', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-999', segment: 'oneOff' }),
      tx({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].segment).toBe('oneOff');
  });

  it("carries an outlay opt-out from the dropped bare twin, and it wins over a rule's open outlay", () => {
    const [plain] = dedupeBankTransactions([
      tx({ id: 'eb-999', outlayOptOut: true }),
      tx({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc' }),
    ]);
    expect(plain.outlayOptOut).toBe(true);
    const [ruled] = dedupeBankTransactions([
      tx({ id: 'eb-999', outlayOptOut: true }),
      tx({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc', segment: 'outlay' }),
    ]);
    expect(ruled.segment).toBeUndefined();
    expect(ruled.outlayOptOut).toBe(true);
  });

  it('keeps a legacy bare row that has no prefixed twin', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-onlylegacy' }),
      tx({ id: 'eb-cccc3333-other', account: 'cccc3333:acc' }),
    ]);
    expect(out).toHaveLength(2);
  });

  it('keeps genuinely distinct transactions and manual rows; is idempotent', () => {
    const clean = [tx({ id: 'eb-cccc3333-1', account: 'cccc3333:acc' }), tx({ id: 'manual-2' }), tx({ id: 'manual-3' })];
    expect(dedupeBankTransactions(clean)).toHaveLength(3);
    expect(dedupeBankTransactions(dedupeBankTransactions(clean))).toHaveLength(3);
  });

  // A legacy bare ref can itself start with 8 hex chars + '-'. The 8-hex segment
  // only counts as a connection prefix when a known connection has it.
  it('treats eb-<8hex>-<rest> as bare when no connection has that prefix', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-deadbeef-5678' }),
      tx({ id: 'eb-5678' }),
    ]);
    expect(out.map((t) => t.id)).toEqual(['eb-deadbeef-5678', 'eb-5678']);
  });

  it('drops the bare twin of a legacy ref that starts with 8 hex chars + "-"', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-deadbeef-5678' }),
      tx({ id: 'eb-aaaa1111-deadbeef-5678', account: 'aaaa1111:acc' }),
    ]);
    expect(out.map((t) => t.id)).toEqual(['eb-aaaa1111-deadbeef-5678']);
  });

  it('still reads a real prefixed id as prefixed, known from its account key', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-a1b2c3d4-5678', account: 'a1b2c3d4:acc' }),
      tx({ id: 'eb-5678' }),
    ]);
    expect(out.map((t) => t.id)).toEqual(['eb-a1b2c3d4-5678']);
  });

  it('still reads a real prefixed id as prefixed, known from a connection prefix', () => {
    const out = dedupeBankTransactions([
      tx({ id: 'eb-a1b2c3d4-5678' }),
      tx({ id: 'eb-5678' }),
    ], ['eb-a1b2c3d4-']);
    expect(out.map((t) => t.id)).toEqual(['eb-a1b2c3d4-5678']);
  });
});

// Twin of evictSupersededPending in server/bank.js — these mirror the cases in
// bank.test.ts so the two implementations stay in lockstep.
describe('evictSupersededPending', () => {
  const p = (over: Partial<DailyTransaction>): DailyTransaction => ({
    id: 'p', date: '2026-04-05', description: 'REMA 1000', amount: 249.9, kind: 'expense', account: 'a:1', pending: true, ...over,
  });
  const b = (over: Partial<DailyTransaction>): DailyTransaction => ({
    id: 'b', date: '2026-04-06', description: 'REMA 1000', amount: 249.9, kind: 'expense', account: 'a:1', ...over,
  });

  it('drops a pending row superseded by a booked twin', () => {
    expect(evictSupersededPending([p({}), b({})]).map((t) => t.id)).toEqual(['b']);
  });

  it("rescues a pending row's segment onto the booked twin, never over the twin's own", () => {
    expect(evictSupersededPending([p({ segment: 'transfer' }), b({})])[0].segment).toBe('transfer');
    expect(evictSupersededPending([p({ segment: 'transfer' }), b({ segment: 'oneOff' })])[0].segment).toBe('oneOff');
  });

  it('carries an outlay opt-out from the pending row to its booked twin', () => {
    const [row] = evictSupersededPending([p({ outlayOptOut: true }), b({ segment: 'outlay' })]);
    expect(row.id).toBe('b');
    expect(row.segment).toBeUndefined();
    expect(row.outlayOptOut).toBe(true);
    // A refunded outlay on the twin is the user's too: kept.
    const refund = { month: '2026-04', source: 'manual' as const };
    expect(evictSupersededPending([p({ outlayOptOut: true }), b({ segment: 'outlay', outlayRefund: refund })])[0].segment).toBe('outlay');
  });

  it("carries an outlay's refunded mark from the pending row to its booked twin", () => {
    const refund = { month: '2026-04', source: 'manual' as const };
    const [row] = evictSupersededPending([p({ segment: 'outlay', outlayRefund: refund }), b({})]);
    expect(row.segment).toBe('outlay');
    expect(row.outlayRefund).toEqual(refund);
    // The booked twin already an outlay (an outlay rule at sync) still takes the mark.
    expect(evictSupersededPending([p({ segment: 'outlay', outlayRefund: refund }), b({ segment: 'outlay' })])[0].outlayRefund).toEqual(refund);
    // A twin the user set to something else keeps its own segment and gets no mark.
    expect(evictSupersededPending([p({ segment: 'outlay', outlayRefund: refund }), b({ segment: 'oneOff' })])[0].outlayRefund).toBeUndefined();
  });

  it('keeps a pending row with no booked twin, and is a no-op without pending rows', () => {
    expect(evictSupersededPending([p({})]).map((t) => t.id)).toEqual(['p']);
    const booked = [b({ id: 'b1' }), b({ id: 'b2', amount: 10 })];
    expect(evictSupersededPending(booked)).toBe(booked);
  });

  it('does not evict on differing amount, account, or far-apart dates', () => {
    expect(evictSupersededPending([p({}), b({ amount: 250 })])).toHaveLength(2);
    expect(evictSupersededPending([p({}), b({ account: 'a:2' })])).toHaveLength(2);
    expect(evictSupersededPending([p({}), b({ date: '2026-04-20' })])).toHaveLength(2);
  });

  it('rescues a manual category from the dropped pending row onto its survivor', () => {
    const out = evictSupersededPending([p({ category: 'groceries', categorySource: 'manual' }), b({})]);
    expect(out).toHaveLength(1);
    expect(out[0].category).toBe('groceries');
    expect(out[0].categorySource).toBe('manual');
  });
});

describe('dropMixedFormatTwins', () => {
  const row = (over: Partial<DailyTransaction>) => tx({ date: '2026-03-02', amount: 1234.5, kind: 'income', account: 'cccc3333:1', ...over });
  const numeric = row({ id: 'eb-cccc3333-2026-03-02-0', description: 'Salary' });
  const tagged = row({ id: 'eb-cccc3333-enc!!U2FsYXJ5', description: 'From: Example Employer AS', counterpartyAccountNumber: '12345678903' });

  it('keeps the tagged row of a numeric/tagged pair for one transaction, in either order', () => {
    expect(dropMixedFormatTwins([numeric, tagged]).map((t) => t.id)).toEqual([tagged.id]);
    expect(dropMixedFormatTwins([tagged, numeric]).map((t) => t.id)).toEqual([tagged.id]);
  });

  it('rescues a manual category and a segment from the dropped numeric row', () => {
    const [out] = dropMixedFormatTwins([
      { ...numeric, category: 'income', categorySource: 'manual', segment: 'oneOff' },
      { ...tagged, category: 'other', categorySource: 'auto' },
    ]);
    expect(out.id).toBe(tagged.id);
    expect(out.category).toBe('income');
    expect(out.categorySource).toBe('manual');
    expect(out.segment).toBe('oneOff');
  });

  it('never merges two genuine identical rows in the same format', () => {
    const rows = [numeric, { ...numeric, id: 'eb-cccc3333-2026-03-02-1' }];
    expect(dropMixedFormatTwins(rows)).toBe(rows);
    const enc = [tagged, { ...tagged, id: 'eb-cccc3333-enc!!QkJC' }];
    expect(dropMixedFormatTwins(enc)).toBe(enc);
  });

  it('leaves a group of more than two rows, a differing payer account, and pending rows alone', () => {
    expect(dropMixedFormatTwins([numeric, { ...numeric, id: 'eb-cccc3333-2026-03-02-1' }, tagged])).toHaveLength(3);
    expect(dropMixedFormatTwins([{ ...numeric, counterpartyAccountNumber: '99990000111' }, tagged])).toHaveLength(2);
    expect(dropMixedFormatTwins([{ ...numeric, pending: true }, tagged])).toHaveLength(2);
    expect(dropMixedFormatTwins([{ ...numeric, counterpartyAccountNumber: '99990000111' }, { ...tagged, counterpartyAccountNumber: undefined }])).toHaveLength(2);
  });

  describe('several payments of one amount on one day', () => {
    const numeric2 = { ...numeric, id: 'eb-cccc3333-2026-03-02-1', description: 'Transfer' };
    const tagged2 = { ...tagged, id: 'eb-cccc3333-enc!!QkJC', description: 'From: Other AS', counterpartyAccountNumber: '12345678911' };

    // The server's copy must agree on every case.
    const both = (rows: DailyTransaction[]) => {
      const out = dropMixedFormatTwins(rows);
      expect(serverBank.dropMixedFormatTwins(rows as MappedTransaction[])).toEqual(out);
      return out.map((t) => t.id);
    };

    it('keeps the tagged rows when there are as many of each', () => {
      expect(both([numeric, numeric2, tagged, tagged2])).toEqual([tagged.id, tagged2.id]);
      expect(both([tagged2, numeric, tagged, numeric2])).toEqual([tagged2.id, tagged.id]);
    });

    it('leaves them alone when the counts differ, a text is the same, or a short row is marked by hand or names an account', () => {
      expect(both([numeric, numeric2, tagged])).toHaveLength(3);
      expect(both([numeric, tagged, tagged2])).toHaveLength(3);
      expect(both([numeric, numeric2, tagged, { ...tagged2, description: numeric.description }])).toHaveLength(4);
      expect(both([{ ...numeric, category: 'income', categorySource: 'manual' }, numeric2, tagged, tagged2])).toHaveLength(4);
      expect(both([{ ...numeric, segment: 'oneOff' }, numeric2, tagged, tagged2])).toHaveLength(4);
      expect(both([{ ...numeric, counterpartyAccountNumber: '12345678903' }, numeric2, tagged, tagged2])).toHaveLength(4);
    });
  });

  describe('the tagged row names the day it was paid', () => {
    const out = (over: Partial<DailyTransaction>) => row({ kind: 'expense', amount: 2500, ...over });
    const early = out({ id: 'eb-cccc3333-2026-03-04-1', date: '2026-03-04', description: 'Nettgiro i dag' });
    const late = out({ id: 'eb-cccc3333-enc!!VHJ1c3Rs', date: '2026-03-05', description: 'Til: Example Payee AS Betalt: 04.03.26' });

    it('pairs a numeric row on that day with the tagged row booked after it', () => {
      expect(dropMixedFormatTwins([early, late]).map((t) => t.id)).toEqual([late.id]);
      expect(dropMixedFormatTwins([late, early]).map((t) => t.id)).toEqual([late.id]);
    });

    it('leaves them alone when either day holds another such row', () => {
      expect(dropMixedFormatTwins([early, late, { ...early, id: 'eb-cccc3333-2026-03-04-2' }])).toHaveLength(3);
      expect(dropMixedFormatTwins([early, late, { ...late, id: 'eb-cccc3333-enc!!QkJD', description: 'Til: Other AS' }])).toHaveLength(3);
    });

    it('leaves the day alone when two tagged rows name it', () => {
      const second = { ...late, id: 'eb-cccc3333-enc!!QkJE', date: '2026-03-06', description: 'Til: Other AS Betalt: 04.03.26' };
      expect(dropMixedFormatTwins([early, late, second])).toHaveLength(3);
    });

    it('needs the paid day one to five days before the booking', () => {
      expect(dropMixedFormatTwins([early, { ...late, date: '2026-03-10' }])).toHaveLength(2);
      expect(dropMixedFormatTwins([{ ...early, date: '2026-03-06', id: 'eb-cccc3333-2026-03-06-1' }, late])).toHaveLength(2);
    });
  });

  it('leaves a same-text pair alone (the re-link case)', () => {
    expect(dropMixedFormatTwins([numeric, { ...tagged, description: numeric.description }])).toHaveLength(2);
  });

  it('is idempotent', () => {
    const once = dropMixedFormatTwins([numeric, tagged]);
    expect(dropMixedFormatTwins(once)).toBe(once);
  });
});

describe('addDeletedBankTombstones', () => {
  it("records a deleted bank row's fingerprint, without category or other display fields", () => {
    const row = tx({ id: 'eb-aaaa1111-2026-10-27-0', account: 'aaaa1111:1', category: 'groceries', merchant: 'REMA' });
    expect(addDeletedBankTombstones([], [row])).toEqual([
      { id: 'eb-aaaa1111-2026-10-27-0', date: '2026-06-28', amount: 100, account: 'aaaa1111:1', description: 'REMA 1000', kind: 'expense' },
    ]);
  });

  it('keeps the account number, which finds the account after its key changed', () => {
    const [t] = addDeletedBankTombstones([], [tx({ id: 'eb-1', accountNumber: '11112222333' })]);
    expect(t.accountNumber).toBe('11112222333');
  });

  it('keeps what the bank sent for a row in another currency', () => {
    const fx = { originalAmount: 100, originalCurrency: 'EUR' };
    expect(addDeletedBankTombstones([], [tx({ id: 'eb-1', amount: 1050, ...fx })])[0]).toMatchObject(fx);
  });

  it('keeps the pending flag so a pending tombstone never matches', () => {
    expect(addDeletedBankTombstones([], [tx({ id: 'eb-p', pending: true })])[0].pending).toBe(true);
  });

  it('skips manual rows and ids it already holds, and returns the same array when nothing is added', () => {
    const prev = addDeletedBankTombstones([], [tx({ id: 'eb-1' })]);
    expect(addDeletedBankTombstones(prev, [tx({ id: 'eb-1' }), tx({ id: 'manual-1' })])).toBe(prev);
  });
});

describe('forgetRestoredBankRows', () => {
  // Undoing a delete puts the row back; its id must leave deletedBankIds (and its
  // tombstone go), or the next sync drops the restored row again.
  it('drops ids and tombstones of rows that are present again', () => {
    expect(forgetRestoredBankRows(['eb-1', 'eb-2'], new Set(['eb-1', 't1']))).toEqual(['eb-2']);
    const tombs = addDeletedBankTombstones([], [tx({ id: 'eb-1' }), tx({ id: 'eb-2' })]);
    expect(forgetRestoredBankRows(tombs, new Set(['eb-2'])).map((t) => t.id)).toEqual(['eb-1']);
  });

  it('returns the same array when nothing was restored', () => {
    const ids = ['eb-1'];
    expect(forgetRestoredBankRows(ids, new Set(['t1']))).toBe(ids);
  });
});
