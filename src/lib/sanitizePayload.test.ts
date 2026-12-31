import { describe, it, expect } from 'vitest';
import { coerceNumber, sanitizePayload } from './sanitizePayload';
import { parseLocaleNumber } from './validators';
import { effectiveRemainingMonths, paymentTermMonths } from './loanTerm';

const SCHEMAS = {
  assets: { portfolio: 0, taxRate: 0, houseValue: 0 },
  loan: { laanebelop: 0, rente: 0, gyldigTil: '' }, // gyldigTil is a string field — must be left alone
};

describe('coerceNumber', () => {
  it('keeps finite numbers, rejects NaN/Infinity', () => {
    expect(coerceNumber(5000)).toBe(5000);
    expect(coerceNumber(0)).toBe(0);
    expect(coerceNumber(NaN)).toBeUndefined();
    expect(coerceNumber(Infinity)).toBeUndefined();
  });
  it('parses numeric strings incl. locale comma/space', () => {
    expect(coerceNumber('5000')).toBe(5000);
    expect(coerceNumber('1 234,50')).toBe(1234.5);
    expect(coerceNumber('  42 ')).toBe(42);
  });
  it('rejects empty/garbage strings and other types', () => {
    expect(coerceNumber('')).toBeUndefined();
    expect(coerceNumber('abc')).toBeUndefined();
    expect(coerceNumber(null)).toBeUndefined();
    expect(coerceNumber(undefined)).toBeUndefined();
    expect(coerceNumber({})).toBeUndefined();
  });

  it('tolerates loose spaces that parseLocaleNumber deliberately rejects', () => {
    // Salvage grammar (stored/imported blobs) vs strict input grammar are
    // intentionally different — this documents that divergence.
    expect(coerceNumber('12 00')).toBe(1200);
    expect(parseLocaleNumber('12 00')).toBeNaN();
  });
});

describe('sanitizePayload', () => {
  it('coerces a stringified top-level number (the backlog NaN case)', () => {
    const out = sanitizePayload({ income: '55000' }, SCHEMAS);
    expect(out.income).toBe(55000);
  });

  it('coerces a stringified nested numeric field but leaves string fields alone', () => {
    const out = sanitizePayload(
      { assets: { portfolio: '5000', taxRate: 22 }, loan: { laanebelop: '2000000', gyldigTil: '2026-12-31' } },
      SCHEMAS,
    );
    expect((out.assets as Record<string, unknown>).portfolio).toBe(5000);
    expect((out.assets as Record<string, unknown>).taxRate).toBe(22);
    expect((out.loan as Record<string, unknown>).laanebelop).toBe(2000000);
    expect((out.loan as Record<string, unknown>).gyldigTil).toBe('2026-12-31'); // untouched
  });

  it('drops an unparseable numeric field so the merge can restore the default', () => {
    const out = sanitizePayload({ assets: { portfolio: 'oops', houseValue: 1000 } }, SCHEMAS);
    expect('portfolio' in (out.assets as object)).toBe(false); // dropped → default fills it
    expect((out.assets as Record<string, unknown>).houseValue).toBe(1000);
  });

  it('sanitizes number records, dropping bad entries', () => {
    const out = sanitizePayload(
      { monthlyIncomes: { '2026-01': '50000', '2026-02': 'x', '2026-03': 48000 } },
      SCHEMAS,
    );
    expect(out.monthlyIncomes).toEqual({ '2026-01': 50000, '2026-03': 48000 });
  });

  it('coerces locale-string amounts inside fixedExpenses and dailyTransactions', () => {
    const out = sanitizePayload(
      {
        fixedExpenses: [{ id: 'a', name: 'Rent', amount: '5 000' }],
        dailyTransactions: [{ id: 't1', date: '2026-07-01', description: 'Coffee', amount: '1,5' }],
      },
      SCHEMAS,
    );
    expect((out.fixedExpenses as Record<string, unknown>[])[0].amount).toBe(5000);
    expect((out.dailyTransactions as Record<string, unknown>[])[0].amount).toBe(1.5);
  });

  it('keeps only finite, non-negative OTP bonus amounts posted per year', () => {
    const out = sanitizePayload(
      { pension: { otpBalance: 1, otpBonusPostedByYear: { '2025': '1 200', '2026': 300, a: -5, b: 'x', c: null, d: Infinity } } },
      SCHEMAS,
    );
    expect((out.pension as Record<string, unknown>).otpBonusPostedByYear).toEqual({ '2025': 1200, '2026': 300 });
    const arr = sanitizePayload({ pension: { otpBonusPostedByYear: [5] } }, SCHEMAS);
    expect((arr.pension as Record<string, unknown>).otpBonusPostedByYear).toEqual({});
  });

  it('keeps only well-formed OTP record rows with finite, non-negative amounts', () => {
    const out = sanitizePayload({ pension: { otpBonusPosted: {
      'bonus:a': { kind: 'bonus', type: 'annual', date: '2026-03-15', jobId: 'j1', pay: '100 000', otp: 5000, owed: 0 },
      'overtime:b': { kind: 'overtime', date: '2026-02-01', pay: 2000, otp: 0, owed: 100, extra: 'x' },
      'bonus:c': { kind: 'other', date: '2026-03-15', pay: 1, otp: 1 },
      'bonus:d': { kind: 'bonus', date: '2026-03-15', pay: -1, otp: 1 },
      'bonus:e': { kind: 'bonus', pay: 1, otp: 1 },
      'bonus:f': 'x',
    } } }, SCHEMAS);
    expect((out.pension as Record<string, unknown>).otpBonusPosted).toEqual({
      'bonus:a': { kind: 'bonus', type: 'annual', date: '2026-03-15', jobId: 'j1', pay: 100_000, otp: 5000 },
      'overtime:b': { kind: 'overtime', date: '2026-02-01', pay: 2000, otp: 0, owed: 100 },
    });
    // Not an object: the key goes, so an older per-year record is read, not an empty one that would post everything again.
    for (const bad of [[5], 'x', null]) {
      const arr = sanitizePayload({ pension: { otpBonusPosted: bad, otpBonusPostedByYear: { '2026': 7000 } } }, SCHEMAS);
      expect('otpBonusPosted' in (arr.pension as Record<string, unknown>)).toBe(false);
    }
  });

  it('coerces bonus amounts, so a string amount reaches the OTP base as a number', () => {
    const out = sanitizePayload(
      { bonuses: [{ id: 'b1', date: '2026-03-15', type: 'annual', amount: '30 000' }, { id: 'b2', type: 'other', amount: 'x' }] },
      SCHEMAS,
    );
    const bonuses = out.bonuses as Record<string, unknown>[];
    expect(bonuses[0].amount).toBe(30000);
    expect(bonuses[1].amount).toBe(0);
  });

  it('coerces overtime amounts and drops a non-string OTP job link', () => {
    const out = sanitizePayload(
      { overtime: [{ id: 'o1', date: '2026-03-15', hours: 5, amount: '4 000' }], pension: { otpBalance: 1, otpJobId: 7 } },
      SCHEMAS,
    );
    expect((out.overtime as Record<string, unknown>[])[0].amount).toBe(4000);
    expect('otpJobId' in (out.pension as Record<string, unknown>)).toBe(false);
    const kept = sanitizePayload({ pension: { otpJobId: 'j1' } }, SCHEMAS);
    expect((kept.pension as Record<string, unknown>).otpJobId).toBe('j1');
  });

  it('coerces debts numeric fields and leaves non-numeric item fields alone', () => {
    const out = sanitizePayload(
      { debts: [{ id: 'd1', name: 'Card', type: 'credit_card', balance: '12 000', rate: '21,9', minPayment: 500 }] },
      SCHEMAS,
    );
    const debt = (out.debts as Record<string, unknown>[])[0];
    expect(debt.balance).toBe(12000);
    expect(debt.rate).toBe(21.9);
    expect(debt.minPayment).toBe(500);
    expect(debt.name).toBe('Card');
    expect(debt.type).toBe('credit_card');
  });

  it('fills an absent debt balance, rate and minPayment with 0 (payoff maths reads them)', () => {
    const out = sanitizePayload(
      {
        debts: [{ id: 'd1', name: 'Loan', type: 'other' }],
        balanceSnapshots: { '2026-06': { debts: [{ id: 'd1', name: 'Loan', balance: 5000 }] } },
      },
      SCHEMAS,
    );
    const debt = (out.debts as Record<string, unknown>[])[0];
    expect(debt.balance).toBe(0);
    expect(debt.rate).toBe(0);
    expect(debt.minPayment).toBe(0);
    expect(debt.name).toBe('Loan');
    // creditLimit is optional (absent = no credit frame), so it stays absent.
    expect('creditLimit' in debt).toBe(false);
    const snap = (out.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-06'];
    const snapDebt = (snap.debts as Record<string, unknown>[])[0];
    expect(snapDebt.balance).toBe(5000);
    expect(snapDebt.minPayment).toBe(0);
  });

  it('marks a debt whose payment it fills as unknown, and only that debt', () => {
    const out = sanitizePayload(
      {
        debts: [
          { id: 'absent', name: 'A', type: 'other', balance: 1000, rate: 5 },
          { id: 'garbage', name: 'B', type: 'other', balance: 1000, rate: 5, minPayment: 'x' },
          { id: 'zero', name: 'C', type: 'other', balance: 1000, rate: 5, minPayment: 0 },
          { id: 'text', name: 'D', type: 'other', balance: 1000, rate: 5, minPayment: '1 500' },
          { id: 'card', name: 'E', type: 'credit_card', balance: 1000, revolving: true },
        ],
        balanceSnapshots: { '2026-06': { debts: [{ id: 'absent', name: 'A', balance: 5000 }] } },
      },
      SCHEMAS,
    );
    const flags = (out.debts as Record<string, unknown>[]).map((d) => [d.id, d.minPaymentUnknown, d.minPayment]);
    expect(flags).toEqual([
      ['absent', true, 0],
      ['garbage', true, 0],
      ['zero', undefined, 0],
      ['text', undefined, 1500],
      // A revolving line is paid in full, so it has no payment to miss.
      ['card', undefined, 0],
    ]);
    // Snapshots are records of a past month, not the debt the user edits.
    const snap = (out.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-06'];
    expect('minPaymentUnknown' in (snap.debts as Record<string, unknown>[])[0]).toBe(false);
  });

  it('drops a stored unknown-payment mark once the debt has a payment above 0', () => {
    const out = sanitizePayload(
      {
        debts: [
          { id: 'paid', name: 'A', type: 'other', balance: 1000, rate: 5, minPayment: '1 200', minPaymentUnknown: true },
          { id: 'zero', name: 'B', type: 'other', balance: 1000, rate: 5, minPayment: 0, minPaymentUnknown: true },
        ],
      },
      SCHEMAS,
    );
    const [paid, zero] = out.debts as Record<string, unknown>[];
    expect('minPaymentUnknown' in paid).toBe(false);
    expect(paid.minPayment).toBe(1200);
    // A 0 is still the placeholder, so its mark stays.
    expect(zero.minPaymentUnknown).toBe(true);
  });

  it('keeps a stored unknown-payment mark through a later load', () => {
    const once = sanitizePayload({ debts: [{ id: 'd1', name: 'A', type: 'other', balance: 1000, rate: 5 }] }, SCHEMAS);
    const twice = sanitizePayload(JSON.parse(JSON.stringify(once)), SCHEMAS);
    expect((twice.debts as Record<string, unknown>[])[0].minPaymentUnknown).toBe(true);
  });

  it('zeroes garbage array-item numbers (no default merge exists to restore them)', () => {
    const out = sanitizePayload(
      {
        fixedExpenses: [{ id: 'a', name: 'Rent', amount: 'oops' }],
        debts: [{ id: 'd1', name: 'Loan', type: 'other', balance: 'x', rate: NaN, minPayment: 100 }],
      },
      SCHEMAS,
    );
    expect((out.fixedExpenses as Record<string, unknown>[])[0].amount).toBe(0);
    const debt = (out.debts as Record<string, unknown>[])[0];
    expect(debt.balance).toBe(0);
    expect(debt.rate).toBe(0);
    expect(debt.minPayment).toBe(100);
  });

  it('leaves array items with missing numeric fields and non-object entries untouched', () => {
    const out = sanitizePayload(
      { fixedExpenses: [{ id: 'a', name: 'No amount yet' }, 'junk'] },
      SCHEMAS,
    );
    const items = out.fixedExpenses as unknown[];
    expect('amount' in (items[0] as object)).toBe(false);
    expect(items[1]).toBe('junk');
  });

  it('coerces nested numbers inside balanceSnapshots via the same schemas', () => {
    const out = sanitizePayload(
      {
        balanceSnapshots: {
          '2026-06': {
            assets: { portfolio: '5 000', taxRate: 'bad', houseValue: 3000000 },
            loan: { laanebelop: '2 000 000', gyldigTil: '2026-12-31' },
            housingMode: 'first_buyer',
          },
        },
      },
      SCHEMAS,
    );
    const snap = (out.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-06'];
    const snapAssets = snap.assets as Record<string, unknown>;
    expect(snapAssets.portfolio).toBe(5000);
    expect(snapAssets.taxRate).toBe(0); // garbage → 0, snapshots get no default merge
    expect(snapAssets.houseValue).toBe(3000000);
    expect((snap.loan as Record<string, unknown>).laanebelop).toBe(2000000);
    expect((snap.loan as Record<string, unknown>).gyldigTil).toBe('2026-12-31'); // string field untouched
    expect(snap.housingMode).toBe('first_buyer');
  });

  it('coerces the debts array inside balanceSnapshots like top-level debts', () => {
    const out = sanitizePayload(
      {
        balanceSnapshots: {
          '2026-06': {
            debts: [{ id: 'd1', name: 'Lån', balance: '5 000', rate: 'bad', minPayment: 100 }],
          },
        },
      },
      SCHEMAS,
    );
    const snap = (out.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-06'];
    const snapDebt = (snap.debts as Record<string, unknown>[])[0];
    expect(snapDebt.balance).toBe(5000);
    expect(snapDebt.rate).toBe(0); // garbage → 0, snapshots get no default merge
    expect(snapDebt.minPayment).toBe(100);
    expect(snapDebt.name).toBe('Lån');
  });

  it('coerces the v2 snapshot fields (fixedExpenses, assumptions, categoryBudgets)', () => {
    const out = sanitizePayload(
      {
        balanceSnapshots: {
          '2026-06': {
            v: 2,
            source: 'auto',
            fixedExpenses: [{ id: 'fx1', name: 'Mat', amount: '6 500', type: 'variable' }],
            assumptions: { savingsTargetPercent: '20', growthReturnRate: 'bad', houseGrowthRate: 3 },
            categoryBudgets: { groceries: '4 000', transport: 'nope' },
          },
        },
      },
      SCHEMAS,
    );
    const snap = (out.balanceSnapshots as Record<string, Record<string, unknown>>)['2026-06'];
    expect((snap.fixedExpenses as Record<string, unknown>[])[0].amount).toBe(6500);
    const assumptions = snap.assumptions as Record<string, unknown>;
    expect(assumptions.savingsTargetPercent).toBe(20);
    expect(assumptions.growthReturnRate).toBe(0); // garbage → 0 (no downstream merge)
    expect(assumptions.houseGrowthRate).toBe(3);
    const budgets = snap.categoryBudgets as Record<string, unknown>;
    expect(budgets.groceries).toBe(4000);
    expect(budgets.transport).toBeUndefined(); // unparseable record entry dropped
    expect(snap.v).toBe(2);
    expect(snap.source).toBe('auto');
  });

  it('leaves a v1 snapshot (no new fields) untouched', () => {
    const v1 = {
      balanceSnapshots: {
        '2026-05': {
          assets: { portfolio: 5000, houseValue: 3000000 },
          loan: { laanebelop: 2000000, gyldigTil: '2026-12-31' },
          housingMode: 'first_buyer',
        },
      },
    };
    const out = sanitizePayload({ ...v1 }, SCHEMAS);
    expect(out.balanceSnapshots).toEqual(v1.balanceSnapshots);
  });

  it('leaves unrelated fields and clean data untouched', () => {
    const clean = { income: 50000, lang: 'nb', region: 'no', fixedExpenses: [{ id: 'a', amount: 100 }] };
    expect(sanitizePayload({ ...clean }, SCHEMAS)).toEqual(clean);
  });

  it('passes through null / non-object input (first-run guard is the caller\'s job)', () => {
    expect(sanitizePayload(null as unknown as Record<string, unknown>, SCHEMAS)).toBeNull();
  });
});

describe('sanitizePayload: mortgage term stamps', () => {
  const schemas = { homeowner: { currentMortgageBalance: 0, nedbetalingstid: 0 } };
  it('keeps both asOf months on an imported homeowner slice', () => {
    const out = sanitizePayload({
      homeowner: { currentMortgageBalance: 3000000, nedbetalingstid: 24.25, nedbetalingstidAsOf: '2026-05', currentMortgageBalanceAsOf: '2026-04' },
    }, schemas) as { homeowner: Record<string, unknown> };
    expect(out.homeowner).toMatchObject({ nedbetalingstidAsOf: '2026-05', currentMortgageBalanceAsOf: '2026-04' });
  });
  it('a numeric asOf from a bad import does not crash the term readers', () => {
    const out = sanitizePayload({
      homeowner: { currentMortgageBalance: 3000000, nedbetalingstid: 25, nedbetalingstidAsOf: 202605, currentMortgageBalanceAsOf: 202604 },
    }, schemas) as { homeowner: Record<string, unknown> };
    expect(effectiveRemainingMonths(out.homeowner, '2030-01')).toBe(300);
    expect(paymentTermMonths(out.homeowner)).toBe(300);
  });
});

describe('sanitizePayload: the own-use fields of a second home', () => {
  const run = (s: object): object => sanitizePayload({ secondHomeScenarios: [{ id: 'sh1', ...s }] }, {}).secondHomeScenarios[0];
  it('keeps valid values and coerces numeric strings', () => {
    expect(run({ homeUse: 'own', letTerm: 'short', letScope: 'whole', letMonths: '2,5', ownSharePct: 0, wealthTaxFromBalances: false }))
      .toEqual({ id: 'sh1', homeUse: 'own', letTerm: 'short', letScope: 'whole', letMonths: 2.5, ownSharePct: 0, wealthTaxFromBalances: false });
  });
  it('repairs the loan type and the own use of the same scenario', () => {
    expect(run({ loanType: 'serial', homeUse: 'own', letMonths: 13 })).toEqual({ id: 'sh1', loanType: 'serial', homeUse: 'own' });
    expect(run({ loanType: 'x', homeUse: 'x', letMonths: 3 })).toEqual({ id: 'sh1', letMonths: 3 });
  });
  it('drops what the server would refuse, so the default applies and not a 0', () => {
    expect(run({ homeUse: 'x', letTerm: null, letScope: 1, ownSharePct: 'abc', letMonths: 13, livedMonths: -1, holidayYears: 9, wealthTaxFromBalances: 'yes' }))
      .toEqual({ id: 'sh1' });
  });
});

describe('sanitizePayload: next-home ownership share', () => {
  // DEFAULT_TRANSITION carries nextHomeOwnershipPct, so it is a numeric field of the schema.
  const schemas = { transition: { currentHouseValue: 0, nextHomeOwnershipPct: 100 } };
  const run = (v: unknown): Record<string, unknown> =>
    sanitizePayload({ transition: { currentHouseValue: 1, nextHomeOwnershipPct: v } }, schemas).transition;
  it('keeps a valid share and coerces a numeric string', () => {
    expect(run(50).nextHomeOwnershipPct).toBe(50);
    expect(run('62,5').nextHomeOwnershipPct).toBe(62.5);
  });
  it('drops an unparseable share so the default merges back in', () => {
    expect('nextHomeOwnershipPct' in run('abc')).toBe(false);
  });
});

describe('switches and past rates that the server or the maths cannot use', () => {
  it('drops a followsLoan or rollover that is not true or false', () => {
    const fixedExpenses = [
      { id: 'a', amount: 1, followsLoan: 'yes', rollover: 1 }, { id: 'b', amount: 1, followsLoan: true, rollover: false }, { id: 'c', amount: 1 }, null,
    ];
    const s = sanitizePayload({ fixedExpenses, balanceSnapshots: { '2026-01': { fixedExpenses } } }, {});
    const want = [{ id: 'a', amount: 1 }, fixedExpenses[1], fixedExpenses[2], null];
    expect(s.fixedExpenses).toStrictEqual(want);
    expect((s.balanceSnapshots as Record<string, unknown>)['2026-01']).toStrictEqual({ fixedExpenses: want });
  });

  it('drops a past rate that ends this month or later, in a recorded month by that month', () => {
    const rateHistory = [{ ratePct: 3, until: '2024-01' }, { ratePct: 4, until: '2099-01' }];
    const s = sanitizePayload({
      homeowner: { rateHistory }, debts: [{ id: 'd', balance: 1, rate: 1, minPayment: 1, rateHistory: [rateHistory[1]] }],
      balanceSnapshots: { '2023-05': { homeowner: { rateHistory } } },
    }, {});
    expect(s.homeowner).toEqual({ rateHistory: [rateHistory[0]] });
    expect(s.debts).toEqual([{ id: 'd', balance: 1, rate: 1, minPayment: 1 }]);
    expect((s.balanceSnapshots as Record<string, unknown>)['2023-05']).toEqual({ homeowner: {} });
  });
});

describe('sanitizePayload: filled-in history', () => {
  const run = (v: unknown) => sanitizePayload({ netWorthHistoryDeductions: v }, {}).netWorthHistoryDeductions;
  it('keeps numbers, coerces a numeric string and drops what the server would refuse', () => {
    expect(run({ '2026-05': { debt: '1000', coOwners: -5 }, '2026-06': { debt: -1 }, '2026-07': { debt: 'x', coOwners: 0, ownPct: '50', debtPct: -1 }, nope: { debt: 1 }, '2026-08': 4 }))
      .toEqual({ '2026-05': { debt: 1000, coOwners: -5 }, '2026-07': { coOwners: 0, ownPct: 50 } });
    expect(run([])).toBeUndefined();
  });
  it('drops an estimate mark that is not true', () => {
    const out = sanitizePayload({ balanceSnapshots: { '2026-05': { debts: [], debtsEstimated: 'x' }, '2026-06': { debts: [], debtsEstimated: true } } }, {});
    expect(out.balanceSnapshots).toEqual({ '2026-05': { debts: [] }, '2026-06': { debts: [], debtsEstimated: true } });
  });
});
