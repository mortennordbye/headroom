import { describe, it, expect } from 'vitest';
// The Enable Banking mapping lives in the CommonJS server engine (server/bank.js)
// so it ships in the production image; it's tested here via Vitest.
import { mapEBTransaction, mapEBTransactions, withNokAmounts, mergeTransactions, evictSupersededPending, applyOutlayRules, dropStaleBareTwins, dropMixedFormatTwins, normalizeAccount, carryAccountKeys, stampAccountTypes } from '../../server/bank.js';
import type { MappedTransaction } from '../../server/bank';
import { dedupeBankTransactions, evictSupersededPending as clientEvictSupersededPending, dropMixedFormatTwins as clientDropMixedFormatTwins } from './bankDedup';

interface EBTransaction {
  entry_reference?: string;
  transaction_amount: { currency: string; amount: string };
  credit_debit_indicator: 'DBIT' | 'CRDT';
  status: 'BOOK' | 'PDNG' | 'CNCL' | 'RJCT';
  booking_date?: string;
  value_date?: string;
  transaction_date?: string;
  creditor?: { name?: string } | null;
  debtor?: { name?: string } | null;
  remittance_information?: string[] | null;
  bank_transaction_code?: { description?: string } | null;
  merchant_category_code?: string | number | null;
  creditor_account?: { iban?: string; bban?: string; other?: { identification?: string } } | null;
  debtor_account?: { iban?: string; bban?: string; other?: { identification?: string } } | null;
}

const tx = (over: Partial<EBTransaction> = {}): EBTransaction => ({
  entry_reference: 'ref-1',
  transaction_amount: { currency: 'NOK', amount: '249.90' },
  credit_debit_indicator: 'DBIT',
  status: 'BOOK',
  booking_date: '2026-04-06',
  creditor: { name: 'REMA 1000' },
  ...over,
});

describe('mapEBTransaction', () => {
  it('maps a debit purchase to a positive expense with the merchant name', () => {
    expect(mapEBTransaction(tx())).toMatchObject({
      id: 'eb-ref-1',
      date: '2026-04-06',
      description: 'REMA 1000',
      amount: 249.9,
      kind: 'expense',
    });
  });

  it('maps a credit to income using the debtor name', () => {
    const r = mapEBTransaction(
      tx({ credit_debit_indicator: 'CRDT', creditor: null, debtor: { name: 'Employer AS' }, transaction_amount: { currency: 'NOK', amount: '1000.00' } }),
    );
    expect(r.kind).toBe('income');
    expect(r.description).toBe('Employer AS');
    expect(r.amount).toBe(1000);
  });

  it('always yields a positive amount even for a signed string', () => {
    const r = mapEBTransaction(tx({ transaction_amount: { currency: 'NOK', amount: '-50.00' } }));
    expect(r.amount).toBe(50);
    expect(r.kind).toBe('expense');
  });

  it('falls back party → remittance → bank code → Unknown', () => {
    expect(mapEBTransaction(tx({ creditor: null, remittance_information: ['Invoice 42'] })).description).toBe('Invoice 42');
    expect(mapEBTransaction(tx({ creditor: null, remittance_information: null, bank_transaction_code: { description: 'Card payment' } })).description).toBe('Card payment');
    expect(mapEBTransaction(tx({ creditor: null, remittance_information: null, bank_transaction_code: null })).description).toBe('Unknown');
  });

  it('derives a deterministic id when entry_reference is missing', () => {
    const base = tx({ entry_reference: undefined });
    expect(mapEBTransaction(base).id).toBe(mapEBTransaction(base).id);
    expect(mapEBTransaction(base).id).toContain('2026-04-06');
  });

  it('keeps the merchant name and MCC from the feed for the categorizer', () => {
    const r = mapEBTransaction(tx({ merchant_category_code: 5411 }));
    expect(r.merchant).toBe('REMA 1000');
    expect(r.mcc).toBe('5411');
  });

  it('captures the counterparty account number for the right direction', () => {
    const debit = mapEBTransaction({ ...tx(), creditor_account: { iban: 'NO12 4444 5566 666' }, debtor_account: { iban: 'NO9911112233333' } });
    expect(debit.counterpartyAccountNumber).toBe('NO1244445566666');
    const credit = mapEBTransaction({ ...tx({ credit_debit_indicator: 'CRDT' }), creditor_account: { iban: 'NO1244445566666' }, debtor_account: { other: { identification: '11112233333' } } });
    expect(credit.counterpartyAccountNumber).toBe('11112233333');
  });

  it('stamps this account\'s number from the map options, and omits both when unknown', () => {
    expect(mapEBTransaction(tx(), { accountNumber: 'NO9911112233333' }).accountNumber).toBe('NO9911112233333');
    const r = mapEBTransaction(tx());
    expect(r.accountNumber).toBeUndefined();
    expect(r.counterpartyAccountNumber).toBeUndefined();
  });

  it('stamps the account type from the map options, and omits it when unknown', () => {
    expect(mapEBTransaction(tx(), { accountType: 'LOAN' }).accountType).toBe('LOAN');
    expect(mapEBTransaction(tx())).not.toHaveProperty('accountType');
  });

  it('omits merchant/mcc when the feed does not carry them', () => {
    const r = mapEBTransaction(tx({ creditor: null, remittance_information: ['Invoice 42'] }));
    expect(r.merchant).toBeUndefined();
    expect(r.mcc).toBeUndefined();
  });

  it('picks value_date then transaction_date when booking_date is absent', () => {
    expect(mapEBTransaction(tx({ booking_date: undefined, value_date: '2026-05-01' })).date).toBe('2026-05-01');
    expect(mapEBTransaction(tx({ booking_date: undefined, value_date: undefined, transaction_date: '2026-05-02' })).date).toBe('2026-05-02');
  });

  it('throws when the feed carries no usable date (would be invisible/undeletable)', () => {
    expect(() => mapEBTransaction(tx({ booking_date: undefined, value_date: undefined, transaction_date: undefined }))).toThrow();
  });

  it('infers direction from the amount sign when the indicator is absent', () => {
    // A refund with no credit_debit_indicator is income (positive), not a
    // positive expense; a purchase with no indicator stays an expense.
    const refund = mapEBTransaction(tx({ credit_debit_indicator: undefined, transaction_amount: { currency: 'NOK', amount: '200.00' } }));
    expect(refund.kind).toBe('income');
    expect(refund.amount).toBe(200);
    const purchase = mapEBTransaction(tx({ credit_debit_indicator: undefined, transaction_amount: { currency: 'NOK', amount: '-149.90' } }));
    expect(purchase.kind).toBe('expense');
    expect(purchase.amount).toBe(149.9);
  });

  it('stamps account/bank/accountName from opts, and omits them when absent', () => {
    const tagged = mapEBTransaction(tx(), { account: 'abcd1234:uid-1', bank: 'Handelsbanken', accountName: 'Brukskonto' });
    expect(tagged.account).toBe('abcd1234:uid-1');
    expect(tagged.bank).toBe('Handelsbanken');
    expect(tagged.accountName).toBe('Brukskonto');
    const bare = mapEBTransaction(tx());
    expect(bare.account).toBeUndefined();
    expect(bare.bank).toBeUndefined();
    expect(bare.accountName).toBeUndefined();
  });

  it('gives colliding entry_references distinct ids under different connection prefixes', () => {
    const a = mapEBTransaction(tx({ entry_reference: 'ref-1' }), { idPrefix: 'eb-aaaa1111-' });
    const b = mapEBTransaction(tx({ entry_reference: 'ref-1' }), { idPrefix: 'eb-bbbb2222-' });
    expect(a.id).not.toBe(b.id);
    expect(a.id.startsWith('eb-')).toBe(true);
    expect(b.id.startsWith('eb-')).toBe(true);
  });

  it('throws on an unparseable or blank amount', () => {
    expect(() => mapEBTransaction(tx({ transaction_amount: { currency: 'NOK', amount: 'n/a' } }))).toThrow();
    expect(() => mapEBTransaction(tx({ transaction_amount: { currency: 'NOK', amount: '' } }))).toThrow();
  });
});

describe('mapEBTransactions', () => {
  it('drops pending rows by default and keeps booked ones', () => {
    const rows = mapEBTransactions([tx(), tx({ entry_reference: 'ref-2', status: 'PDNG' })]);
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['eb-ref-1']);
  });

  it('includes pending when asked, and skips malformed rows', () => {
    expect(mapEBTransactions([tx({ status: 'PDNG' })], { includePending: true })).toHaveLength(1);
    const rows = mapEBTransactions([tx(), tx({ entry_reference: 'ref-2', transaction_amount: { currency: 'NOK', amount: '' } })]);
    expect(rows.map((r: { id: string }) => r.id)).toEqual(['eb-ref-1']);
  });

  it('stamps `pending` on non-booked rows and leaves booked rows unflagged', () => {
    const [pending] = mapEBTransactions([tx({ status: 'PDNG' })], { includePending: true });
    expect(pending.pending).toBe(true);
    const [booked] = mapEBTransactions([tx()]);
    expect(booked.pending).toBeUndefined();
  });

  it('keeps two identical same-day no-reference rows as distinct transactions', () => {
    const twin = tx({ entry_reference: undefined });
    const rows = mapEBTransactions([twin, twin]);
    expect(rows).toHaveLength(2);
    expect(rows[0].id).not.toBe(rows[1].id);
    // The first occurrence keeps the unsuffixed fallback id so it still matches
    // what earlier syncs stored; re-mapping the same batch yields the same ids.
    expect(rows[0].id).toBe(mapEBTransaction(twin).id);
    expect(mapEBTransactions([twin, twin]).map((r: MappedTransaction) => r.id))
      .toEqual(rows.map((r: MappedTransaction) => r.id));
  });

  it('does not suffix repeats that carry the same entry_reference', () => {
    const rows = mapEBTransactions([tx(), tx()]);
    expect(rows.map((r: MappedTransaction) => r.id)).toEqual(['eb-ref-1', 'eb-ref-1']);
  });
});

describe('normalizeAccount', () => {
  it('maps a full account object, keeping name/product/currency', () => {
    expect(normalizeAccount({ uid: 'u1', name: 'Brukskonto', product: 'Current', currency: 'NOK' }))
      .toEqual({ uid: 'u1', name: 'Brukskonto', product: 'Current', currency: 'NOK' });
  });

  it('wraps a bare uid string (ASPSPs that return only ids)', () => {
    expect(normalizeAccount('uid-abc')).toEqual({ uid: 'uid-abc' });
  });

  it('captures the cash account type so loan and card accounts can be told apart', () => {
    expect(normalizeAccount({ uid: 'u1', name: 'Loan', cash_account_type: 'LOAN' }))
      .toEqual({ uid: 'u1', name: 'Loan', cash_account_type: 'LOAN' });
  });

  it('captures the IBAN from account_id so same-named accounts can be told apart', () => {
    expect(normalizeAccount({ uid: 'u1', name: 'Ola Nordmann', account_id: { iban: 'NO9386011117947' } }))
      .toEqual({ uid: 'u1', name: 'Ola Nordmann', iban: 'NO9386011117947' });
  });

  it('omits iban when the account carries no identifier', () => {
    expect(normalizeAccount({ uid: 'u1', name: 'Ola' }).iban).toBeUndefined();
  });
});

describe('mergeTransactions', () => {
  const manual = { id: 'manual-1', date: '2026-04-01', description: 'Cash', amount: 200, kind: 'expense' as const };

  it('adds imported rows while keeping manual ones', () => {
    const merged = mergeTransactions([manual], mapEBTransactions([tx()]));
    expect(merged.map((t: { id: string }) => t.id).sort()).toEqual(['eb-ref-1', 'manual-1']);
  });

  it('updates a previously imported row in place (no duplicate)', () => {
    const first = mapEBTransactions([tx()]);
    const second = mapEBTransactions([tx({ transaction_amount: { currency: 'NOK', amount: '300.00' } })]);
    const merged = mergeTransactions(first, second);
    expect(merged).toHaveLength(1);
    expect(merged[0].amount).toBe(300);
  });

  it('preserves an existing category (manual or auto) across a re-sync', () => {
    const labelled = mapEBTransactions([tx()]).map((t: MappedTransaction) => ({ ...t, category: 'groceries', categorySource: 'manual' as const }));
    const resynced = mapEBTransactions([tx({ transaction_amount: { currency: 'NOK', amount: '260.00' } })]);
    const merged = mergeTransactions(labelled, resynced);
    expect(merged).toHaveLength(1);
    expect(merged[0].amount).toBe(260); // fresh bank amount wins
    expect(merged[0].category).toBe('groceries'); // but the label survives
    expect(merged[0].categorySource).toBe('manual');
  });

  it('preserves a segment across a re-sync', () => {
    const marked = mapEBTransactions([tx()]).map((t: MappedTransaction) => ({ ...t, segment: 'oneOff' as const }));
    const merged = mergeTransactions(marked, mapEBTransactions([tx()]));
    expect(merged[0].segment).toBe('oneOff');
  });

  it('rescues a segment from an evicted pending row onto its booked twin', () => {
    const pending = mapEBTransactions(
      [tx({ entry_reference: undefined, status: 'PDNG', booking_date: undefined, value_date: '2026-04-05' })],
      { includePending: true, account: 'a:1' },
    ).map((t: MappedTransaction) => ({ ...t, segment: 'transfer' as const }));
    const booked = mapEBTransactions([tx({ entry_reference: 'ref-9', booking_date: '2026-04-06' })], { account: 'a:1' });
    const merged = mergeTransactions(pending, booked);
    expect(merged).toHaveLength(1);
    expect(merged[0].segment).toBe('transfer');
  });

  it('keeps rows from two different connections side by side (no collision)', () => {
    const bankA = mapEBTransactions([tx({ entry_reference: 'ref-1' })], { idPrefix: 'eb-aaaa1111-', account: 'aaaa1111:1', accountName: 'Card' });
    const bankB = mapEBTransactions([tx({ entry_reference: 'ref-1' })], { idPrefix: 'eb-bbbb2222-', account: 'bbbb2222:1', accountName: 'Salary' });
    const merged = mergeTransactions(bankA, bankB);
    expect(merged).toHaveLength(2);
    expect(merged.map((t: MappedTransaction) => t.accountName).sort()).toEqual(['Card', 'Salary']);
  });

  it('does not resurrect a soft-deleted row on re-sync', () => {
    const incoming = mapEBTransactions([tx()]);
    const merged = mergeTransactions([manual], incoming, ['eb-ref-1']);
    expect(merged.map((t: { id: string }) => t.id)).toEqual(['manual-1']);
  });

  it('drops an already-stored row whose id was soft-deleted', () => {
    const stored = mapEBTransactions([tx()]);
    const merged = mergeTransactions(stored, [], ['eb-ref-1']);
    expect(merged).toHaveLength(0);
  });

  it('evicts a stored pending row once its booked twin arrives (no double-count)', () => {
    const pending = mapEBTransactions(
      [tx({ entry_reference: undefined, status: 'PDNG', booking_date: undefined, value_date: '2026-04-05' })],
      { includePending: true, account: 'a:1' },
    );
    const booked = mapEBTransactions([tx({ entry_reference: 'ref-9', booking_date: '2026-04-06' })], { account: 'a:1' });
    const merged = mergeTransactions(pending, booked);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe('eb-ref-9');
    expect(merged[0].pending).toBeUndefined();
  });
});

describe('mergeTransactions with cancelled and rejected payments', () => {
  const sync = (stored: MappedTransaction[], ...txs: EBTransaction[]) =>
    mergeTransactions(stored, mapEBTransactions(txs, { includePending: true }));

  it('never stores one', () => {
    expect(sync([], tx({ status: 'CNCL' }), tx({ entry_reference: 'ref-2', status: 'RJCT' }))).toEqual([]);
  });

  it('removes the stored pending row it cancels, and leaves a booked row alone', () => {
    const pending = sync([], tx({ status: 'PDNG' }));
    expect(pending).toHaveLength(1);
    expect(sync(pending, tx({ status: 'CNCL' }))).toEqual([]);
    const booked = sync([], tx());
    expect(sync(booked, tx({ status: 'RJCT' }))).toEqual(booked);
  });

  it('leaves a live row with the same id in the batch alone, in either order', () => {
    const marks = { category: 'travel', categorySource: 'manual' as const, segment: 'outlay' as const };
    for (const over of [{ entry_reference: undefined }, {}]) {
      const live = tx({ ...over, status: 'PDNG' });
      const dead = tx({ ...over, status: 'RJCT' });
      const stored = sync([], live).map((t) => ({ ...t, ...marks }));
      expect(sync(stored, live, dead)).toEqual(stored);
      expect(sync(stored, dead, live)).toEqual(stored);
    }
  });

  it('removes one of two identical pending rows when one was rejected', () => {
    const noRef = { entry_reference: undefined };
    const two = sync([], tx({ ...noRef, status: 'PDNG' }), tx({ ...noRef, status: 'PDNG' }));
    expect(two).toHaveLength(2);
    expect(sync(two, tx({ ...noRef, status: 'RJCT' }), tx({ ...noRef, status: 'PDNG' }))).toHaveLength(1);
  });

  it('keeps an identical payment that did go through, with no reference on either', () => {
    const noRef = { entry_reference: undefined };
    const out = sync([], tx({ ...noRef, status: 'RJCT' }), tx(noRef));
    expect(out).toHaveLength(1);
    expect(sync(out, tx(noRef)).map((t) => t.id)).toEqual(out.map((t) => t.id));
  });
});

// Enable Banking: an entry_reference is unique within one account only, and the
// same one is likely to occur on another account of the same connection.
describe('mergeTransactions with one entry_reference on two accounts', () => {
  const A = { idPrefix: 'eb-aaaa1111-', account: 'aaaa1111:a', accountNumber: '11112222333' };
  const B = { idPrefix: 'eb-aaaa1111-', account: 'aaaa1111:b', accountNumber: '44445555666' };
  const from = (opts: typeof A, amount: string, over = {}) =>
    mapEBTransactions([tx({ entry_reference: '2026-04-06-0', transaction_amount: { currency: 'NOK', amount }, ...over })], opts);
  const view = (rows: MappedTransaction[]) => rows.map((t) => [t.account, t.amount]).sort();

  it('keeps both rows, and the same two ids on later syncs in any order', () => {
    const first = mergeTransactions([], [...from(A, '100.00'), ...from(B, '200.00')]);
    expect(view(first)).toEqual([[A.account, 100], [B.account, 200]]);
    const ids = first.map((t) => t.id).sort();
    const again = mergeTransactions(first, [...from(B, '200.00'), ...from(A, '100.00')]);
    expect(again.map((t) => t.id).sort()).toEqual(ids);
    expect(view(again)).toEqual(view(first));
  });

  it('does not overwrite a stored row of a linked account that sent nothing this time', () => {
    const stored = mergeTransactions([], from(B, '200.00'));
    const out = mergeTransactions(stored, from(A, '100.00'), [], [], [], [A.account, B.account]);
    expect(view(out)).toEqual([[A.account, 100], [B.account, 200]]);
    expect(out.find((t) => t.account === B.account)!.id).toBe(stored[0].id);
  });

  it('keeps the second row under its own id when the first one is gone', () => {
    const both = mergeTransactions([], [...from(A, '100.00'), ...from(B, '200.00')]);
    const onlyB = both.filter((t) => t.account === B.account);
    expect(mergeTransactions(onlyB, from(B, '200.00')).map((t) => t.id)).toEqual(onlyB.map((t) => t.id));
  });

  it('a deleted row blocks only its own account', () => {
    const [gone] = from(B, '200.00');
    const out = mergeTransactions([], [...from(A, '100.00'), ...from(B, '200.00')], [gone.id], [gone]);
    expect(view(out)).toEqual([[A.account, 100]]);
  });

  it('updates the stored row in place when the account key changed or the number is the same', () => {
    const stored = from({ ...A, account: 'aaaa1111:old' }, '100.00');
    expect(view(mergeTransactions(stored, from(A, '100.00'), [], [], [], [A.account]))).toEqual([[A.account, 100]]);
    const twice = [...from(A, '100.00'), ...from({ ...B, accountNumber: A.accountNumber }, '100.00')];
    expect(mergeTransactions([], twice)).toHaveLength(1);
  });

  // A bank that is added again can give its accounts new keys.
  describe('after the account keys changed', () => {
    const A2 = { ...A, account: 'aaaa1111:a2' };
    const B2 = { ...B, account: 'aaaa1111:b2' };
    const linked = [A2.account, B2.account];
    const noIban = (o: typeof A) => ({ ...o, accountNumber: undefined as unknown as string });
    const marks = { category: 'travel', categorySource: 'manual' as const, segment: 'outlay' as const, outlayRefund: { month: '2026-04', source: 'manual' as const } };
    const each: [string, (o: typeof A) => typeof A][] = [['with account numbers', (o) => o], ['without account numbers', noIban]];

    it.each(each)('keeps the marks on their own payment (%s)', (_n, o) => {
      const stored = from(o(B), '200.00').map((t) => ({ ...t, ...marks }));
      const out = mergeTransactions(stored, [...from(o(A2), '100.00'), ...from(o(B2), '200.00')], [], [], [], linked);
      expect(view(out)).toEqual([[A2.account, 100], [B2.account, 200]]);
      expect(out.find((t) => t.amount === 200)).toMatchObject({ id: stored[0].id, ...marks });
      expect(out.find((t) => t.amount === 100)!.category).toBeUndefined();
      expect(out.find((t) => t.amount === 100)!.segment).toBeUndefined();
    });

    it.each(each)('keeps a deleted row deleted, and only that one (%s)', (_n, o) => {
      const [gone] = from(o(B), '200.00');
      const out = mergeTransactions([], [...from(o(A2), '100.00'), ...from(o(B2), '200.00')], [gone.id], [gone], [], linked);
      expect(view(out)).toEqual([[A2.account, 100]]);
    });

    it.each(each)('finds the row stored under an id of its own (%s)', (_n, o) => {
      const stored = mergeTransactions([], [...from(o(A), '100.00'), ...from(o(B), '200.00')]);
      const out = mergeTransactions(stored, [...from(o(B2), '200.00'), ...from(o(A2), '100.00')], [], [], [], linked);
      expect(out.map((t) => [t.id, t.amount]).sort()).toEqual(stored.map((t) => [t.id, t.amount]).sort());
    });

    it.each(each)('keeps the row of an account that is not shared any more (%s)', (_n, o) => {
      const stored = from(o(B), '200.00').map((t) => ({ ...t, ...marks }));
      const out = mergeTransactions(stored, from(o(A2), '100.00'), [], [], [], [A2.account]);
      expect(view(out)).toEqual([[A2.account, 100], [B.account, 200]]);
      expect(out.find((t) => t.amount === 200)).toEqual(stored[0]);
    });

    // Same reference, day, amount and text, and no number: nothing tells the two
    // payments apart, so the stored row takes one of them and none is lost.
    it('keeps two payments when nothing tells them apart', () => {
      const stored = mergeTransactions([], [...from(noIban(A), '100.00'), ...from(noIban(B), '100.00')]);
      expect(stored).toHaveLength(2);
      const batch = [...from(noIban(B2), '100.00'), ...from(noIban(A2), '100.00')];
      const out = mergeTransactions(stored, batch, [], [], [], linked);
      expect(out.map((t) => t.id).sort()).toEqual(stored.map((t) => t.id).sort());
      const [only] = from(noIban(B), '100.00');
      expect(mergeTransactions([only], batch, [], [], [], linked)).toHaveLength(2);
    });

    describe('a pending row that books with another text, without account numbers', () => {
      const day = (status: 'PDNG' | 'BOOK', name: string, o: typeof A) => mapEBTransactions(
        [tx({ entry_reference: '7', status, booking_date: status === 'BOOK' ? '2026-04-07' : '2026-04-05', creditor: { name } })],
        { ...noIban(o), includePending: true },
      );
      const pending = day('PDNG', 'Reservert Shop', A).map((t) => ({ ...t, ...marks }));

      it('takes over the stored row and its marks', () => {
        const out = mergeTransactions(pending, day('BOOK', 'Shop 123', A2), [], [], [], [A2.account]);
        expect(out).toHaveLength(1);
        expect(out[0]).toMatchObject({ id: pending[0].id, description: 'Shop 123', ...marks });
        expect(out[0].pending).toBeUndefined();
      });

      it('stays deleted', () => {
        expect(mergeTransactions([], day('BOOK', 'Shop 123', A2), [pending[0].id], [pending[0]], [], [A2.account])).toEqual([]);
      });

      it('needs the same text when two accounts could own it', () => {
        const batch = [...day('BOOK', 'Shop 123', A2), ...day('BOOK', 'Other', B2)];
        expect(mergeTransactions(pending, batch, [], [], [], linked).filter((t) => t.category)).toEqual(pending);
        const two = [...pending, { ...pending[0], id: `${pending[0].id}--0000000001`, account: B.account, description: 'Reservert Other', category: undefined }];
        const out = mergeTransactions(two, day('BOOK', 'Shop 123', A2), [], [], [], [A2.account]);
        expect(out).toHaveLength(3);
        expect(out.filter((t) => t.category)).toEqual(pending);
      });
    });

    it.each(['1111.22.22333', '1111 22 22333', 'NO1211112222333', 'no12 1111 2222 333'])('takes %s and the plain number for one account', (spelling) => {
      const stored = from({ ...A, accountNumber: spelling }, '100.00');
      expect(mergeTransactions(stored, from(A2, '150.00'), [], [], [], linked).map((t) => [t.id, t.amount])).toEqual([[stored[0].id, 150]]);
    });

    it('takes a number written as an IBAN and as a plain number for one account', () => {
      const stored = from({ ...A, accountNumber: 'NO1211112222333' }, '100.00');
      expect(mergeTransactions(stored, from(A2, '150.00'), [], [], [], linked).map((t) => [t.id, t.amount])).toEqual([[stored[0].id, 150]]);
    });
  });

  it('does not take a reference that ends in digits for account digits', () => {
    for (const [stored, sent] of [
      [from(A, '50.00', { entry_reference: 'R--1' }), from(A, '70.00', { entry_reference: 'R' })],
      [from(A, '50.00', { entry_reference: 'x|Order 55--2' }), from(A, '70.00', { entry_reference: 'x|Order 55' })],
    ]) expect(mergeTransactions(stored, sent).map((t) => t.amount)).toEqual([50, 70]);
  });

  it('always ends an id of its own in ten digits', () => {
    for (let n = 0; n < 40; n += 1) {
      const out = mergeTransactions([], [...from(A, '100.00'), ...from({ ...B, account: `aaaa1111:n${n}` }, '200.00')]);
      expect(out[1].id).toMatch(/^eb-aaaa1111-2026-04-06-0--\d{10}$/);
    }
  });

  it('still drops the numeric twin of a tagged row on the second account', () => {
    const numeric = from(B, '200.00', { creditor: { name: 'Short' } });
    const tagged = from(B, '200.00', { entry_reference: 'enc!!QUFB', creditor: { name: 'Long text' } });
    const out = mergeTransactions([], [...from(A, '100.00'), ...numeric, ...tagged]);
    expect(view(out)).toEqual([[A.account, 100], [B.account, 200]]);
  });
});

describe('mergeTransactions after a re-link (reference format change)', () => {
  const prefix = 'eb-aaaa1111-';
  const opts = { idPrefix: prefix, account: 'aaaa1111:1' };
  const relinked = (rows: MappedTransaction[]) => rows.map((t) => ({ ...t, relinkPrefix: prefix }));
  const stored = mapEBTransactions([tx({ entry_reference: '2026-10-27-0' })], opts)
    .map((t: MappedTransaction) => ({ ...t, category: 'groceries', categorySource: 'manual' as const }));
  const refetched = mapEBTransactions([tx({ entry_reference: 'enc!!Q2hvY29sYXRl' })], opts);

  it('drops the overlap row the bank re-sent under a new-format id, keeping the stored row and its category', () => {
    const merged = mergeTransactions(stored, relinked(refetched));
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(`${prefix}2026-10-27-0`);
    expect(merged[0].category).toBe('groceries');
    expect(merged[0]).not.toHaveProperty('relinkPrefix');
  });

  it('keeps two genuine identical purchases in the same format', () => {
    const second = mapEBTransactions([tx({ entry_reference: '2026-10-27-1' })], opts);
    const merged = mergeTransactions(stored, relinked(second));
    expect(merged).toHaveLength(2);
  });

  it('absorbs at most one new row per stored row', () => {
    const two = mapEBTransactions([tx({ entry_reference: 'enc!!AAAA' }), tx({ entry_reference: 'enc!!BBBB' })], opts);
    const merged = mergeTransactions(stored, relinked(two));
    expect(merged).toHaveLength(2);
  });

  it('keeps a new-format row that differs in amount, date or account', () => {
    const other = mapEBTransactions([tx({ entry_reference: 'enc!!CCCC', transaction_amount: { currency: 'NOK', amount: '39.00' } })], opts);
    const otherAccount = mapEBTransactions([tx({ entry_reference: 'enc!!DDDD' })], { idPrefix: prefix, account: 'aaaa1111:2' });
    expect(mergeTransactions(stored, relinked(other))).toHaveLength(2);
    expect(mergeTransactions(stored, relinked(otherAccount))).toHaveLength(2);
  });

  it('leaves a normal sync (no re-link marker) unchanged', () => {
    const merged = mergeTransactions(stored, refetched);
    expect(merged).toHaveLength(2);
  });

  // The stored row was deleted by the user: only its id (deletedBankIds) and
  // its fingerprint (deletedBankTombstones) remain.
  const tombstone = { id: stored[0].id, date: stored[0].date, amount: stored[0].amount, account: stored[0].account, description: stored[0].description, kind: stored[0].kind };

  it('does not bring back a deleted row under its new-format id', () => {
    expect(mergeTransactions([], relinked(refetched), [stored[0].id], [tombstone])).toHaveLength(0);
  });

  it('keeps a new-format row the tombstone does not match', () => {
    const other = mapEBTransactions([tx({ entry_reference: 'enc!!CCCC', transaction_amount: { currency: 'NOK', amount: '39.00' } })], opts);
    expect(mergeTransactions([], relinked(other), [stored[0].id], [tombstone])).toHaveLength(1);
  });

  it('keeps dropping the twins on a second marked sync (stored row and deleted row)', () => {
    const deletedRow = mapEBTransactions([tx({ entry_reference: '2026-10-27-1', transaction_amount: { currency: 'NOK', amount: '55.00' } })], opts)[0];
    const deletedTomb = { id: deletedRow.id, date: deletedRow.date, amount: deletedRow.amount, account: deletedRow.account, description: deletedRow.description, kind: deletedRow.kind };
    const overlap = mapEBTransactions([
      tx({ entry_reference: 'enc!!Q2hvY29sYXRl' }),
      tx({ entry_reference: 'enc!!RGVsZXRlZA', transaction_amount: { currency: 'NOK', amount: '55.00' } }),
    ], opts);
    const s1 = mergeTransactions(stored, relinked(overlap), [deletedRow.id], [deletedTomb]);
    const s2 = mergeTransactions(s1, relinked(overlap), [deletedRow.id], [deletedTomb]);
    expect(s2.map((t) => t.id)).toEqual([`${prefix}2026-10-27-0`]);
  });

  it('does not let an already-stored new-format row claim a stored twin (order flips between syncs)', () => {
    // Two identical purchases: one stored old-format, the other first seen under
    // the new format. The second marked sync sends them in the other order.
    const n1 = mapEBTransactions([tx({ entry_reference: 'enc!!AAAA' })], opts);
    const n2 = mapEBTransactions([tx({ entry_reference: 'enc!!BBBB' })], opts);
    const s1 = mergeTransactions(stored, relinked([...n1, ...n2]));
    expect(s1).toHaveLength(2);
    const s2 = mergeTransactions(s1, relinked([...n2, ...n1]));
    expect(s2.map((t) => t.id).sort()).toEqual(s1.map((t) => t.id).sort());
  });

  it('ignores tombstones on a normal sync', () => {
    expect(mergeTransactions([], refetched, [stored[0].id], [tombstone])).toHaveLength(1);
  });
});

// A bank can send one transaction under two reference formats on two syncs
// (first a numeric ref with a short text, the next day an `enc!!` ref with the
// full text and the payer's account). dropMixedFormatTwins keeps the richer
// tagged row. Its client twin is dropMixedFormatTwins in src/lib/bankDedup.ts.
describe('mergeTransactions with a numeric-ref and an enc-ref row for one transaction', () => {
  const prefix = 'eb-cccc3333-';
  const opts = { idPrefix: prefix, account: 'cccc3333:1' };
  const income = (over: Partial<EBTransaction>) => tx({
    credit_debit_indicator: 'CRDT', creditor: null, booking_date: '2026-03-02',
    transaction_amount: { currency: 'NOK', amount: '1234.50' }, ...over,
  });
  const early = mapEBTransactions([income({ entry_reference: '2026-03-02-0', remittance_information: ['Salary'] })], opts);
  const booked = mapEBTransactions([income({
    entry_reference: 'enc!!U2FsYXJ5', debtor: { name: 'Example Employer AS' }, debtor_account: { bban: '12345678903' },
  })], opts);

  it('keeps one row, the enc-ref one with the payer account, when the booked version arrives a day later', () => {
    const merged = mergeTransactions(early, booked);
    expect(merged).toHaveLength(1);
    expect(merged[0].id).toBe(`${prefix}enc!!U2FsYXJ5`);
    expect(merged[0].counterpartyAccountNumber).toBe('12345678903');
  });

  it('cleans a pair already stored, on a sync that does not resend either row', () => {
    const other = mapEBTransactions([tx({ entry_reference: 'enc!!T3RoZXI', booking_date: '2026-03-05' })], opts);
    const merged = mergeTransactions([...early, ...booked], other);
    expect(merged.map((t) => t.id).sort()).toEqual([`${prefix}enc!!T3RoZXI`, `${prefix}enc!!U2FsYXJ5`]);
  });

  it('stays one row when later syncs send the numeric row again', () => {
    const s1 = mergeTransactions(early, booked);
    const s2 = mergeTransactions(s1, [...early, ...booked]);
    const s3 = mergeTransactions(s2, early);
    expect(s2).toEqual(s1);
    expect(s3).toEqual(s1);
  });

  it('rescues a manual category and a segment from the dropped numeric row', () => {
    const marked = early.map((t: MappedTransaction) => ({ ...t, category: 'income', categorySource: 'manual' as const, segment: 'oneOff' as const }));
    const autoBooked = booked.map((t: MappedTransaction) => ({ ...t, category: 'other', categorySource: 'auto' as const }));
    const [row, ...rest] = mergeTransactions([...marked, ...autoBooked], []);
    expect(rest).toHaveLength(0);
    expect(row.id).toBe(`${prefix}enc!!U2FsYXJ5`);
    expect(row.category).toBe('income');
    expect(row.categorySource).toBe('manual');
    expect(row.segment).toBe('oneOff');
  });

  it('keeps two genuine identical rows in the same format', () => {
    const twoNumeric = mapEBTransactions([income({ entry_reference: '2026-03-02-0' }), income({ entry_reference: '2026-03-02-1' })], opts);
    const twoEnc = mapEBTransactions([income({ entry_reference: 'enc!!QUFB' }), income({ entry_reference: 'enc!!QkJC' })], opts);
    expect(mergeTransactions([], twoNumeric)).toHaveLength(2);
    expect(mergeTransactions([], twoEnc)).toHaveLength(2);
  });

  it('leaves a group alone when it is not exactly one row of each format', () => {
    const second = mapEBTransactions([income({ entry_reference: '2026-03-02-1' })], opts);
    expect(mergeTransactions([...early, ...second], booked)).toHaveLength(3);
  });

  it('keeps rows that differ in amount, date, direction, account or payer account', () => {
    const variants = [
      income({ entry_reference: 'enc!!QQ', transaction_amount: { currency: 'NOK', amount: '1234.60' } }),
      income({ entry_reference: 'enc!!Qg', booking_date: '2026-03-03' }),
      income({ entry_reference: 'enc!!Qw', credit_debit_indicator: 'DBIT', creditor: { name: 'Shop' } }),
    ];
    for (const v of variants) expect(mergeTransactions(early, mapEBTransactions([v], opts))).toHaveLength(2);
    const otherAccount = mapEBTransactions([income({ entry_reference: 'enc!!RA' })], { idPrefix: prefix, account: 'cccc3333:2' });
    expect(mergeTransactions(early, otherAccount)).toHaveLength(2);
    const withPayer = early.map((t: MappedTransaction) => ({ ...t, counterpartyAccountNumber: '99990000111' }));
    expect(mergeTransactions(withPayer, booked)).toHaveLength(2);
  });

  it('ignores pending rows, other ref formats and rows with no connection prefix', () => {
    const pending = mapEBTransactions([income({ entry_reference: '2026-03-02-0', status: 'PDNG' })], { ...opts, includePending: true });
    expect(dropMixedFormatTwins([...pending, ...booked])).toHaveLength(2);
    const opaque = mapEBTransactions([income({ entry_reference: 'abc-123' })], opts);
    expect(dropMixedFormatTwins([...opaque, ...booked])).toHaveLength(2);
    const bare = mapEBTransactions([income({ entry_reference: '2026-03-02-0' })], { account: 'cccc3333:1' });
    expect(dropMixedFormatTwins([...bare, ...booked])).toHaveLength(2);
  });

  it('keeps one row when the enc row books a day after the day its text says it was paid', () => {
    const paid = mapEBTransactions([income({
      entry_reference: 'enc!!UGFpZA', booking_date: '2026-03-03', remittance_information: ['Fra: Example Payer Betalt: 02.03.26'],
    })], opts);
    const merged = mergeTransactions(early, paid);
    expect(merged.map((t) => t.id)).toEqual([`${prefix}enc!!UGFpZA`]);
    expect(mergeTransactions(merged, early)).toEqual(merged);
  });

  it('agrees with its client twin', () => {
    const marked = early.map((t: MappedTransaction) => ({ ...t, category: 'income', categorySource: 'manual' as const, segment: 'outlay' as const, outlayOptOut: true as const }));
    const second = mapEBTransactions([income({ entry_reference: '2026-03-02-1' })], opts);
    const cases: MappedTransaction[][] = [
      [...early, ...booked],
      [...booked, ...marked],
      [...early, ...second, ...booked],
      [...early.map((t: MappedTransaction) => ({ ...t, counterpartyAccountNumber: '1' })), ...booked],
      [...early, ...mapEBTransactions([income({ entry_reference: 'enc!!UGFpZA', booking_date: '2026-03-03', remittance_information: ['Betalt: 02.03.26'] })], opts)],
    ];
    for (const rows of cases) {
      expect(dropMixedFormatTwins(rows)).toEqual(clientDropMixedFormatTwins(rows));
    }
  });
});

// evictSupersededPending is the CJS twin of the same function in
// src/lib/bankDedup.ts (they must stay byte-equivalent); these cases mirror
// bankDedup.test.ts.
describe('evictSupersededPending', () => {
  const p = (over: Partial<MappedTransaction>): MappedTransaction => ({
    id: 'p', date: '2026-04-05', description: 'REMA 1000', amount: 249.9, kind: 'expense', account: 'a:1', pending: true, ...over,
  });
  const b = (over: Partial<MappedTransaction>): MappedTransaction => ({
    id: 'b', date: '2026-04-06', description: 'REMA 1000', amount: 249.9, kind: 'expense', account: 'a:1', ...over,
  });

  it('drops a pending row superseded by a booked twin (same account/amount/kind, within days)', () => {
    const out = evictSupersededPending([p({}), b({})]);
    expect(out.map((t) => t.id)).toEqual(['b']);
  });

  it('keeps a pending row that has no booked twin', () => {
    expect(evictSupersededPending([p({})]).map((t) => t.id)).toEqual(['p']);
  });

  it('does not evict when the amount differs, the account differs, or the dates are far apart', () => {
    expect(evictSupersededPending([p({}), b({ amount: 250 })])).toHaveLength(2);
    expect(evictSupersededPending([p({}), b({ account: 'a:2' })])).toHaveLength(2);
    expect(evictSupersededPending([p({}), b({ date: '2026-04-20' })])).toHaveLength(2);
  });

  it('rescues a manual category from the dropped pending row onto its booked survivor', () => {
    const out = evictSupersededPending([p({ category: 'groceries', categorySource: 'manual' }), b({})]);
    expect(out).toHaveLength(1);
    expect(out[0].category).toBe('groceries');
    expect(out[0].categorySource).toBe('manual');
  });

  it('is a no-op when there are no pending rows', () => {
    const rows = [b({ id: 'b1' }), b({ id: 'b2', amount: 10 })];
    expect(evictSupersededPending(rows)).toBe(rows);
  });

  it("carries an outlay's refunded mark onto the booked twin", () => {
    const refund = { month: '2026-04', source: 'manual' as const };
    const [row] = evictSupersededPending([p({ segment: 'outlay', outlayRefund: refund }), b({})]);
    expect(row.segment).toBe('outlay');
    expect(row.outlayRefund).toEqual(refund);
    expect(evictSupersededPending([p({ segment: 'outlay', outlayRefund: refund }), b({ segment: 'oneOff' })])[0].outlayRefund).toBeUndefined();
  });
});

describe('applyOutlayRules', () => {
  const row = (over: Partial<MappedTransaction>): MappedTransaction => ({
    id: 'n', date: '2026-11-24', description: 'Vipps*Lunsjkollektivet AS', amount: 400, kind: 'expense', ...over,
  });
  const rules = [{ match: 'lunsjkollektivet' }];

  it('marks only new, unmarked money out that matches', () => {
    const rows = [row({}), row({ id: 'old' }), row({ id: 'in', kind: 'income' }), row({ id: 'set', segment: 'oneOff' }), row({ id: 'other', description: 'REMA' })];
    const out = applyOutlayRules(rows, new Set(['n', 'in', 'set', 'other']), rules, []);
    expect(out.filter((t) => t.segment === 'outlay').map((t) => t.id)).toEqual(['n']);
  });

  it('lets a transfer rule win, and is a no-op without rules', () => {
    const rows = [row({})];
    expect(applyOutlayRules(rows, new Set(['n']), rules, [{ match: 'vipps' }])[0].segment).toBeUndefined();
    expect(applyOutlayRules(rows, new Set(['n']), [], [])).toBe(rows);
  });

  it('treats a row marked not a transfer as unmarked', () => {
    expect(applyOutlayRules([row({ segment: 'notTransfer' })], new Set(['n']), rules, [])[0].segment).toBe('outlay');
  });

  it('skips a row the user set back from outlay', () => {
    expect(applyOutlayRules([row({ outlayOptOut: true })], new Set(['n']), rules, [])[0].segment).toBeUndefined();
  });

  it('a pending row set back from outlay keeps its booked twin ordinary through a sync with the rule', () => {
    const pending = mapEBTransactions(
      [tx({ entry_reference: undefined, status: 'PDNG', booking_date: undefined, value_date: '2026-04-05' })],
      { includePending: true, account: 'a:1' },
    ).map((t: MappedTransaction) => ({ ...t, outlayOptOut: true as const }));
    const booked = mapEBTransactions([tx({ entry_reference: 'ref-9', booking_date: '2026-04-06' })], { account: 'a:1' });
    const merged = mergeTransactions(pending, booked);
    const out = applyOutlayRules(merged, new Set(merged.map((t) => t.id)), [{ match: (merged[0].description ?? '').slice(0, 4) }], []);
    expect(out).toHaveLength(1);
    expect(out[0].outlayOptOut).toBe(true);
    expect(out[0].segment).toBeUndefined();
    // Without the opt-out the same rule marks the booked row.
    const fresh = mergeTransactions([], booked);
    expect(applyOutlayRules(fresh, new Set(fresh.map((t) => t.id)), [{ match: (fresh[0].description ?? '').slice(0, 4) }], [])[0].segment).toBe('outlay');
  });

  it('keeps an outlay opt-out across a re-sync and from a dropped bare twin', () => {
    const opted = mapEBTransactions([tx()]).map((t: MappedTransaction) => ({ ...t, outlayOptOut: true as const }));
    expect(mergeTransactions(opted, mapEBTransactions([tx()]))[0].outlayOptOut).toBe(true);
    const out = dropStaleBareTwins([
      row({ id: 'eb-999', outlayOptOut: true }),
      row({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc', segment: 'outlay' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].outlayOptOut).toBe(true);
    expect(out[0].segment).toBeUndefined();
  });

  it('keeps the refunded mark of a re-synced row', () => {
    const marked = mapEBTransactions([tx()]).map((t: MappedTransaction) => ({ ...t, segment: 'outlay' as const, outlayRefund: { month: '2026-04', source: 'manual' as const } }));
    expect(mergeTransactions(marked, mapEBTransactions([tx()]))[0].outlayRefund).toEqual({ month: '2026-04', source: 'manual' });
  });
});

// dropStaleBareTwins is the CJS twin of src/lib/bankDedup.ts (the regexes must
// stay byte-equivalent); these cases mirror bankDedup.test.ts. It runs in the
// POST /api/data handler so bare rows that reconcileBankTransactions re-adds
// from the stored blob converge out instead of ping-ponging on every save.
describe('dropStaleBareTwins', () => {
  const row = (over: Partial<MappedTransaction>): MappedTransaction => ({
    id: 'x', date: '2026-06-28', description: 'REMA 1000', amount: 100, kind: 'expense', ...over,
  });

  it('drops a legacy bare row when a prefixed twin exists, keeping the prefixed one', () => {
    const out = dropStaleBareTwins([
      row({ id: 'eb-3600000001', amount: 77.3 }),
      row({ id: 'eb-dddd4444-3600000001', amount: 77.3, account: 'dddd4444:acc', bank: 'Bank Norwegian' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('eb-dddd4444-3600000001');
  });

  it('gives the same result on a second run when one prefixed row has two legacy rows', () => {
    const once = dropStaleBareTwins([
      row({ id: 'eb-9' }), row({ id: 'eb-9--0000000077' }), row({ id: 'eb-aaaa1111-9', account: 'aaaa1111:a' }),
    ]);
    expect(dropStaleBareTwins(once)).toEqual(once);
    expect(once.map((t) => t.id)).toEqual(['eb-aaaa1111-9']);
  });

  it('takes two spellings of one account number for one account', () => {
    for (const accountNumber of ['1111.22.22333', 'NO12 1111 2222 333']) {
      const out = dropStaleBareTwins([
        row({ id: 'eb-9', accountNumber }), row({ id: 'eb-aaaa1111-9', account: 'aaaa1111:a', accountNumber: '11112222333' }),
      ]);
      expect(out.map((t) => t.id)).toEqual(['eb-aaaa1111-9']);
    }
  });

  it('reads only ten digits after the double dash as account digits', () => {
    const rows = [row({ id: 'eb-R--1' }), row({ id: 'eb-aaaa1111-R', account: 'aaaa1111:a' })];
    expect(dropStaleBareTwins(rows)).toEqual(rows);
  });

  it('keeps a legacy row when another bank only reuses its reference', () => {
    const rows = [
      row({ id: 'eb-2026-06-28-0', amount: 500, account: 'legacy:a', category: 'housing', categorySource: 'manual' }),
      row({ id: 'eb-dddd4444-2026-06-28-0', amount: 77.3, account: 'dddd4444:b' }),
      row({ id: 'eb-2026-06-29-0', amount: 90, kind: 'income', account: 'legacy:a' }),
      row({ id: 'eb-dddd4444-2026-06-29-0', amount: 90, account: 'dddd4444:b' }),
    ];
    expect(dropStaleBareTwins(rows)).toEqual(rows);
  });

  it('NEVER merges two different prefixed connections that reuse an entry_reference', () => {
    const out = dropStaleBareTwins([
      row({ id: 'eb-aaaa1111-ref-1', account: 'aaaa1111:a' }),
      row({ id: 'eb-bbbb2222-ref-1', account: 'bbbb2222:b' }),
    ]);
    expect(out).toHaveLength(2);
  });

  it('rescues a manual category from the dropped bare twin onto its survivor', () => {
    const out = dropStaleBareTwins([
      row({ id: 'eb-999', category: 'groceries', categorySource: 'manual' }),
      row({ id: 'eb-aaaaaaaa-999', account: 'aaaaaaaa:acc', category: 'other', categorySource: 'auto' }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe('eb-aaaaaaaa-999');
    expect(out[0].category).toBe('groceries');
    expect(out[0].categorySource).toBe('manual');
  });

  it('keeps a legacy bare row that has no prefixed twin, manual rows, and is idempotent', () => {
    const clean = [row({ id: 'eb-onlylegacy' }), row({ id: 'eb-cccc3333-other', account: 'cccc3333:acc' }), row({ id: 'manual-2' })];
    expect(dropStaleBareTwins(clean)).toHaveLength(3);
    expect(dropStaleBareTwins(dropStaleBareTwins(clean))).toHaveLength(3);
  });
  it('treats eb-<8hex>-<rest> as bare when no connection has that prefix', () => {
    const out = dropStaleBareTwins([row({ id: 'eb-deadbeef-5678' }), row({ id: 'eb-5678' })]);
    expect(out.map((t) => t.id)).toEqual(['eb-deadbeef-5678', 'eb-5678']);
  });

  it('still reads a real prefixed id as prefixed, from its account key or a connection prefix', () => {
    const byAccount = dropStaleBareTwins([row({ id: 'eb-a1b2c3d4-5678', account: 'a1b2c3d4:acc' }), row({ id: 'eb-5678' })]);
    expect(byAccount.map((t) => t.id)).toEqual(['eb-a1b2c3d4-5678']);
    const byConnection = dropStaleBareTwins([row({ id: 'eb-a1b2c3d4-5678' }), row({ id: 'eb-5678' })], ['eb-a1b2c3d4-']);
    expect(byConnection.map((t) => t.id)).toEqual(['eb-a1b2c3d4-5678']);
  });

  it('finds the twin whose id carries account digits, and moves the marks to that row only', () => {
    const a = { account: 'aaaa1111:a', accountNumber: '11112222333' };
    const b = { account: 'aaaa1111:b', accountNumber: '44445555666' };
    for (const amount of [100, 200]) {
      const out = dropStaleBareTwins([
        row({ id: 'eb-9', amount: 200, accountNumber: b.accountNumber, category: 'travel', categorySource: 'manual', segment: 'oneOff' }),
        row({ id: 'eb-aaaa1111-9', amount, ...a }),
        row({ id: 'eb-aaaa1111-9--0000123456', amount: 200, ...b }),
      ]);
      expect(out.map((t) => [t.id, t.category, t.segment])).toEqual([
        ['eb-aaaa1111-9', undefined, undefined], ['eb-aaaa1111-9--0000123456', 'travel', 'oneOff'],
      ]);
    }
  });

  it('agrees with its client twin (dedupeBankTransactions)', () => {
    const cases: [MappedTransaction[], string[]?][] = [
      [[
        row({ id: 'eb-9', accountNumber: '44445555666', category: 'travel', categorySource: 'manual' }), row({ id: 'eb-9--0000000077', segment: 'oneOff' }),
        row({ id: 'eb-aaaa1111-9', account: 'aaaa1111:a', accountNumber: '11112222333' }),
        row({ id: 'eb-aaaa1111-9--0000123456', account: 'aaaa1111:b', accountNumber: '44445555666' }),
      ]],
      [[row({ id: 'eb-1' }), row({ id: 'eb-dddd4444-1', account: 'dddd4444:a' })]],
      [[row({ id: 'eb-aaaa1111-r', account: 'aaaa1111:a' }), row({ id: 'eb-bbbb2222-r', account: 'bbbb2222:b' })]],
      [[row({ id: 'eb-9', category: 'groceries', categorySource: 'manual', segment: 'oneOff' }), row({ id: 'eb-aaaaaaaa-9', account: 'aaaaaaaa:a' })]],
      [[row({ id: 'eb-deadbeef-5678' }), row({ id: 'eb-5678' }), row({ id: 'manual-1' })]],
      [[row({ id: 'eb-deadbeef-5678' }), row({ id: 'eb-aaaa1111-deadbeef-5678', account: 'aaaa1111:a' })]],
      [[row({ id: 'eb-A1B2C3D4-5678' }), row({ id: 'eb-5678' })], ['eb-a1b2c3d4-']],
      [[row({ id: 'eb-a1b2c3d4-5678' }), row({ id: 'eb-5678' })], ['eb-', 'eb-a1b2c3d4-']],
    ];
    for (const [rows, prefixes] of cases) {
      expect(dropStaleBareTwins(rows, prefixes)).toEqual(dedupeBankTransactions(rows, prefixes));
    }
  });
});

describe('carryAccountKeys', () => {
  it('keeps the old key when a re-link issues a new uid for the same IBAN', () => {
    const prev = [{ uid: 'old-1', iban: 'NO111' }, { uid: 'old-2', iban: 'NO222' }];
    const next = [{ uid: 'new-2', iban: 'NO222' }, { uid: 'new-1', iban: 'NO111' }];
    expect(carryAccountKeys(prev, next)).toEqual([
      { uid: 'new-2', iban: 'NO222', key_uid: 'old-2' },
      { uid: 'new-1', iban: 'NO111', key_uid: 'old-1' },
    ]);
  });

  it('keeps the original key across several re-links', () => {
    const once = carryAccountKeys([{ uid: 'a', iban: 'NO1' }], [{ uid: 'b', iban: 'NO1' }]);
    expect(carryAccountKeys(once, [{ uid: 'c', iban: 'NO1' }])).toEqual([{ uid: 'c', iban: 'NO1', key_uid: 'a' }]);
  });

  it('matches by uid when there is no IBAN, and leaves new accounts on their own uid', () => {
    expect(carryAccountKeys([{ uid: 'u1' }], [{ uid: 'u1' }, { uid: 'u9', iban: 'NO9' }])).toEqual([{ uid: 'u1' }, { uid: 'u9', iban: 'NO9' }]);
  });

  it('does not match two accounts on an absent IBAN', () => {
    expect(carryAccountKeys([{ uid: 'a' }], [{ uid: 'b' }])).toEqual([{ uid: 'b' }]);
  });

  it('handles no previous accounts', () => {
    expect(carryAccountKeys(undefined, [{ uid: 'b', iban: 'NO1' }])).toEqual([{ uid: 'b', iban: 'NO1' }]);
  });
});

describe('stampAccountTypes', () => {
  const row = (o: Partial<MappedTransaction>): MappedTransaction => ({ id: 'x', date: '2026-07-05', description: 'x', amount: 1, kind: 'expense', ...o });

  it('fills the type on rows of a known account that carry none', () => {
    const out = stampAccountTypes([row({ id: 'a', account: 'k:loan' }), row({ id: 'b', account: 'k:chk' })], { 'k:loan': 'LOAN' });
    expect(out.map((r) => r.accountType)).toEqual(['LOAN', undefined]);
  });

  it('keeps a type the row already has, and leaves manual rows alone', () => {
    const out = stampAccountTypes([row({ id: 'a', account: 'k:1', accountType: 'CACC' }), row({ id: 'b' })], { 'k:1': 'LOAN' });
    expect(out.map((r) => r.accountType)).toEqual(['CACC', undefined]);
  });

  it('returns the rows as they are when no type is known', () => {
    const rows = [row({ account: 'k:1' })];
    expect(stampAccountTypes(rows, {})).toBe(rows);
    expect(stampAccountTypes(rows, undefined as unknown as Record<string, string>)).toBe(rows);
  });
});

describe('rows in another currency', () => {
  const opts = { idPrefix: 'eb-eeee5555-', account: 'eeee5555:1', includePending: true };
  type Raw = Partial<Omit<EBTransaction, 'transaction_amount'>> & Record<string, unknown>;
  const eur = (amount: string, over: Raw = {}) => tx({ transaction_amount: { currency: 'EUR', amount }, ...over });
  const day = '2026-04-06';
  const mapped = (raw: EBTransaction[], rate?: number, o = {}) => withNokAmounts(
    mapEBTransactions(raw, { ...opts, ...o }), new Map(rate ? raw.map((t) => [`EUR|${t.booking_date}`, rate]) : []),
  );
  const at = (over: Raw) => eur('100.00', { booking_date: day, entry_reference: 'r1', ...over });

  it('stores the kroner amount, and what the bank sent', () => {
    const [row] = mergeTransactions([], mapped([at({})], 10.625));
    expect(row).toMatchObject({ amount: 1062.5, originalAmount: 100, originalCurrency: 'EUR' });
    expect(row).not.toHaveProperty('fx');
  });

  it('leaves a row in kroner as it was', () => {
    const [row] = mapped([tx({})], 10);
    expect(Object.keys(row).filter((k) => /original|fx/.test(k))).toEqual([]);
  });

  it("uses the account's currency when the row names none, and holds a currency that can't be read", () => {
    const bare = (currency?: string) => tx({ booking_date: day, transaction_amount: { amount: '100.00', ...(currency ? { currency } : {}) } } as Partial<EBTransaction>);
    expect(mapped([bare()], 10, { currency: 'EUR' })[0].fx).toEqual({ nok: 1000 });
    expect(mapped([bare(' eur ')], 10)[0].fx).toEqual({ nok: 1000 });
    expect(mapped([bare()], 10, { currency: 'XXX' })[0]).not.toHaveProperty('originalCurrency');
    const held: MappedTransaction[] = [];
    expect(mergeTransactions([], mapped([bare('E?')], 10), [], [], [], [], held)).toEqual([]);
    expect(held).toHaveLength(1);
  });

  it.each([
    ['its kroner amount', { instructed_amount: { currency: 'NOK', amount: '1080.00' } }, 1080],
    ['its rate per unit', { unit_currency: 'EUR', exchange_rate: '10.80' }, 1080],
    ['its rate per krone', { unit_currency: 'NOK', exchange_rate: '0.0925925926' }, 1080],
    ['not a rate per 100 units', { unit_currency: 'EUR', exchange_rate: '1080' }, 1062.5],
    ['not a rate to a third currency', { unit_currency: 'EUR', exchange_rate: '1.08', instructed_amount: { currency: 'USD', amount: '108' } }, 1062.5],
    ['not a rate to a currency it does not name', { unit_currency: 'EUR', exchange_rate: '1.08' }, 1062.5],
    ['not junk', { unit_currency: {}, exchange_rate: 'x', instructed_amount: { currency: 'NOK', amount: '0' } }, 1062.5],
  ])("takes the bank's own figure: %s", (_n, exchange_rate, nok) => {
    expect(mapped([at({ exchange_rate })], 10.625)[0].fx).toEqual({ nok });
  });

  it("takes the official rate when the bank's own fits both ways round", () => {
    const sek = (exchange_rate: string, unit_currency = 'SEK') => withNokAmounts(
      mapEBTransactions([at({ transaction_amount: { currency: 'SEK', amount: '100.00' }, exchange_rate: { unit_currency, exchange_rate } })], opts), new Map([[`SEK|${day}`, 0.93]]),
    )[0].fx;
    expect(sek('1.0753')).toEqual({ nok: 93 });
    expect(sek('0.94')).toEqual({ nok: 93 });
    expect(sek('0.94', 'NOK')).toEqual({ nok: 93 });
  });

  it.each([1e308, 1e-300])('treats a rate of %s as no rate', (rate) => {
    expect(mapped([at({})], rate)[0].fx).toEqual({});
  });

  it("trusts only the bank's kroner amount when there is no official rate", () => {
    expect(mapped([at({ exchange_rate: { instructed_amount: { currency: 'NOK', amount: '1080' } } })])[0].fx).toEqual({ nok: 1080 });
    expect(mapped([at({ exchange_rate: { unit_currency: 'EUR', exchange_rate: '1.08' } })])[0].fx).toEqual({});
  });

  it('keeps the kroner amount when the rate changes or is missing, until the payment books', () => {
    const pending = mergeTransactions([], mapped([at({ status: 'PDNG' })], 10));
    expect(mergeTransactions(pending, mapped([at({ status: 'PDNG' })], 11))).toEqual(pending);
    expect(mergeTransactions(pending, mapped([at({})]))).toMatchObject([{ amount: 1000 }]);
    const booked = mergeTransactions(pending, mapped([at({})], 11));
    expect(booked).toMatchObject([{ amount: 1100 }]);
    expect(mergeTransactions(booked, mapped([at({})], 12))).toEqual(booked);
    expect(mergeTransactions(booked, mapped([at({})]))).toEqual(booked);
  });

  it('holds back a row with no rate, and stores it when there is one', () => {
    const held: MappedTransaction[] = [];
    expect(mergeTransactions([], mapped([at({})]), [], [], [], [], held)).toEqual([]);
    expect(held.map((t) => t.id)).toEqual(['eb-eeee5555-r1']);
    expect(mergeTransactions([], mapped([at({})], 10))).toHaveLength(1);
  });

  const marks = { category: 'travel', categorySource: 'manual' as const, segment: 'oneOff' as const };
  const old = (over = {}): MappedTransaction => ({ id: 'eb-eeee5555-r1', date: day, description: 'REMA 1000', amount: 100, kind: 'expense', account: opts.account, ...marks, ...over });

  it('corrects a row stored at face value when the bank sends it again, with its marks', () => {
    expect(mergeTransactions([old()], mapped([at({})], 10))).toMatchObject([{ id: old().id, amount: 1000, originalAmount: 100, ...marks }]);
    const held: MappedTransaction[] = [];
    expect(mergeTransactions([old()], mapped([at({})]), [], [], [], [], held)).toEqual([old()]);
    expect(held).toHaveLength(1);
  });

  it('replaces a pending row, converted at another rate or stored at face value, with its booked one', () => {
    const next = mapped([at({ entry_reference: 'r2' })], 11);
    const converted = { ...old({ id: 'eb-eeee5555-p', pending: true, amount: 1000 }), originalAmount: 100, originalCurrency: 'EUR' };
    for (const pending of [converted, old({ id: 'eb-eeee5555-p', pending: true })]) {
      const out = mergeTransactions([pending], next);
      expect(out).toMatchObject([{ id: 'eb-eeee5555-r2', amount: 1100, ...marks }]);
      expect(clientEvictSupersededPending([pending, { ...next[0], amount: 1100 }] as never)).toEqual(evictSupersededPending([pending, { ...next[0], amount: 1100 }]));
    }
  });

  it('does not take 100 euro for 100 kroner', () => {
    const pending = { ...old({ id: 'eb-eeee5555-p', pending: true, amount: 1000 }), originalAmount: 100, originalCurrency: 'EUR' };
    const rows = [pending, old({ id: 'eb-eeee5555-b' }), old({ id: 'eb-eeee5555-c', amount: 1000 })];
    expect(evictSupersededPending(rows)).toHaveLength(3);
    expect(clientEvictSupersededPending(rows)).toHaveLength(3);
  });

  it('finds the numeric twin of a tagged row, and the row of a new account key, by the bank amount', () => {
    const tagged = mapped([at({ entry_reference: 'enc!!QQ', creditor: { name: 'Long text' } })], 11);
    const stored = { ...old({ id: 'eb-eeee5555-2026-04-06-0', amount: 1000 }), originalAmount: 100, originalCurrency: 'EUR' };
    const out = mergeTransactions([stored], tagged);
    expect(out).toMatchObject([{ id: 'eb-eeee5555-enc!!QQ', ...marks }]);
    const both = [stored, { ...tagged[0], amount: 1100 }];
    expect(clientDropMixedFormatTwins(both)).toEqual(dropMixedFormatTwins(both));
    const moved = mapped([at({})], 11).map((t) => ({ ...t, account: 'eeee5555:new' }));
    expect(mergeTransactions([{ ...stored, id: 'eb-eeee5555-r1' }], moved)).toMatchObject([{ id: 'eb-eeee5555-r1', amount: 1000, ...marks }]);
  });
});
