import { describe, it, expect } from 'vitest';
import type { BalanceSnapshot, DailyTransaction, FixedExpense, Saving } from '../context/FinanceContext';
import { cashflowSavingsForMonth, matchSavingsToTransactions } from './savingsMatch';
import { monthlyCashflow } from './monthlyCashflow';
import type { MonthSavingsInput } from './savingsRate';

const MONTH = '2026-10';
const tx = (over: Partial<DailyTransaction>): DailyTransaction => ({
  id: Math.random().toString(36).slice(2),
  date: '2026-10-25',
  description: 'x',
  amount: 3000,
  kind: 'expense',
  account: 'brukskonto',
  ...over,
});
const kr = (id: string, name: string, amount: number, over: Partial<Saving> = {}): Saving =>
  ({ id, name, amount, destinationKind: 'savingsAccount', ...over });
const ids = (savings: Saving[], txs: DailyTransaction[], opts = {}) =>
  matchSavingsToTransactions(savings, txs, MONTH, opts).map((m) => `${m.savingId}:${m.txId}`);

describe('matchSavingsToTransactions', () => {
  const buffer = [kr('s1', 'Buffer', 3000)];

  it('matches realistic own-savings transfer texts', () => {
    const ferie = [kr('s1', 'Ferie', 3000)];
    for (const description of [
      'Til: Buffer',
      'Overføring til: Buffer 1234.56.78901',
      'Til: Bufferkonto',
      'Til: 1234.56.78901 Buffer',
      'Til: Buffer Betalt: 25.10.26',
      'To: Buffer',
      'Til: sparekonto buffer',
    ]) {
      expect(ids(buffer, [tx({ id: 't1', description })]), description).toEqual(['s1:t1']);
    }
    expect(ids(ferie, [tx({ id: 't1', description: 'Til: Ferie sparing' })])).toEqual(['s1:t1']);
  });

  it('compares NFC-normalised text, so a decomposed "å" still matches', () => {
    const boat = [kr('s1', 'B\u00e5t', 3000)];
    expect(ids(boat, [tx({ id: 't1', description: 'Til: B\u00e5tkonto' })])).toEqual(['s1:t1']);
    expect(ids(boat, [tx({ id: 't1', description: 'Til: Ba\u030atkonto' })])).toEqual(['s1:t1']);
    expect(ids([kr('s1', 'Ba\u030at', 3000)], [tx({ id: 't1', description: 'Til: B\u00e5t' })])).toEqual(['s1:t1']);
  });

  it('never matches a bill payment that merely contains the saving name', () => {
    const cases: [string, string][] = [
      ['Bil', 'Nettgiro til: Møller Bil Oslo AS'],
      ['Bil', 'Avtalegiro til: Santander Consumer Bank Bil-lån 9710.05.12345'],
      ['Bil', 'Til: Bil-lån'],
      ['Forsikring', 'Avtalegiro til: Gjensidige Forsikring 1234.56.78901'],
      ['Strøm', 'Avtalegiro til: Tibber Strøm'],
      ['Bolig', 'Til: OBOS Bolig AS'],
      ['Ferie', 'Nettgiro til: Ferie & Fritid AS'],
      ['BSU', 'Til: BSU-lån Husbanken'],
      ['Sparing', 'Nettgiro til: Sparebank 1 Sparing Forsikring'],
      ['Buffer', 'Til: Buffer KID 123456789'],
      ['Buffer', 'eFaktura til: Buffer'],
    ];
    for (const [name, description] of cases) {
      expect(ids([kr('s1', name, 3000)], [tx({ description })]), description).toEqual([]);
    }
  });

  it('never matches a transfer to some other payee', () => {
    expect(ids(buffer, [tx({ description: 'Nettgiro til: 1234.56.78901 snekker' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Til: Kredittkort', amount: 2980 })])).toEqual([]);
    expect(ids(buffer, [tx({ merchant: 'Vipps*Ola Nordmann', description: 'Til: Ola' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Til: Buffer snekker' })])).toEqual([]);
  });

  it('needs a "Til:" destination; the name alone or "to:" mid-text never matches', () => {
    expect(ids(buffer, [tx({ description: 'Overføring buffer' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Overføring 1234 56 78901 buffer' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Ref to: Buffer' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Buffer' })])).toEqual([]);
  });

  it('requires the whole destination to be the name', () => {
    const bil = [kr('s1', 'Bil', 3000)];
    expect(ids(bil, [tx({ description: 'Til: 1234.56.78901 BILIA SERVICE OSLO' })])).toEqual([]);
    expect(ids(bil, [tx({ id: 't1', description: 'Til: 1234.56.78901 Bil' })])).toEqual(['s1:t1']);
    const ferie = [kr('s1', 'Ferie', 3000)];
    expect(ids(ferie, [tx({ description: 'Til: VING FERIEREISER' })])).toEqual([]);
  });

  it('holds the amount to 1 %, at least 1 kr', () => {
    expect(ids(buffer, [tx({ id: 't1', amount: 3030, description: 'Til: 1234.56.78901 Buffer' })])).toEqual(['s1:t1']);
    expect(ids(buffer, [tx({ amount: 3031, description: 'Til: 1234.56.78901 Buffer' })])).toEqual([]);
    const small = [kr('s1', 'Buffer', 50)];
    expect(ids(small, [tx({ id: 't1', amount: 51, description: 'Til: 1234.56.78901 Buffer' })])).toEqual(['s1:t1']);
  });

  it('resolves two same-sized savings by name', () => {
    const two = [kr('s1', 'Bil', 3000), kr('s2', 'Ferie', 3000)];
    const rows = [
      tx({ id: 't1', description: 'Til: 1111.22.33333 Bil' }),
      tx({ id: 't2', description: 'Til: 1111.22.44444 Ferie' }),
    ];
    expect(ids(two, rows).sort()).toEqual(['s1:t1', 's2:t2']);
  });

  it('matches none when two rows could be the one saving', () => {
    const rows = [
      tx({ description: 'Til: 1234.56.78901 Buffer' }),
      tx({ description: 'Til: 1234.56.78901 Buffer', date: '2026-10-26' }),
    ];
    expect(ids(buffer, rows)).toEqual([]);
  });

  it('matches none when one row could be either of two same-named savings', () => {
    const two = [kr('s1', 'Buffer', 3000), kr('s2', 'Buffer', 3000)];
    expect(ids(two, [tx({ description: 'Til: Buffer' })])).toEqual([]);
  });

  it('skips a saving whose leg was already netted as a transfer that month', () => {
    const carpenter = tx({ id: 't1', description: 'Til: 9999.88.77777 Buffer' });
    const netted = [tx({ id: 'n1', description: 'Til: 1234.56.78901 Buffer', amount: 2995 })];
    expect(ids(buffer, [carpenter], { netted })).toEqual([]);
    // A netted row in another month says nothing about this one.
    expect(ids(buffer, [carpenter], { netted: [{ ...netted[0], date: '2026-09-25' }] })).toEqual(['s1:t1']);
  });

  it('skips paused savings, short names, income rows, other months and claimed rows', () => {
    const row = tx({ id: 't1', description: 'Til: 1234.56.78901 Buffer' });
    expect(ids([kr('s1', 'Buffer', 3000, { paused: true })], [row])).toEqual([]);
    expect(ids([kr('s1', 'BU', 3000)], [tx({ description: 'Til: 1234.56.78901 BU' })])).toEqual([]);
    expect(ids(buffer, [{ ...row, kind: 'income' }])).toEqual([]);
    expect(ids(buffer, [{ ...row, date: '2026-09-25' }])).toEqual([]);
    expect(ids(buffer, [row], { isClaimed: (t: DailyTransaction) => t.id === 't1' })).toEqual([]);
  });
});

describe('matchSavingsToTransactions by account number', () => {
  // Fictitious numbers with a valid MOD11 control digit.
  const ACC = '12345678903';
  const OTHER = '97100512347';
  const toAcc = (over: Partial<DailyTransaction> = {}) =>
    tx({ description: 'Overføring', counterpartyAccountNumber: ACC, ...over });
  const buffer = [kr('s1', 'Buffer', 3000, { accountNumber: ACC })];
  const amounts = (savings: Saving[], txs: DailyTransaction[], opts = {}) =>
    matchSavingsToTransactions(savings, txs, MONTH, opts).map((m) => `${m.savingId}:${m.txId}:${m.amount}`);

  it('matches on the account alone, whatever the text', () => {
    expect(ids(buffer, [toAcc({ id: 't1', description: 'Mobiloverføring 4521' })])).toEqual(['s1:t1']);
    // The bank's IBAN spelling of the same account.
    expect(ids(buffer, [toAcc({ id: 't1', counterpartyAccountNumber: 'NO71 1234 5678 903' })])).toEqual(['s1:t1']);
  });

  it('matches a manual row with the number, and leaves one without it to the name match', () => {
    const manual = tx({ id: 'm1', description: 'Flyttet penger', amount: 4500 });
    expect(amounts(buffer, [manual])).toEqual([]);
    expect(amounts(buffer, [{ ...manual, counterpartyAccountNumber: ACC }])).toEqual(['s1:m1:4500']);
  });

  it('takes any drift from the plan and counts what the row moved', () => {
    expect(amounts(buffer, [toAcc({ id: 't1', amount: 4500 })])).toEqual(['s1:t1:4500']);
    expect(amounts(buffer, [toAcc({ id: 't1', amount: 120 })])).toEqual(['s1:t1:120']);
  });

  it('matches a saving split over several transfers in the month', () => {
    const rows = [toAcc({ id: 't1', amount: 1500 }), toAcc({ id: 't2', amount: 1600, date: '2026-10-12' })];
    expect(amounts(buffer, rows)).toEqual(['s1:t1:1500', 's1:t2:1600']);
  });

  it('never loosely claims a row to another account', () => {
    expect(ids(buffer, [tx({ description: 'Overføring', counterpartyAccountNumber: OTHER })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Nettgiro til: Buffer AS', counterpartyAccountNumber: OTHER })])).toEqual([]);
  });

  it('falls back to the strict name match for rows that carry no counterparty number', () => {
    // An older import, a manual row or a CSV row: no number to compare.
    expect(ids(buffer, [tx({ id: 't1', description: 'Til: Buffer' })])).toEqual(['s1:t1']);
    expect(ids(buffer, [tx({ description: 'Overføring' })])).toEqual([]);
    expect(ids(buffer, [tx({ description: 'Til: Buffer', amount: 4500 })])).toEqual([]);
    // Not when the account match already found the saving's leg.
    expect(ids(buffer, [toAcc({ id: 't1' }), tx({ id: 't2', description: 'Til: Buffer' })])).toEqual(['s1:t1']);
  });

  it('still matches by name a row to the number the saving held before', () => {
    // A past month: the live number is ACC now, the row went to the old one.
    expect(ids(buffer, [tx({ id: 't1', description: 'Til: Buffer', counterpartyAccountNumber: OTHER })])).toEqual(['s1:t1']);
  });

  it('keeps the name match for a saving without a number, but not for rows to a held account', () => {
    const both = [...buffer, kr('s2', 'Ferie', 3000)];
    expect(ids(both, [tx({ id: 't1', description: 'Til: Ferie' })])).toEqual(['s2:t1']);
    expect(ids(both, [toAcc({ id: 't1', description: 'Til: Ferie' })])).toEqual(['s1:t1']);
  });

  it('never claims a row the user marked by hand', () => {
    for (const segment of ['notTransfer', 'oneOff', 'outlay', 'transfer'] as const) {
      expect(ids(buffer, [toAcc({ segment })]), segment).toEqual([]);
      expect(ids([kr('s1', 'Buffer', 3000)], [tx({ description: 'Til: Buffer', segment })]), segment).toEqual([]);
    }
  });

  describe('several savings to one account', () => {
    const two = [kr('a', 'Ferie', 2000, { accountNumber: ACC }), kr('b', 'Bil', 1000, { accountNumber: '1234.56.78903' })];

    it('pairs one row each when every row is near exactly one plan', () => {
      const rows = [toAcc({ id: 't1', amount: 1005 }), toAcc({ id: 't2', amount: 1990 })];
      expect(amounts(two, rows).sort()).toEqual(['a:t2:1990', 'b:t1:1005']);
    });

    it('splits one transfer for the lot by plan when it adds up to the total', () => {
      expect(amounts(two, [toAcc({ id: 't1', amount: 3000 })])).toEqual(['a:t1:2000', 'b:t1:1000']);
      const rows = [toAcc({ id: 't1', amount: 1500 }), toAcc({ id: 't2', amount: 1500 })];
      expect(amounts(two, rows)).toEqual(['a:t1:1000', 'b:t1:500', 'a:t2:1000', 'b:t2:500']);
    });

    it('pairs first, then counts an extra row as saved, split by plan', () => {
      const rows = [toAcc({ id: 't1', amount: 2000 }), toAcc({ id: 't2', amount: 1000 }), toAcc({ id: 't3', amount: 6000 })];
      expect(amounts(two, rows).sort()).toEqual(['a:t1:2000', 'a:t3:4000', 'b:t2:1000', 'b:t3:2000']);
    });

    it('sends rows the amounts cannot tell apart to the name match', () => {
      const equal = [kr('a', 'Buffer', 1000, { accountNumber: ACC }), kr('b', 'Ferie', 1000, { accountNumber: ACC })];
      // Only one was sent: it is the one it names, and the other stays unmatched (planned).
      expect(amounts(equal, [toAcc({ id: 't1', amount: 1000, description: 'Til: Buffer' })])).toEqual(['a:t1:1000']);
      // Both sent, and an extra row the plans do not explain: saved, split by plan.
      const rows = [
        toAcc({ id: 't1', amount: 1000, description: 'Til: Buffer' }),
        toAcc({ id: 't2', amount: 1000, description: 'Til: Ferie' }),
        toAcc({ id: 't3', amount: 500, description: 'Til: Annet' }),
      ];
      expect(amounts(equal, rows).sort()).toEqual(['a:t1:1000', 'a:t3:250', 'b:t2:1000', 'b:t3:250']);
    });

    it('pairs what it can and splits the rest when that adds up', () => {
      const three = [...two, kr('c', 'Hytte', 4000, { accountNumber: ACC })];
      const rows = [toAcc({ id: 't1', amount: 1000 }), toAcc({ id: 't2', amount: 6000 })];
      expect(amounts(three, rows)).toEqual(['b:t1:1000', 'a:t2:2000', 'c:t2:4000']);
    });

    it('splits rows by plan when neither amount nor name decides', () => {
      expect(amounts(two, [toAcc({ id: 't1', amount: 2400 })])).toEqual(['a:t1:1600', 'b:t1:800']);
      const equal = [kr('a', 'Buffer', 1000, { accountNumber: ACC }), kr('b', 'Ferie', 1000, { accountNumber: ACC })];
      expect(amounts(equal, [toAcc({ id: 't1', amount: 1000 }), toAcc({ id: 't2', amount: 1000 })]))
        .toEqual(['a:t1:500', 'b:t1:500', 'a:t2:500', 'b:t2:500']);
    });

    it('splits by plan among the savings still without a row', () => {
      const three = [...two, kr('c', 'Hytte', 4000, { accountNumber: ACC })];
      // t1 pairs with b; a and c share t2.
      expect(amounts(three, [toAcc({ id: 't1', amount: 1000 }), toAcc({ id: 't2', amount: 3000 })]))
        .toEqual(['b:t1:1000', 'a:t2:1000', 'c:t2:2000']);
    });

    it('splits evenly when no saving to the account has a plan', () => {
      const zero = [kr('a', 'Ferie', 0, { accountNumber: ACC }), kr('b', 'Bil', 0, { accountNumber: ACC })];
      expect(amounts(zero, [toAcc({ id: 't1', amount: 800 })])).toEqual(['a:t1:400', 'b:t1:400']);
    });
  });

  describe('legs already netted as transfers', () => {
    const row = toAcc({ id: 't1', amount: 500 });
    const all = (savings: Saving[], txs: DailyTransaction[], netted: DailyTransaction[]) =>
      matchSavingsToTransactions(savings, txs, MONTH, { netted }).map((m) => `${m.savingId}:${m.txId}:${m.amount}${m.netted ? ':netted' : ''}`);

    it('counts a row to the account even when the netted legs alone are the plan', () => {
      expect(all(buffer, [row], [toAcc({ id: 'n1', amount: 2990 })])).toEqual(['s1:t1:500', 's1:n1:2990:netted']);
      expect(all(buffer, [row], [tx({ id: 'n2', kind: 'income', amount: 3000, accountNumber: ACC })]))
        .toEqual(['s1:t1:500', 's1:n2:3000:netted']);
    });

    it('counts the netted legs whether or not a row exists', () => {
      expect(all(buffer, [], [toAcc({ id: 'n1', amount: 7000 })])).toEqual(['s1:n1:7000:netted']);
      expect(all(buffer, [row], [toAcc({ id: 'n1', amount: 7000 })])).toEqual(['s1:t1:500', 's1:n1:7000:netted']);
    });

    it('never claims a leg the user marked as a transfer by hand', () => {
      expect(all(buffer, [], [toAcc({ id: 'n1', segment: 'transfer' })])).toEqual([]);
      expect(all(buffer, [row], [toAcc({ id: 'n1', amount: 2000, segment: 'transfer' })])).toEqual(['s1:t1:500']);
    });

    it('does not let an unrelated netted leg cancel the month', () => {
      expect(all(buffer, [toAcc({ id: 't1' })], [toAcc({ id: 'n1', amount: 200 })])).toEqual(['s1:t1:3000', 's1:n1:200:netted']);
      expect(ids(buffer, [toAcc({ id: 't1' })], { netted: [toAcc({ id: 'n3', date: '2026-09-25' })] })).toEqual(['s1:t1']);
    });

    it('counts a split saving once: the netted leg plus the unnetted one', () => {
      // Both sides of the netted move are passed; it counts once.
      const netted = [toAcc({ id: 'n1', amount: 1500 }), tx({ id: 'n2', kind: 'income', amount: 1500, accountNumber: ACC })];
      expect(all(buffer, [toAcc({ id: 't1', amount: 1500 })], netted)).toEqual(['s1:t1:1500', 's1:n1:1500:netted']);
    });
  });

  it('skips paused savings, income rows, other months and claimed rows', () => {
    const row = toAcc({ id: 't1' });
    expect(ids([kr('s1', 'Buffer', 3000, { accountNumber: ACC, paused: true })], [row])).toEqual([]);
    expect(ids(buffer, [{ ...row, kind: 'income' }])).toEqual([]);
    expect(ids(buffer, [{ ...row, date: '2026-09-25' }])).toEqual([]);
    expect(ids(buffer, [row], { isClaimed: (t: DailyTransaction) => t.id === 't1' })).toEqual([]);
  });
});

describe('cashflowSavingsForMonth', () => {
  const NOW = '2026-10';
  const rent: FixedExpense[] = [{ id: 'rent', name: 'Rent', amount: 10000, type: 'fixed' }];
  const snap = (savings: Saving[]) => ({ fixedExpenses: rent, savings } as unknown as BalanceSnapshot);
  const data = (over: Partial<MonthSavingsInput> = {}): MonthSavingsInput => ({
    housingMode: 'homeowner',
    savings: [kr('s1', 'Buffer', 3000)],
    savingsTargetPercent: 50,
    savingsMonthOverrides: {},
    balanceSnapshots: {},
    fixedExpenses: rent,
    ...over,
  });

  it('is matchable only from the current month on, or in a month with a snapshot', () => {
    const d = data({ balanceSnapshots: { '2026-08': snap([kr('old', 'Gammel', 500)]) } });
    expect(cashflowSavingsForMonth(d, '2026-10', NOW, 40000).matchable).toBe(true);
    expect(cashflowSavingsForMonth(d, '2026-11', NOW, 40000).matchable).toBe(true);
    expect(cashflowSavingsForMonth(d, '2026-03', NOW, 40000).matchable).toBe(false);
    const aug = cashflowSavingsForMonth(d, '2026-08', NOW, 40000);
    expect(aug.matchable).toBe(true);
    expect(aug.savings.map((s) => s.id)).toEqual(['old']);
  });

  // The cashflow as the chart builds it: today's list, NOW as the current month.
  const cashflow = (d: MonthSavingsInput, months: string[], txs: DailyTransaction[]) =>
    monthlyCashflow(months, txs, {}, 40000, 10000, undefined, {
      forMonth: (m) => cashflowSavingsForMonth(d, m, NOW, 40000),
      netted: [],
    });

  it('does not let today\'s list claim a row from a past month with no snapshot', () => {
    const rows = cashflow(data(), ['2026-03', '2026-10'], [
      tx({ date: '2026-03-25', description: 'Til: 1234.56.78901 Buffer' }),
      tx({ date: '2026-10-25', description: 'Til: 1234.56.78901 Buffer' }),
    ]);
    expect(rows[0].expenses).toBe(13000);
    expect(rows[1].expenses).toBe(10000);
    expect(rows[1].saved).toBe(3000);
  });

  it('matches a percent saving at its resolved amount', () => {
    // Pool 40 000 - 10 000 = 30 000; 10 % of it is 3 000.
    const d = data({ savings: [{ id: 'p', name: 'Fond', amount: 0, mode: 'percent', percent: 10, destinationKind: 'portfolio' }] });
    const [row] = cashflow(d, [NOW], [tx({ description: 'Til: 1234.56.78901 Fond' })]);
    expect(row.expenses).toBe(10000);
    expect(row.saved).toBe(3000);
  });

  it('matches a rest saving at what the others leave of the target', () => {
    // Target 50 % of 30 000 = 15 000; the buffer takes 3 000, the rest row 12 000.
    const d = data({ savings: [kr('s1', 'Buffer', 3000), { id: 'r', name: 'Aksjer', amount: 0, mode: 'rest', destinationKind: 'portfolio' }] });
    const [row] = cashflow(d, [NOW], [tx({ amount: 12000, description: 'Til: 1234.56.78901 Aksjer' })]);
    expect(row.expenses).toBe(10000);
    expect(row.saved).toBe(15000);
  });

  it('with an account number, matches a percent or rest saving that sent another figure', () => {
    const ACC = '12345678903';
    const row = (amount: number) => tx({ amount, description: 'Overføring', counterpartyAccountNumber: ACC });
    // Percent: 10 % of 30 000 is 3 000 planned; 3 400 went.
    const pct = data({ savings: [{ id: 'p', name: 'Fond', amount: 0, mode: 'percent', percent: 10, destinationKind: 'portfolio', accountNumber: ACC }] });
    const [p] = cashflow(pct, [NOW], [row(3400)]);
    expect(p.expenses).toBe(10000);
    expect(p.saved).toBe(3400);
    // Rest: 12 000 planned after the buffer's 3 000; 9 000 went.
    const rest = data({ savings: [kr('s1', 'Buffer', 3000), { id: 'r', name: 'Aksjer', amount: 0, mode: 'rest', destinationKind: 'portfolio', accountNumber: ACC }] });
    const [r] = cashflow(rest, [NOW], [row(9000)]);
    expect(r.expenses).toBe(10000);
    expect(r.saved).toBe(12000);
    expect(r.measured).toBe(false);
  });

  it('counts one transfer split over two savings once, as saved', () => {
    const ACC = '12345678903';
    const d = data({ savings: [kr('a', 'Ferie', 2000, { accountNumber: ACC }), kr('b', 'Bil', 1000, { accountNumber: ACC })] });
    const [row] = cashflow(d, [NOW], [tx({ amount: 3000, description: 'x', counterpartyAccountNumber: ACC })]);
    expect(row.expenses).toBe(10000);
    expect(row.saved).toBe(3000);
    expect(row.measured).toBe(false);
  });

  describe('several savings to one account count every row once', () => {
    const ACC = '12345678903';
    const equal = data({ savings: [kr('a', 'Buffer', 1000, { accountNumber: ACC }), kr('b', 'Ferie', 1000, { accountNumber: ACC })] });
    const toAcc = (amount: number, description = 'x') => tx({ amount, description, counterpartyAccountNumber: ACC });

    it('one of two equal plans sent: that row is saved, the other saving is planned', () => {
      const [row] = cashflow(equal, [NOW], [toAcc(1000, 'Nettgiro til: Buffer')]);
      expect(row.variable).toBe(0);
      expect(row.saved).toBe(2000);
    });

    it('both sent plus an extra row: all saved, none spending', () => {
      const [row] = cashflow(equal, [NOW], [toAcc(1000, 'Nettgiro til: Buffer'), toAcc(1000, 'Nettgiro til: Ferie'), toAcc(500, 'Nettgiro til: Annet')]);
      expect(row.variable).toBe(0);
      expect(row.saved).toBe(2500);
    });

    it('one row that matches no plan: saved, split over the plans', () => {
      const d = data({ savings: [kr('a', 'Buffer', 2000, { accountNumber: ACC }), kr('b', 'Ferie', 1000, { accountNumber: ACC })] });
      const [row] = cashflow(d, [NOW], [toAcc(2500)]);
      expect(row.variable).toBe(0);
      expect(row.saved).toBeCloseTo(2500, 6);
    });
  });

  describe('netted legs to the account count the same with or without a row', () => {
    const ACC = '12345678903';
    const d = data({ savings: [kr('s1', 'Buffer', 2000, { accountNumber: ACC })] });
    const run = (txs: DailyTransaction[], netted: DailyTransaction[]) =>
      monthlyCashflow([NOW], txs, {}, 40000, 10000, undefined, { forMonth: (m) => cashflowSavingsForMonth(d, m, NOW, 40000), netted })[0];
    const leg = (amount: number) => tx({ id: 'n1', amount, counterpartyAccountNumber: ACC });
    const row = tx({ amount: 300, counterpartyAccountNumber: ACC });

    it('legs and no row: the legs are saved', () => {
      expect(run([], [leg(7000)]).saved).toBe(7000);
    });

    it('legs and a row: both saved, the row not spending', () => {
      const r = run([row], [leg(7000)]);
      expect(r.saved).toBe(7300);
      expect(r.variable).toBe(0);
    });

    it('legs equal to the plan and a row: the row is saved too, not spending', () => {
      const r = run([row], [leg(2000)]);
      expect(r.saved).toBe(2300);
      expect(r.variable).toBe(0);
    });

    it('a leg the user marked as a transfer: the plan counts', () => {
      expect(run([], [{ ...leg(7000), segment: 'transfer' }]).saved).toBe(2000);
    });
  });

  it('counts a netted leg of a split saving as saved, but not off spending', () => {
    const ACC = '12345678903';
    const d = data({ savings: [kr('s1', 'Buffer', 3000, { accountNumber: ACC })] });
    const leg = tx({ id: 'n1', amount: 1000, counterpartyAccountNumber: ACC });
    const [row] = monthlyCashflow([NOW], [tx({ amount: 1500, counterpartyAccountNumber: ACC })], {}, 40000, 10000, undefined, {
      forMonth: (m) => cashflowSavingsForMonth(d, m, NOW, 40000),
      netted: [leg],
    });
    expect(row.variable).toBe(0);
    expect(row.expenses).toBe(10000);
    expect(row.saved).toBe(2500);
  });

  it('gives a recorded month\'s saving the account number set on it since', () => {
    const ACC = '12345678903';
    const d = data({
      savings: [kr('s1', 'Buffer', 3000, { accountNumber: ACC })],
      balanceSnapshots: { '2026-08': snap([kr('s1', 'Buffer', 3000), kr('old', 'Gammel', 500)]) },
    });
    const aug = cashflowSavingsForMonth(d, '2026-08', NOW, 40000).savings;
    expect(aug.map((s) => s.accountNumber)).toEqual([ACC, undefined]);
  });

  it('matches against the month adjustment, not the plan', () => {
    const d = data({ savingsMonthOverrides: { [NOW]: 2000 } });
    const [adjusted] = cashflow(d, [NOW], [tx({ amount: 2000, description: 'Til: 1234.56.78901 Buffer' })]);
    expect(adjusted.expenses).toBe(10000);
    expect(adjusted.saved).toBe(2000);
    const [planned] = cashflow(d, [NOW], [tx({ amount: 3000, description: 'Til: 1234.56.78901 Buffer' })]);
    expect(planned.expenses).toBe(13000);
    expect(planned.saved).toBe(2000);
  });
});
