import { describe, it, expect } from 'vitest';
import { billDue, cardDues, cardPayments, cardStatus, periodClose, syncCardBalances } from './cardBills';
import { excludedTransferIds } from './transferRules';
import type { DailyTransaction, Debt } from '../context/FinanceContext';

let n = 0;
const row = (date: string, amount: number, o: Partial<DailyTransaction> = {}): DailyTransaction =>
  ({ id: `r${n++}`, date, description: 'x', amount, kind: 'expense', account: 'card', accountType: 'CARD', ...o });
const payIn = (date: string, amount: number) => row(date, amount, { kind: 'income', segment: 'transfer' });
const refund = (date: string, amount: number) => row(date, amount, { kind: 'income' });
const card = (o: Partial<Debt> = {}): Debt =>
  ({ id: 'd', name: 'Card', type: 'credit_card', balance: 0, rate: 0, minPayment: 0, revolving: true, bankAccount: 'card', creditLimit: 50000, paymentDay: 15, ...o });
const status = (txs: DailyTransaction[], today: string, o: Partial<Debt> = {}, labels: Record<string, string> = {}) =>
  cardStatus(card(o), txs, excludedTransferIds(txs, []), labels, today)!;

describe('periodClose and billDue', () => {
  it('closes at the end of the month, or on the closing day', () => {
    expect(periodClose('2027-02-10')).toBe('2027-02-28');
    expect(periodClose('2026-12-20', 20)).toBe('2026-12-20');
    expect(periodClose('2026-12-21', 20)).toBe('2027-01-20');
  });
  it('is due on the first payment day at least ten days after the close', () => {
    expect(billDue('2026-11-30', 15)).toBe('2026-12-15');
    expect(billDue('2026-10-31', 5)).toBe('2026-12-07'); // 5 Dec is a Saturday
    expect(billDue('2027-01-31', 31)).toBe('2027-03-01'); // 28 Feb is a Sunday
    expect(billDue('2026-11-30')).toBeNull();
  });
  it('moves a Sunday to Monday', () => {
    expect(billDue('2026-10-31', 15)).toBe('2026-11-16');
  });
});

describe('cardStatus', () => {
  const base = [row('2026-10-01', 100.1), row('2026-10-20', 200.2), row('2026-11-05', 400)];

  it('bills the month, marks it paid, and counts only what is owed as used', () => {
    const s = status([...base, payIn('2026-11-16', 300.3)], '2026-11-20');
    expect(s.bills).toHaveLength(1);
    expect(s.bills[0]).toMatchObject({ start: '2026-10-01', close: '2026-10-31', amount: 300.3, remaining: 0, state: 'paid', paidOn: '2026-11-16' });
    expect(s).toMatchObject({ used: 400, left: 49600, unpaid: null, open: { amount: 400, close: '2026-11-30', due: '2026-12-15' } });
    expect(s.usedPct).toBeCloseTo(0.8);
  });

  it('keeps an unpaid bill in what is used: waiting, then late', () => {
    expect(status(base, '2026-11-10')).toMatchObject({ used: 700.3, unpaid: { state: 'waiting', remaining: 300.3, due: '2026-11-16' } });
    expect(status(base, '2026-11-18').unpaid!.state).toBe('waiting');
    expect(status(base, '2026-11-19').unpaid!.state).toBe('late');
  });

  it('takes a refund off the period it lands in', () => {
    expect(status([...base, refund('2026-10-25', 50)], '2026-11-10').bills[0].amount).toBe(250.3);
  });

  it('shows a part payment, and pays the rest later', () => {
    const part = [...base, payIn('2026-11-10', 100)];
    expect(status(part, '2026-11-12').bills[0]).toMatchObject({ state: 'part', remaining: 200.3 });
    expect(status([...part, payIn('2026-11-16', 200.3)], '2026-11-17').bills[0]).toMatchObject({ state: 'paid', remaining: 0 });
  });

  it('takes money paid in early off the next bill', () => {
    const txs = [...base, payIn('2026-11-16', 300.3), payIn('2026-11-17', 150), payIn('2026-12-15', 250)];
    expect(status(txs, '2026-11-20')).toMatchObject({ used: 250, open: { amount: 250 } });
    expect(status(txs, '2026-12-16').bills[0]).toMatchObject({ close: '2026-11-30', amount: 400, remaining: 0, state: 'paid' });
  });

  it('leaves out the period the history starts inside, and the payment for it', () => {
    const txs = [row('2026-09-16', 70), ...base, payIn('2026-10-15', 999), payIn('2026-11-16', 300.3)];
    const s = status(txs, '2026-11-20');
    expect(s.bills.map((b) => b.close)).toEqual(['2026-10-31']);
    expect(s.used).toBe(400);
  });

  it('does not let a row the bank never sent follow every later bill', () => {
    // The October bill was really 350: the payment is 49.70 more than the rows,
    // and the next payment is the exact November bill.
    const txs = [...base, payIn('2026-11-16', 350), row('2026-12-02', 10), payIn('2026-12-15', 400)];
    const s = status(txs, '2026-12-20');
    expect(s.used).toBe(10);
    expect(s.bills[0]).toMatchObject({ state: 'paid', remaining: 0 });
  });

  it('takes money in that is exactly the bill as the payment when the paying account is not synced', () => {
    expect(status([...base, refund('2026-11-16', 300.3)], '2026-11-20')).toMatchObject({ used: 400, unpaid: null });
  });

  it('has nothing to pay for a month without purchases', () => {
    const s = status([row('2026-09-01', 10), payIn('2026-10-15', 10), row('2026-11-02', 5)], '2026-11-20');
    expect(s.bills.map((b) => b.state)).toEqual(['none', 'paid']);
  });

  it('uses the closing day of the card', () => {
    const s = status([row('2026-10-21', 100), row('2026-11-20', 50), row('2026-11-21', 25)], '2026-11-25', { closingDay: 20, paymentDay: 5 });
    expect(s.bills[0]).toMatchObject({ start: '2026-10-21', close: '2026-11-20', amount: 150, due: '2026-12-07' });
    expect(s.open.amount).toBe(25);
  });

  it('follows the card over a renewed consent by its name or number', () => {
    const renamed = [...base, row('2026-11-06', 7, { account: 'card2' })];
    expect(status(renamed, '2026-11-10').used).toBe(700.3);
    expect(status(renamed, '2026-11-10', {}, { card: 'Visa', card2: 'Visa' }).used).toBe(707.3);
    const numbered = [row('2026-10-01', 1, { accountNumber: '123' }), row('2026-11-06', 7, { account: 'card2', accountNumber: '123' })];
    expect(status(numbered, '2026-11-10').used).toBe(8);
  });

  it('never gives NaN or a negative figure', () => {
    const s = status([...base, row('2026-11-02', NaN), payIn('2026-11-16', 5000)], '2026-11-20', { creditLimit: undefined });
    expect(s).toMatchObject({ used: 0, left: null, usedPct: null });
    expect(status(base, '2026-11-10', { creditLimit: 500 }).left).toBe(0);
  });

  it('is null for a card that is not linked, not paid in full, or has no rows', () => {
    const ids = new Set<string>();
    expect(cardStatus(card({ bankAccount: undefined }), base, ids, {}, '2026-11-10')).toBeNull();
    expect(cardStatus(card({ revolving: false }), base, ids, {}, '2026-11-10')).toBeNull();
    expect(cardStatus(card({ bankAccount: 'other' }), base, ids, {}, '2026-11-10')).toBeNull();
  });
});

describe('syncCardBalances', () => {
  it('sets the balance of a linked card only, and stops when it is right', () => {
    const txs = [row('2026-10-01', 100)];
    const debts = [card(), card({ id: 'x', bankAccount: undefined, balance: 5 })];
    const next = syncCardBalances(debts, txs, new Set<string>(), {});
    expect(next.map((d) => d.balance)).toEqual([100, 5]);
    expect(syncCardBalances(next, txs, new Set<string>(), {})).toBe(next);
  });
});

describe('syncCardBalances with a bill that names a chain', () => {
  it.each(['Coop Mastercard', 'Komplett Bank ASA', 'IKEA Family finansiering'])('takes "%s" as the payment of the card', (description) => {
    const txs = [
      row('2026-10-01', 100), row('2026-11-02', 40),
      row('2026-11-16', 100, { id: 'out', account: 'bank', accountType: undefined, description }),
      row('2026-11-16', 100, { id: 'in', kind: 'income', description: 'Innbetaling' }),
    ];
    const ids = excludedTransferIds(txs, []);
    expect([...ids].sort()).toEqual(['in', 'out']);
    expect(syncCardBalances([card()], txs, ids, {})[0].balance).toBe(40);
  });
});

describe('cardDues', () => {
  it('lists the unpaid bills and the open period of cards with a payment day', () => {
    const txs = [row('2026-10-01', 100)];
    expect(cardDues([card(), card({ id: 'x', paymentDay: undefined })], txs, [], {}, '2026-11-10')).toEqual([
      { name: 'Card', due: '2026-11-16', open: false },
      { name: 'Card', due: '2026-12-15', open: true },
    ]);
  });
});

describe('cardPayments', () => {
  const out = row('2026-11-16', 500, { id: 'out', account: 'bank', accountType: undefined });
  const inn = row('2026-11-16', 500, { id: 'in', kind: 'income' });
  it('pairs the payment out with the row on the card', () => {
    const txs = [out, inn];
    expect(cardPayments(txs, excludedTransferIds(txs, [])).get('out')?.id).toBe('in');
  });
  it('leaves out a pair the user marked as not a transfer, and moves between other accounts', () => {
    const marked = [{ ...out, segment: 'notTransfer' as const }, inn];
    expect(cardPayments(marked, excludedTransferIds(marked, [])).size).toBe(0);
    const savings = [out, { ...inn, accountType: 'SVGS' }];
    expect(cardPayments(savings, excludedTransferIds(savings, [])).size).toBe(0);
  });
});

describe('a card with less than one whole period of rows', () => {
  it('shows the same amount as the stored balance after the month turns', () => {
    const card: Debt = { id: 'n', name: 'New', type: 'credit_card', balance: 0, rate: 0, minPayment: 0, revolving: true, bankAccount: 'new' };
    const rows = [{ id: 'n1', date: '2026-11-20', description: 'x', amount: 300, kind: 'expense' as const, account: 'new' }];
    const [synced] = syncCardBalances([card], rows, new Set<string>(), {});
    expect(synced.balance).toBe(300);
    expect(cardStatus(card, rows, new Set<string>(), {}, '2026-12-02')?.used).toBe(300);
  });
});
