import { describe, it, expect } from 'vitest';
import type { ExportPayload } from '../src/context/FinanceContext';
import { fullFixture, topLevelKeys } from './fixture';
import * as derive from './derive';
import {
  applySkatteetatenImport, MAX_SKATTEETATEN_BYTES, prepareSkatteetatenImport, skatteetatenImportPreview, taxSettlementFor,
} from './skatteetaten';
import { applySkatteetatenPayslips, monthTotals, parseSkatteetatenExport, planSkatteetatenImport } from '../src/lib/skatteetaten/model';

// A made-up export in the bookmarklet's format. No real data. The fixture has
// a payslip for 2026-06 (gross 78000, tax 26000, net 52000) and no tax card.
const file = (over: Record<string, unknown> = {}) => JSON.stringify({
  format: 'headroom-skatteetaten',
  version: 1,
  fetchedAt: '2026-12-06',
  months: [
    { period: '2025-12', employer: 'Firma A', gross: 70000, withheld: 12000, base: 70000, holidayPaid: 0 },
    { period: '2026-05', employer: 'Firma A', gross: 78000, withheld: 26000, base: 78000, holidayPaid: 0 },
    { period: '2026-06', employer: 'Firma A', gross: 80000, withheld: 27000, base: 78000, holidayPaid: 2000 },
  ],
  assessments: [{ year: 2025, assessedTax: 5000 }],
  taxCard: { year: 2026, kind: 'prosent', value: '33' },
  prognosis: { year: 2026, income: 900000, tax: 300000 },
  ...over,
});

const imported = (b: ExportPayload, text = file()) => applySkatteetatenImport(b, prepareSkatteetatenImport(b, text));

describe('import_data action skatteetaten: dry run', () => {
  it('reviews new, changed and unchanged months, the tax card, settlements and forecast', () => {
    const b = fullFixture();
    b.payslips = { ...b.payslips, '2026-05': { gross: 78000, tax: 26000, net: 52000, base: 78000 } };
    b.taxCard = { kind: 'table', table: '8100', period: 'month', year: 2026 };
    const before = structuredClone(b);
    const r = skatteetatenImportPreview(prepareSkatteetatenImport(b, file()));
    expect(b).toEqual(before);
    expect(r.months).toEqual({ new: 1, changed: 1, same: 1 });
    expect(r.newMonths).toEqual([{ month: '2025-12', gross: 70000, tax: 12000, net: 58000, employers: ['Firma A'] }]);
    expect(r.changedMonths).toEqual([{ month: '2026-06', before: { gross: 78000, tax: 26000, net: 52000 }, after: { gross: 80000, tax: 27000, net: 52000 }, employers: ['Firma A'] }]);
    expect(r.taxCard).toEqual({ before: b.taxCard, after: { kind: 'percent', pct: 33, year: 2026 } });
    expect(r.settlements).toEqual([{ year: 2025, income: 70000, withheld: 12000, assessedTax: 5000, result: 7000 }]);
    expect(r.prognosis).toEqual({ year: 2026, income: 900000, tax: 300000 });
    expect(r.lastMonth).toBe('2026-06');
  });

  it('a file that is not an export throws the parser\'s message', () => {
    expect(() => prepareSkatteetatenImport(fullFixture(), '{"format":"other"}')).toThrow(/Skatteetaten/);
    expect(() => prepareSkatteetatenImport(fullFixture(), 'not json')).toThrow(/ikke JSON/);
  });

  it('refuses a file over the size limit', () => {
    expect(() => prepareSkatteetatenImport(fullFixture(), 'x'.repeat(MAX_SKATTEETATEN_BYTES + 1))).toThrow(/limit/);
  });
});

describe('import_data action skatteetaten: what the app writes', () => {
  it('writes payslips, tax card and skatteetaten; everything else stays, budget income too', () => {
    const before = fullFixture();
    const b = fullFixture();
    const changes = imported(b);
    // Existing month keeps net, base and holiday pay; new month gets net = gross − tax.
    expect(b.payslips!['2026-06']).toEqual({ ...before.payslips!['2026-06'], gross: 80000, tax: 27000 });
    expect(b.payslips!['2025-12']).toEqual({ gross: 70000, tax: 12000, net: 58000, base: 70000 });
    expect(b.taxCard).toEqual({ kind: 'percent', pct: 33, year: 2026 });
    expect(b.skatteetaten).toEqual({
      importedAt: '2026-12-06', lastMonth: '2026-06',
      settlements: [{ year: 2025, income: 70000, withheld: 12000, assessedTax: 5000 }],
      prognosis: { year: 2026, income: 900000, tax: 300000 },
    });
    expect(changes.map((c) => c.field)).toEqual(['payslips.2025-12', 'payslips.2026-05', 'payslips.2026-06', 'taxCard', 'skatteetaten']);
    for (const key of topLevelKeys()) {
      if (key === 'payslips' || key === 'taxCard') continue;
      expect(b[key as keyof ExportPayload], key).toEqual(before[key as keyof ExportPayload]);
    }
  });

  it('gives the same payslips as the app path (parse, plan, apply)', () => {
    const b = fullFixture();
    const exp = parseSkatteetatenExport(file());
    const plan = planSkatteetatenImport(exp, b.payslips ?? {}, null);
    const expected = applySkatteetatenPayslips(b.payslips ?? {}, plan, monthTotals(exp));
    imported(b);
    expect(b.payslips).toEqual(expected);
  });

  it('a job change month: adds the other employer\'s net to the payslip and to an income that was the old net', () => {
    const b = fullFixture();
    b.monthlyIncomes = { ...b.monthlyIncomes, '2026-06': 52000 };
    const months = [
      { period: '2026-06', employer: 'Firma A', gross: 78000, withheld: 26000, base: 78000, holidayPaid: 0 },
      { period: '2026-06', employer: 'Firma B', gross: 30000, withheld: 9000, base: 0, holidayPaid: 0 },
    ];
    const changes = imported(b, file({ months }));
    expect(b.payslips!['2026-06']).toMatchObject({ gross: 108000, tax: 35000, net: 73000 });
    expect(b.monthlyIncomes['2026-06']).toBe(73000);
    expect(changes.map((c) => c.field)).toContain('monthlyIncomes.2026-06');
  });

  it('leaves the tax card when the file has none', () => {
    const b = fullFixture();
    b.taxCard = { kind: 'table', table: '8100', period: 'month', year: 2026 };
    const card = structuredClone(b.taxCard);
    const changes = imported(b, file({ taxCard: null }));
    expect(b.taxCard).toEqual(card);
    expect(changes.some((c) => c.field === 'taxCard')).toBe(false);
  });

  it('the same file again changes nothing', () => {
    const b = fullFixture();
    imported(b);
    const once = structuredClone(b);
    expect(imported(b)).toEqual([]);
    expect(b).toEqual(once);
  });
});

describe('read tools', () => {
  it('get_history view year_review: taxSettlement for an imported year, null otherwise', () => {
    const b = fullFixture();
    expect(derive.yearReviewSummary(b, 2026, '2026-06').taxSettlement).toBeNull();
    imported(b);
    expect(taxSettlementFor(b, 2025)).toEqual({ income: 70000, withheld: 12000, assessedTax: 5000, result: 7000, source: 'skatteetaten' });
    expect(taxSettlementFor(b, 2026)).toBeNull();
  });

  it('get_income view summary: forecast and import date, null without an import', () => {
    const b = fullFixture();
    expect(derive.salaryAndTax(b, '2026-06')).toMatchObject({ skatteetatenPrognosis: null, skatteetatenImportedAt: null });
    imported(b);
    expect(derive.salaryAndTax(b, '2026-06')).toMatchObject({
      skatteetatenPrognosis: { year: 2026, income: 900000, tax: 300000 }, skatteetatenImportedAt: '2026-12-06',
    });
  });
});
