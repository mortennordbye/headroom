import { describe, it, expect } from 'vitest';
import type { MonthlyPayslip } from '../../context/FinanceContext';
import {
  aMeldingOpen, applySkatteetatenIncomes, applySkatteetatenPayslips, monthTotals, parseSkatteetatenExport, parseSkatteetatenLink, planSkatteetatenImport, prognosisIncomeGap, sanitizeSkatteetatenData,
  settlementResult, settlementsFrom, SkatteetatenFormatError,
} from './model';

// Made-up figures throughout.
const file = (over: Record<string, unknown> = {}) => JSON.stringify({
  format: 'headroom-skatteetaten',
  version: 1,
  fetchedAt: '2026-12-06',
  months: [
    { period: '2025-11', employer: 'Firma A', gross: 50000, withheld: 15000, base: 45000, holidayPaid: 0 },
    { period: '2025-12', employer: 'Firma A', gross: 50000, withheld: 7500, base: 45000, holidayPaid: 0 },
    { period: '2026-01', employer: 'Firma A', gross: 40000, withheld: 12000, base: 40000, holidayPaid: 0 },
    { period: '2026-01', employer: 'Firma B', gross: 10000, withheld: 4000, base: 10000, holidayPaid: 0 },
    { period: '2026-02', employer: 'Firma A', gross: 60000.5, cash: 59000.5, withheld: 20000, base: 40000, holidayPaid: 20000.5 },
    { period: '2026-03', employer: 'Firma A', gross: 0, withheld: 0, base: 0, holidayPaid: 0 },
    { period: '2026-04', employer: 'Firma A', gross: -3000, withheld: 0, base: 0, holidayPaid: 0 },
    { period: '2026-05', employer: 'Firma A', gross: 0, withheld: 500, base: 0, holidayPaid: 0 },
  ],
  assessments: [{ year: 2025, assessedTax: 20000 }, { year: 2024, assessedTax: 1000 }],
  taxCard: { year: 2026, kind: 'prosent', value: '35' },
  prognosis: { year: 2026, income: 600000, tax: 180000 },
  ...over,
});

const slip = (gross: number, tax: number, extra: Partial<MonthlyPayslip> = {}): MonthlyPayslip => ({ gross, tax, net: gross - tax, base: gross, ...extra });

describe('parseSkatteetatenExport', () => {
  it('reads a complete file', () => {
    const exp = parseSkatteetatenExport(file());
    expect(exp.fetchedAt).toBe('2026-12-06');
    expect(exp.months).toHaveLength(8);
    expect(exp.months[0].cash).toBe(50000); // absent cash reads as gross
    expect(exp.taxCard).toEqual({ kind: 'percent', pct: 35, year: 2026 });
    expect(exp.prognosis).toEqual({ year: 2026, income: 600000, tax: 180000 });
  });

  it('reads a table card, and drops a kind Headroom does not model', () => {
    expect(parseSkatteetatenExport(file({ taxCard: { year: 2026, kind: 'tabell', value: '8100' } })).taxCard)
      .toEqual({ kind: 'table', table: '8100', year: 2026 });
    expect(parseSkatteetatenExport(file({ taxCard: { year: 2026, kind: 'frikort', value: '' } })).taxCard).toBeNull();
    // An odd card never blocks the rest of the file.
    expect(parseSkatteetatenExport(file({ taxCard: { year: 0, kind: 'prosent', value: '33' } })).taxCard).toBeNull();
    expect(parseSkatteetatenExport(file({ taxCard: 'x' })).months).toHaveLength(8);
    expect(parseSkatteetatenExport(file({ taxCard: null, prognosis: null })).prognosis).toBeNull();
  });

  it('refuses anything that is not a complete export', () => {
    const bad = [
      'not json', '[]', JSON.stringify({ format: 'other' }), file({ version: 2 }), file({ months: 'x' }),
      file({ months: [{ period: '2026-13', gross: 1, withheld: 0, base: 0, holidayPaid: 0 }] }),
      file({ months: [{ period: '2026-01', gross: 'x', withheld: 0, base: 0, holidayPaid: 0 }] }),
      file({ assessments: [{ year: 2025, assessedTax: -1 }] }),
      file({ prognosis: { year: 2026, income: 'x', tax: 1 } }),
    ];
    for (const text of bad) expect(() => parseSkatteetatenExport(text)).toThrow(SkatteetatenFormatError);
  });

  it('keeps its messages, and tells an older file apart', () => {
    expect(() => parseSkatteetatenExport('not json')).toThrow('Filen ser ikke ut som en eksport fra Skatteetaten (ikke JSON).');
    expect(() => parseSkatteetatenExport(file({ version: 2 }))).toThrow('(versjon 2)');
    const codeOf = (text: string) => {
      try { parseSkatteetatenExport(text); } catch (e) { return (e as SkatteetatenFormatError).code; }
      return null;
    };
    expect(codeOf(file({ version: 0 }))).toBe('old-version');
    expect(() => parseSkatteetatenExport(file({ version: 0 }))).toThrow(/eldre bokmerke/);
    expect(codeOf(file({ version: 2 }))).toBe('format');
    expect(codeOf(file({ version: '0' }))).toBe('format');
  });
});

describe('parseSkatteetatenLink', () => {
  const exp = () => JSON.parse(file()) as Record<string, unknown>;
  it('reads the export and the bookmark version, as strictly as the file', () => {
    const r = parseSkatteetatenLink({ v: 1, bv: 1, src: 'skatteetaten', exp: exp() });
    expect(r).toEqual({ exp: parseSkatteetatenExport(file()), bookmarkVersion: 1 });
    expect(parseSkatteetatenLink({ v: 1, src: 'skatteetaten', exp: exp() })).toMatchObject({ bookmarkVersion: 0 });
  });
  it('calls a link with a bad export changed, and anything else unreadable', () => {
    expect(parseSkatteetatenLink({ v: 1, src: 'skatteetaten', exp: { ...exp(), months: 'x' } })).toBe('changed');
    expect(parseSkatteetatenLink({ v: 1, src: 'skatteetaten', exp: { ...exp(), format: 'other' } })).toBe('changed');
    expect(parseSkatteetatenLink({ v: 1, src: 'skatteetaten' })).toBeNull();
    expect(parseSkatteetatenLink({ v: 1, src: 'skatteetaten', exp: [] })).toBeNull();
    expect(parseSkatteetatenLink({ v: 1, src: 'nordnet', exp: exp() })).toBeNull();
    expect(parseSkatteetatenLink(null)).toBeNull();
  });
});

describe('monthTotals and settlements', () => {
  const exp = parseSkatteetatenExport(file());

  it('sums employers per month and drops empty months', () => {
    const t = monthTotals(exp);
    expect(t.map((m) => m.month)).toEqual(['2025-11', '2025-12', '2026-01', '2026-02', '2026-04', '2026-05']);
    expect(t[2]).toMatchObject({ gross: 50000, tax: 16000, base: 50000, employers: ['Firma A', 'Firma B'] });
    expect(t[3].holidayPaid).toBe(20000.5);
  });

  it('builds a settlement only for assessed years with a-melding months', () => {
    const s = settlementsFrom(exp);
    expect(s).toEqual([{ year: 2025, income: 100000, withheld: 22500, assessedTax: 20000 }]);
    expect(settlementResult(s[0])).toBe(2500);
    expect(settlementResult({ year: 2025, income: 1, withheld: 1000, assessedTax: 3000 })).toBe(-2000);
  });
});

describe('planSkatteetatenImport and applySkatteetatenPayslips', () => {
  const exp = parseSkatteetatenExport(file());
  const payslips: Record<string, MonthlyPayslip> = {
    '2025-11': slip(50000, 15000),                                           // same
    '2025-12': slip(48000, 7500, { net: 40000, base: 45000, holidayPay: 5000, reimbursements: [{ ref: 'r', amount: 100 }] }), // changed
    '2026-06': slip(1, 1),                                                   // not in the file: untouched
  };
  const plan = planSkatteetatenImport(exp, payslips, null);

  it('classifies each month', () => {
    expect(plan.months.map((m) => [m.month, m.kind])).toEqual([
      ['2025-11', 'same'], ['2025-12', 'changed'], ['2026-01', 'new'], ['2026-02', 'new'],
    ]); // 2026-04 (only a correction) and 2026-05 (only trekk) are new and have no pay: left out
    expect(plan.months[1].before).toEqual({ gross: 48000, tax: 7500, net: 40000 });
    expect(plan.months[1].after).toEqual({ gross: 50000, tax: 7500, net: 40000 }); // one employer, no match: net kept
    expect(plan.months[2].after.net).toBe(34000); // new: cash pay − tax
    expect(plan.taxCard).toEqual({ before: null, after: { kind: 'percent', pct: 35, year: 2026 } });
    expect(plan.data).toMatchObject({ importedAt: '2026-12-06', lastMonth: '2026-05', prognosis: { year: 2026 } });
    expect(plan.data.settlements).toHaveLength(1);
  });

  it('leaves the card out of the plan when it is unchanged', () => {
    expect(planSkatteetatenImport(exp, payslips, { kind: 'percent', pct: 35, year: 2026 }).taxCard).toBeNull();
  });

  it('updates gross and tax of a stored month and keeps the rest; a new month gets net = cash pay − tax', () => {
    const next = applySkatteetatenPayslips(payslips, plan, monthTotals(exp));
    expect(next['2025-11']).toBe(payslips['2025-11']);
    expect(next['2025-12']).toEqual({ ...payslips['2025-12'], gross: 50000, tax: 7500 });
    expect(next['2026-01']).toEqual({ gross: 50000, tax: 16000, net: 34000, base: 50000 });
    expect(next['2026-02']).toEqual({ gross: 60000.5, tax: 20000, net: 39000.5, base: 40000 });
    expect(next['2026-06']).toBe(payslips['2026-06']);
    expect(next['2026-04']).toBeUndefined();
    expect(next['2026-05']).toBeUndefined();
  });
});

describe('a month with pay from two employers (job change)', () => {
  const exp = parseSkatteetatenExport(file());
  // 2026-01 in the file: Firma A 40000 / 12000 and Firma B 10000 / 4000. The stored payslip is Firma A's.
  const stored = { '2026-01': slip(40000.4, 12000, { net: 27500, base: 40000, holidayPay: 4800 }) };

  it('adds the other employer\'s cash pay − tax to the stored net', () => {
    const plan = planSkatteetatenImport(exp, stored, null);
    const jan = plan.months.find((m) => m.month === '2026-01')!;
    expect(jan.kind).toBe('changed');
    expect(jan.before).toEqual({ gross: 40000.4, tax: 12000, net: 27500 });
    expect(jan.after).toEqual({ gross: 50000, tax: 16000, net: 33500 });
    expect(applySkatteetatenPayslips(stored, plan, monthTotals(exp))['2026-01'])
      .toEqual({ ...stored['2026-01'], gross: 50000, tax: 16000, net: 33500 });
  });

  it('keeps net when no employer matches the payslip', () => {
    const plan = planSkatteetatenImport(exp, { '2026-01': slip(45000, 13000, { net: 30000 }) }, null);
    expect(plan.months.find((m) => m.month === '2026-01')!.after.net).toBe(30000);
  });

  it('moves a budget income that was the old net, and leaves a typed one alone', () => {
    const plan = planSkatteetatenImport(exp, stored, null);
    const incomes = { '2026-01': 27500, '2025-12': 1 };
    expect(applySkatteetatenIncomes(incomes, plan)).toEqual({ '2026-01': 33500, '2025-12': 1 });
    const typed = { '2026-01': 30000 };
    expect(applySkatteetatenIncomes(typed, plan)).toBe(typed);
    const none = {};
    expect(applySkatteetatenIncomes(none, plan)).toBe(none);
  });
});

describe('a month whose a-melding is not due yet', () => {
  // Fetched 2026-12-17: December's a-melding is due in January and so far has
  // only a late line from the former employer, not the new employer's pay.
  const exp = parseSkatteetatenExport(file({
    fetchedAt: '2026-12-17',
    months: [
      { period: '2026-11', employer: 'Firma B', gross: 70000, withheld: 30000, base: 70000, holidayPaid: 0 },
      { period: '2026-12', employer: 'Firma A', gross: 400, withheld: 0, base: 0, holidayPaid: 0 },
    ],
  }));

  it('keeps a stored payslip and still updates a month that is due', () => {
    const stored = { '2026-11': slip(69000, 30000), '2026-12': slip(70000, 15000) };
    const plan = planSkatteetatenImport(exp, stored, null);
    expect(plan.months.map((m) => [m.month, m.kind])).toEqual([['2026-11', 'changed']]);
    expect(applySkatteetatenPayslips(stored, plan, monthTotals(exp))['2026-12']).toBe(stored['2026-12']);
  });

  it('leaves the month out when no payslip is stored too', () => {
    const plan = planSkatteetatenImport(exp, {}, null);
    expect(plan.months.map((m) => m.month)).toEqual(['2026-11']);
    expect(applySkatteetatenPayslips({}, plan, monthTotals(exp))['2026-12']).toBeUndefined();
    expect(plan.data.lastMonth).toBe('2026-11'); // the open month never reads as reported
  });

  it('is open until the a-melding is due, the day the reminder expects it', () => {
    expect(aMeldingOpen('2026-12', '2026-12-17')).toBe(true);
    expect(aMeldingOpen('2026-12', '2027-01-04')).toBe(true);
    expect(aMeldingOpen('2026-12', '2027-01-05')).toBe(false);
    expect(aMeldingOpen('2026-11', '2026-12-17')).toBe(false);
  });
});

describe('sanitizeSkatteetatenData', () => {
  it('keeps a valid value and drops bad rows', () => {
    const v = { importedAt: '2026-12-06', lastMonth: '2026-10', settlements: [{ year: 2025, income: 1, withheld: 2, assessedTax: 3 }, { year: 'x' }], prognosis: { year: 2026, income: 1, tax: 2 } };
    expect(sanitizeSkatteetatenData(v)).toEqual({ ...v, settlements: [v.settlements[0]] });
  });

  it('reads malformed values as null', () => {
    for (const bad of [null, 'x', [], { importedAt: 'yesterday' }]) expect(sanitizeSkatteetatenData(bad)).toBeNull();
    expect(sanitizeSkatteetatenData({ importedAt: '2026-12-06', lastMonth: 'x', settlements: 'x', prognosis: 'x' }))
      .toEqual({ importedAt: '2026-12-06', lastMonth: null, settlements: [], prognosis: null });
  });
});

describe('prognosisIncomeGap', () => {
  const p = { year: 2026, income: 600000, tax: 150000 };
  it('flags a gap over 5 % of the forecast income', () => {
    expect(prognosisIncomeGap(p, 2026, 660000)).toEqual({ prognosisIncome: 600000, projectedIncome: 660000 });
    expect(prognosisIncomeGap(p, 2026, 540000)).toEqual({ prognosisIncome: 600000, projectedIncome: 540000 });
  });
  it('stays quiet at or under 5 %', () => {
    expect(prognosisIncomeGap(p, 2026, 630000)).toBeNull();
    expect(prognosisIncomeGap(p, 2026, 600000)).toBeNull();
  });
  it('needs a forecast for the same year with income above zero', () => {
    expect(prognosisIncomeGap(null, 2026, 900000)).toBeNull();
    expect(prognosisIncomeGap(p, 2025, 900000)).toBeNull();
    expect(prognosisIncomeGap({ ...p, income: 0 }, 2026, 900000)).toBeNull();
    expect(prognosisIncomeGap(p, 2026, NaN)).toBeNull();
  });
});

describe('parseSkatteetatenLink limits', () => {
  it('calls an old export format outdated and refuses an export with far too many rows', async () => {
    const { parseSkatteetatenLink } = await import('./model');
    const exp = { format: 'headroom-skatteetaten', fetchedAt: '2026-12-06', months: [], assessments: [], taxCard: null, prognosis: null };
    expect(parseSkatteetatenLink({ v: 1, bv: 1, src: 'skatteetaten', exp: { ...exp, version: 0 } })).toBe('outdated');
    const many = Array.from({ length: 2001 }, () => ({ period: '2026-01', employer: '', gross: 1, withheld: 0, base: 0, holidayPaid: 0 }));
    expect(parseSkatteetatenLink({ v: 1, bv: 1, src: 'skatteetaten', exp: { ...exp, version: 1, months: many } })).toBe('changed');
  });
});
