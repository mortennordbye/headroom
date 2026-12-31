import { describe, it, expect } from 'vitest';
import { isValidFinancePayload } from './payload.js';

const blob = (assets = {}, fixedExpenses = []) => ({ income: 1, assets, fixedExpenses, dailyTransactions: [] });

describe('isValidFinancePayload', () => {
  it('accepts the core shape and rejects what clearly is not the blob', () => {
    expect(isValidFinancePayload(blob())).toBe(true);
    for (const bad of [null, [], 42, { income: 1 }, { ...blob(), dailyTransactions: {} }]) {
      expect(isValidFinancePayload(bad)).toBe(false);
    }
  });

  it('accepts outlay rows (segment and refunded mark) and outlay rules', () => {
    const rows = [
      { id: 'a', date: '2026-11-24', description: 'Lunsj', amount: 400, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual' } },
      { id: 'c', date: '2026-11-24', description: 'Hotell', amount: 900, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual', amount: 200, settled: '2026-12', earlier: [{ month: '2026-11', source: 'payslip', ref: '3-2026', amount: 300 }] } },
      { id: 'b', date: '2026-11-25', description: 'Refusjon', amount: 400, kind: 'income', segment: 'outlay' },
    ];
    expect(isValidFinancePayload({ ...blob(), dailyTransactions: rows, outlayRules: [{ id: 'o', match: 'Lunsj' }] })).toBe(true);
  });

  it('accepts the other account of a transaction as text only', () => {
    const valid = (n) => isValidFinancePayload({ ...blob(), dailyTransactions: [{ id: 'a', date: '2026-11-24', description: 'x', amount: 1, counterpartyAccountNumber: n }] });
    expect([valid(undefined), valid('12345678903'), valid(12345678903), valid(null), valid({})]).toEqual([true, true, false, false, false]);
  });

  it('accepts a profile as absent or with usable spouse figures, nothing else', () => {
    for (const ok of [{}, { name: 'A', riskProfile: 'low' }, { civilStatus: 'married', spouseNetWealth: -5, interestSharePct: 100 }]) {
      expect(isValidFinancePayload({ ...blob(), profile: ok })).toBe(true);
    }
    for (const bad of [[], 'x', { civilStatus: 'cohabitant' }, { spouseNetWealth: '5' }, { spouseNetWealth: NaN }, { interestSharePct: 101 }, { interestSharePct: -1 }]) {
      expect(isValidFinancePayload({ ...blob(), profile: bad })).toBe(false);
    }
    expect(isValidFinancePayload(blob({ coOwners: [{ id: 'a', name: 'A', ownershipPct: 50, spouse: true }] }))).toBe(true);
    expect(isValidFinancePayload(blob({ coOwners: [{ id: 'a', name: 'A', ownershipPct: 50, spouse: 'yes' }] }))).toBe(false);
  });

  it('accepts the own-use fields of a second home in their range, nothing else', () => {
    const scenarios = (s) => ({ ...blob(), secondHomeScenarios: [{ id: 'sh1', name: 'A', ...s }] });
    for (const ok of [{}, { homeUse: 'own', letTerm: 'short', letScope: 'whole', ownSharePct: 0, letMonths: 12, livedMonths: 24, wealthTaxFromBalances: false }, { homeUse: 'holiday', holidayYears: 8 }]) {
      expect(isValidFinancePayload(scenarios(ok))).toBe(true);
    }
    for (const bad of [{ homeUse: 'x' }, { letTerm: null }, { letScope: 1 }, { ownSharePct: 101 }, { letMonths: 13 }, { livedMonths: -1 }, { holidayYears: '5' }, { wealthTaxFromBalances: 'yes' }]) {
      expect(isValidFinancePayload(scenarios(bad))).toBe(false);
    }
  });

  it('accepts reminders as absent or an object of objects, nothing else', () => {
    expect(isValidFinancePayload({ ...blob(), reminders: { items: {}, snoozedUntil: {}, skipped: {} } })).toBe(true);
    for (const bad of [null, [], 'x', { items: [] }, { skipped: 'x' }]) {
      expect(isValidFinancePayload({ ...blob(), reminders: bad })).toBe(false);
    }
  });

  it('accepts companies as absent or three arrays of objects, nothing else', () => {
    const ok = { companies: [{ id: 'a', name: 'A' }], others: [], links: [{ owner: 'me', company: 'a', pct: 100 }] };
    expect(isValidFinancePayload({ ...blob(), companies: ok })).toBe(true);
    const tooMany = Array.from({ length: 1001 }, () => ({}));
    for (const bad of [null, [], 'x', { companies: [] }, { ...ok, links: 'x' }, { ...ok, others: [1] }, { ...ok, links: tooMany }]) {
      expect(isValidFinancePayload({ ...blob(), companies: bad })).toBe(false);
    }
  });

  it('accepts company plans as absent or structures with an id', () => {
    const st = { companies: [{ id: 'a' }], others: [], links: [] };
    expect(isValidFinancePayload({ ...blob(), companies: { ...st, plans: [{ id: 'p', name: 'P', ...st }] } })).toBe(true);
    for (const plans of [null, 'x', [{ ...st }], [{ id: 'p', companies: [] }], Array.from({ length: 51 }, (_, i) => ({ id: `p${i}`, ...st }))]) {
      expect(isValidFinancePayload({ ...blob(), companies: { ...st, plans } })).toBe(false);
    }
  });

  it('accepts the companies summary on assets as absent or three finite numbers', () => {
    const b = blob();
    expect(isValidFinancePayload({ ...b, assets: { ...b.assets, companies: { value: 1, wealthShares: 2, wealthOther: 0 } } })).toBe(true);
    for (const bad of [null, 1, { value: 1 }, { value: 1, wealthShares: NaN, wealthOther: 0 }, { value: '1', wealthShares: 0, wealthOther: 0 }]) {
      expect(isValidFinancePayload({ ...b, assets: { ...b.assets, companies: bad } })).toBe(false);
    }
  });

  it('accepts a row marked as not a transfer', () => {
    const rows = [{ id: 'a', date: '2026-11-24', description: 'Overføring', amount: 400, segment: 'notTransfer' }];
    expect(isValidFinancePayload({ ...blob(), dailyTransactions: rows })).toBe(true);
  });

  it('accepts pension.foreignPensions as absent or a list of well-formed rows', () => {
    const row = { id: 'a', name: 'IRA', country: 'USA', kind: 'account', amount: 100, startAge: 67, growthRate: 5, payoutYears: 10, tax: 'pension' };
    const ok = (foreignPensions) => isValidFinancePayload({ ...blob(), pension: { otpBalance: 0, foreignPensions } });
    expect(ok(undefined)).toBe(true);
    expect(ok([])).toBe(true);
    expect(ok([row, { id: 'i', name: 'P', country: 'UK', kind: 'income', amount: 5, per: 'month', startAge: 68, tax: 'percent', taxPct: 15, currency: 'GBP', foreignAmount: 1 }])).toBe(true);
    for (const bad of [
      {}, [null], [{ ...row, id: '' }], [{ ...row, amount: -1 }], [{ ...row, amount: '1' }], [{ ...row, startAge: 200 }], [{ ...row, tax: 'none' }],
      [{ ...row, kind: 'x' }], [{ ...row, payoutYears: 0 }], [{ ...row, taxPct: 101 }], [{ ...row, inWealthTax: 'yes' }], Array(51).fill(row),
    ]) expect(ok(bad)).toBe(false);
  });

  it('accepts assets.bufferEarmarks as absent or a list of well-formed rows', () => {
    expect(isValidFinancePayload(blob({ bufferEarmarks: [] }))).toBe(true);
    expect(isValidFinancePayload(blob({ bufferEarmarks: [{ id: 'e', label: 'Ferie', amount: 100, until: '2027-06' }] }))).toBe(true);
    expect(isValidFinancePayload(blob({ bufferEarmarks: [{ id: 'e', label: 'Ferie', amount: 100 }] }))).toBe(true);
    for (const bad of [
      {}, [null], [{ id: 'e', label: 'x', amount: -1 }], [{ id: 'e', label: 'x', amount: '100' }],
      [{ label: 'x', amount: 1 }], [{ id: 'e', label: 'x', amount: 1, until: '2027-13' }],
    ]) expect(isValidFinancePayload(blob({ bufferEarmarks: bad }))).toBe(false);
  });

  it('accepts the portfolio account as absent, a known type and an amount of 0 or more', () => {
    for (const a of [{}, { portfolioAccountType: 'ordinary' }, { portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 0 }, { portfolioDeposits: 5, portfolioDepositsAsOf: '2026-05-03' }]) {
      expect(isValidFinancePayload(blob(a))).toBe(true);
    }
    for (const a of [{ portfolioAccountType: 'x' }, { portfolioAccountType: null }, { portfolioDeposits: -1 }, { portfolioDeposits: '5' }, { portfolioDeposits: null }, { portfolioDepositsAsOf: '2026-05' }, { portfolioDepositsAsOf: 5 }, { portfolioDepositsAsOf: null }]) {
      expect(isValidFinancePayload(blob(a)), JSON.stringify(a)).toBe(false);
    }
  });

  it('accepts followsLoan on a fixed expense as absent or a boolean', () => {
    expect(isValidFinancePayload(blob({}, [{ id: 'e', followsLoan: true }, { id: 'f' }]))).toBe(true);
    for (const followsLoan of [null, 'true', 1]) expect(isValidFinancePayload(blob({}, [{ id: 'e', followsLoan }]))).toBe(false);
  });

  it('accepts loan types and past rates as absent or well-formed, nothing else', () => {
    const ok = { homeowner: { loanType: 'serial', rateHistory: [{ ratePct: 4.5, until: '2026-06' }] }, loan: { loanType: 'annuity' }, debts: [{ id: 'd', loanType: 'serial', rateHistory: [{ ratePct: 0, until: '2026-06' }] }, { id: 'e' }] };
    expect(isValidFinancePayload({ ...blob(), ...ok })).toBe(true);
    expect(isValidFinancePayload({ ...blob(), homeowner: { rateHistory: [] }, loan: {}, debts: [] })).toBe(true);
    for (const bad of [
      { homeowner: { loanType: 'x' } }, { secondHomeScenarios: [{ id: 's', loanType: 1 }] }, { loan: { loanType: null } }, { debts: [{ id: 'd', loanType: 1 }] }, { debts: [{ id: 'd', rateHistory: [{ ratePct: 1 }] }] },
      ...[{}, [null], [{ ratePct: '4', until: '2026-06' }], [{ ratePct: -1, until: '2026-06' }], [{ ratePct: 4, until: '2026-13' }]]
        .map((rateHistory) => ({ homeowner: { rateHistory } })),
    ]) expect(isValidFinancePayload({ ...blob(), ...bad })).toBe(false);
  });

  it('accepts the interest on the loan before a move as absent or a year with an amount, nothing else', () => {
    const on = (priorLoanInterest) => isValidFinancePayload({ ...blob(), homeowner: { priorLoanInterest } });
    for (const ok of [undefined, { year: 2026, amount: 0 }, { year: 2026, amount: 37270.5 }]) expect(on(ok)).toBe(true);
    for (const bad of [null, 5, [], {}, { year: 2026 }, { year: '2026', amount: 1 }, { year: 2026.5, amount: 1 }, { year: 2026, amount: -1 }, { year: 2026, amount: '1' }]) expect(on(bad)).toBe(false);
  });

  it('accepts assets.bsuUsed as absent or a boolean, nothing else', () => {
    expect(isValidFinancePayload(blob({ bsuUsed: true }))).toBe(true);
    expect(isValidFinancePayload(blob({ bsuUsed: false }))).toBe(true);
    for (const bad of ['true', 1, null]) expect(isValidFinancePayload(blob({ bsuUsed: bad }))).toBe(false);
  });

  it('accepts skatteetaten as absent, null or an import with settlements, nothing else', () => {
    const ok = { importedAt: '2026-12-06', lastMonth: '2026-10', settlements: [{ year: 2025, income: 1, withheld: 2, assessedTax: 1 }], prognosis: null };
    expect(isValidFinancePayload({ ...blob(), skatteetaten: null })).toBe(true);
    expect(isValidFinancePayload({ ...blob(), skatteetaten: ok })).toBe(true);
    for (const bad of [[], 'x', { ...ok, settlements: {} }, { ...ok, settlements: [{ year: 2025, income: 'x', withheld: 0, assessedTax: 0 }] }]) {
      expect(isValidFinancePayload({ ...blob(), skatteetaten: bad })).toBe(false);
    }
  });

  it('accepts touched as absent or field paths mapped to months, nothing else', () => {
    expect(isValidFinancePayload({ ...blob(), touched: {} })).toBe(true);
    expect(isValidFinancePayload({ ...blob(), touched: { 'pension.otpGrowthRate': '2026-11' } })).toBe(true);
    for (const bad of [[], 'x', null, { a: '2026-13' }, { a: 1 }]) {
      expect(isValidFinancePayload({ ...blob(), touched: bad })).toBe(false);
    }
  });

  describe('assets.departedPaydowns (optional)', () => {
    const departed = (v) => isValidFinancePayload(blob({ departedPaydowns: v }));

    it('accepts a stamp per loan, with or without uncovered months', () => {
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': 0, '2026-04': 1200.5 } } })).toBe(true);
      expect(departed({ 'debt:abc-123': { lastPostedMonth: '2026-12' } })).toBe(true);
      expect(departed({})).toBe(true);
    });

    it('rejects a key that is not a loan', () => {
      expect(departed({ house: { lastPostedMonth: '2026-06' } })).toBe(false);
      expect(departed({ 'debt:': { lastPostedMonth: '2026-06' } })).toBe(false);
    });

    it('rejects a month that is not yyyy-MM', () => {
      for (const m of ['2026-13', '2026-00', 'June', '2026-6', undefined]) {
        expect(departed({ mortgage: { lastPostedMonth: m } })).toBe(false);
      }
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-13': 0 } } })).toBe(false);
    });

    it('rejects negative or non-finite uncovered amounts, and non-objects', () => {
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': -1 } } })).toBe(false);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', uncoveredMonths: { '2026-05': null } } })).toBe(false);
      expect(departed([1])).toBe(false);
      expect(departed({ mortgage: [] })).toBe(false);
    });

    it("checks a plan paydown's flag and what it moved", () => {
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', extraPrincipal: true, moved: { '2026-05': 2000 } } })).toBe(true);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', extraPrincipal: 'yes' } })).toBe(false);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', moved: { '2026-05': -1 } } })).toBe(false);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', moved: { May: 1 } } })).toBe(false);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', movedCharged: { '2026-05': 4500 } } })).toBe(true);
      expect(departed({ mortgage: { lastPostedMonth: '2026-06', movedCharged: { '2026-05': 'x' } } })).toBe(false);
    });
  });

  it("checks a fixed expense's uncovered months the same way", () => {
    expect(isValidFinancePayload(blob({}, [{ id: 'e', uncoveredMonths: { '2026-05': 0 } }]))).toBe(true);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', uncoveredMonths: { May: 0 } }]))).toBe(false);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', uncoveredMonths: { '2026-05': -5 } }]))).toBe(false);
  });

  it("checks what a fixed expense moved free of interest the same way", () => {
    expect(isValidFinancePayload(blob({}, [{ id: 'e', moved: { '2026-05': 2000 } }]))).toBe(true);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', moved: { May: 1 } }]))).toBe(false);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', moved: { '2026-05': NaN } }]))).toBe(false);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', movedCharged: { '2026-05': 4500 } }]))).toBe(true);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', movedCharged: { '2026-05': -1 } }]))).toBe(false);
  });

  it("accepts a fixed expense's rollover switch only as a boolean", () => {
    expect(isValidFinancePayload(blob({}, [{ id: 'e', rollover: true }]))).toBe(true);
    expect(isValidFinancePayload(blob({}, [{ id: 'e', rollover: 'yes' }]))).toBe(false);
  });

  it('checks billed hours and a job\'s billing fields', () => {
    const row = { id: 'b', jobId: 'j', periodMonth: '2026-10', hours: 120, rate: 1200 };
    const ok = (billedHours, jobs = []) => isValidFinancePayload({ ...blob({}, []), billedHours, jobs });
    expect(ok(undefined)).toBe(true);
    expect(ok([row])).toBe(true);
    for (const bad of ['x', [null], [{ ...row, hours: -1 }], [{ ...row, rate: '1200' }], [{ ...row, hours: null }], [{ ...row, periodMonth: '2026-13' }], [{ ...row, jobId: undefined }]]) {
      expect(ok(bad)).toBe(false);
    }
    expect(ok([], [{ id: 'j', billingRate: 1200, commissionPct: 5 }])).toBe(true);
    expect(ok([], [{ id: 'j', billingRate: '1200' }])).toBe(false);
  });

  it('takes amounts out of a recorded total by month, and an estimate mark on a stored month', () => {
    const ok = (netWorthHistoryDeductions, balanceSnapshots) => isValidFinancePayload({ ...blob({}, []), netWorthHistoryDeductions, balanceSnapshots });
    expect(ok(undefined)).toBe(true);
    expect(ok({ '2026-05': { debt: 0 }, '2026-06': { debt: 1000, coOwners: -5, ownPct: 50, debtPct: 0 } }, { '2026-07': { debtsEstimated: true } })).toBe(true);
    for (const bad of [[], 'x', { '2026-13': { debt: 1 } }, { '2026-05': 5 }, { '2026-05': { debt: -1 } }, { '2026-05': { debt: '1' } }, { '2026-05': { coOwners: null } }]) {
      expect(ok(bad)).toBe(false);
    }
    expect(ok(undefined, { '2026-07': { debtsEstimated: 'yes' } })).toBe(false);
  });
});
