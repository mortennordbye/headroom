import { describe, it, expect } from 'vitest';
import type { DailyTransaction, MonthlyPayslip } from '../context/FinanceContext';
import {
  applyOutlayRule, clearOutlayRefund, isOpenOutlay, isPayslipIncome, markOutlaysRefunded,
  openOutlays, outlayAdjustedIncomes, outlayRuleApplies, outlayTotal, refundedOutlays, refundedOutlaysByMonth, withSegment,
} from './outlays';
import { resolveSegment, withoutOutlays } from './segments';
import { excludedTransferIds } from './transferRules';

const tx = (over: Partial<DailyTransaction>): DailyTransaction =>
  ({ id: 'x', date: '2026-11-24', description: 'Vipps*Lunsjkollektivet AS', amount: 400, kind: 'expense', ...over });

const slip = (net: number): MonthlyPayslip => ({ gross: 80_000, net, tax: 20_000, base: 80_000 });

describe('open outlays', () => {
  it('lists unrefunded outlay expenses of every month, oldest first', () => {
    const rows = [
      tx({ id: 'nov', segment: 'outlay' }),
      tx({ id: 'sep', date: '2026-09-02', segment: 'outlay' }),
      tx({ id: 'done', segment: 'outlay', outlayRefund: { month: '2026-11', source: 'manual' } }),
      tx({ id: 'refund-in', kind: 'income', segment: 'outlay' }),
      tx({ id: 'plain' }),
    ];
    expect(openOutlays(rows).map((r) => r.id)).toEqual(['sep', 'nov']);
    expect(isOpenOutlay(rows[3])).toBe(false);
  });

  it('totals booked amounts and ignores a broken amount', () => {
    expect(outlayTotal([tx({ amount: 100.5 }), tx({ amount: NaN }), tx({ amount: 200 })])).toBe(300.5);
  });

  it('a row deleted from the ledger is gone from the list', () => {
    const rows = [tx({ id: 'a', segment: 'outlay' }), tx({ id: 'b', segment: 'outlay' })];
    expect(openOutlays(rows.filter((r) => r.id !== 'a')).map((r) => r.id)).toEqual(['b']);
  });
});

describe('marking refunded', () => {
  const rows = [
    tx({ id: 'a', segment: 'outlay' }),
    tx({ id: 'b', date: '2026-10-03', segment: 'outlay' }),
    tx({ id: 'c' }),
  ];

  it('marks only the open outlays among the ids, with month and source', () => {
    const next = markOutlaysRefunded(rows, ['a', 'c'], '2026-12', 'manual');
    expect(next[0].outlayRefund).toEqual({ month: '2026-12', source: 'manual' });
    expect(next[1].outlayRefund).toBeUndefined();
    expect(next[2]).toBe(rows[2]);
  });

  it('keeps the same array for nothing to do or a bad month', () => {
    expect(markOutlaysRefunded(rows, ['c'], '2026-12', 'manual')).toBe(rows);
    expect(markOutlaysRefunded(rows, ['a'], '2026-13', 'manual')).toBe(rows);
  });

  it('undo makes the row open again', () => {
    const marked = markOutlaysRefunded(rows, ['a', 'b'], '2026-12', 'payslip');
    const undone = clearOutlayRefund(marked, ['a']);
    expect(openOutlays(undone).map((r) => r.id)).toEqual(['a']);
    expect(clearOutlayRefund(undone, ['c'])).toBe(undone);
  });

  it('sums refunds by the month they are marked in, whatever month the outlay is from', () => {
    const marked = markOutlaysRefunded(rows, ['a', 'b'], '2026-12', 'manual');
    expect(refundedOutlaysByMonth(marked)).toEqual({ '2026-12': 800 });
    expect(refundedOutlays(marked, ['2026-12']).map((r) => r.id)).toEqual(['a', 'b']);
    expect(refundedOutlays(marked, ['2026-11'])).toEqual([]);
  });
});

describe('outlayAdjustedIncomes', () => {
  const refunded = (month: string, amount: number, id = 'r') =>
    tx({ id, amount, segment: 'outlay', outlayRefund: { month, source: 'manual' } });

  it('takes refunded outlays out of a payslip month', () => {
    const incomes = { '2026-12': 50_000 };
    const out = outlayAdjustedIncomes(incomes, { '2026-12': slip(50_000) }, [refunded('2026-12', 1200), refunded('2026-12', 300, 'r2')]);
    expect(out['2026-12']).toBe(48_500);
    expect(incomes['2026-12']).toBe(50_000);
  });

  it('leaves typed income alone (it differs from the payslip net)', () => {
    const incomes = { '2026-12': 47_000 };
    expect(outlayAdjustedIncomes(incomes, { '2026-12': slip(50_000) }, [refunded('2026-12', 1200)])).toBe(incomes);
  });

  it('leaves a month without a payslip alone (estimated or typed income)', () => {
    const incomes = { '2026-11': 50_000 };
    expect(outlayAdjustedIncomes(incomes, {}, [refunded('2026-11', 1200)])).toBe(incomes);
    expect(outlayAdjustedIncomes({}, {}, [refunded('2026-11', 1200)])).toEqual({});
  });

  it('a refund marked in M does not touch the payslip of M+1', () => {
    const incomes = { '2026-11': 50_000, '2026-12': 51_000 };
    const out = outlayAdjustedIncomes(incomes, { '2026-11': slip(50_000), '2026-12': slip(51_000) }, [refunded('2026-11', 1000)]);
    expect(out).toEqual({ '2026-11': 49_000, '2026-12': 51_000 });
  });

  it('never goes below 0 and ignores broken amounts', () => {
    expect(outlayAdjustedIncomes({ '2026-12': 500 }, { '2026-12': slip(500) }, [refunded('2026-12', 1200)])['2026-12']).toBe(0);
    const incomes = { '2026-12': 500 };
    expect(outlayAdjustedIncomes(incomes, { '2026-12': slip(500) }, [refunded('2026-12', NaN)])).toBe(incomes);
  });

  it('ignores open outlays and refund rows (income)', () => {
    const incomes = { '2026-12': 50_000 };
    const rows = [
      tx({ segment: 'outlay' }),
      tx({ kind: 'income', segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual' } }),
    ];
    expect(outlayAdjustedIncomes(incomes, { '2026-12': slip(50_000) }, rows)).toBe(incomes);
    expect(isPayslipIncome(incomes, { '2026-12': slip(50_000) }, '2026-12')).toBe(true);
  });
});

describe('outlay rules', () => {
  const rule = { id: 'o1', match: 'Lunsjkollektivet' };

  it('applies to unmarked money out only, and a transfer rule wins', () => {
    expect(outlayRuleApplies(tx({}), [rule], [])).toBe(true);
    expect(outlayRuleApplies(tx({ kind: 'income' }), [rule], [])).toBe(false);
    expect(outlayRuleApplies(tx({ segment: 'oneOff' }), [rule], [])).toBe(false);
    expect(outlayRuleApplies(tx({}), [rule], [{ id: 't', match: 'Vipps' }])).toBe(false);
  });

  it('back-applies from a date, keeps older rows and rows with a segment', () => {
    const rows = [
      tx({ id: 'new' }),
      tx({ id: 'old', date: '2026-08-01' }),
      tx({ id: 'normal', segment: 'transfer' }),
      tx({ id: 'other', description: 'REMA 1000' }),
    ];
    const next = applyOutlayRule(rows, rule, [], '2026-10-01');
    expect(next.filter((r) => r.segment === 'outlay').map((r) => r.id)).toEqual(['new']);
    expect(applyOutlayRule(rows, { id: 'x', match: 'nothing' }, [], '2026-10-01')).toBe(rows);
  });
});

describe('outlays in the shared exclusions', () => {
  it('leave the money flow in both directions, and are not transfers', () => {
    const rows = [tx({ id: 'out', segment: 'outlay' }), tx({ id: 'in', kind: 'income', segment: 'outlay' }), tx({ id: 'spend' })];
    expect(withoutOutlays(rows).map((r) => r.id)).toEqual(['spend']);
    expect(excludedTransferIds(rows, []).size).toBe(0);
  });

  it('an outlay row is not pulled into the transfer set by a transfer rule', () => {
    const rows = [tx({ id: 'out', segment: 'outlay' })];
    expect(excludedTransferIds(rows, [{ id: 't', match: 'Lunsj' }]).has('out')).toBe(false);
  });
});

describe('withSegment', () => {
  const marked = tx({ segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual' } });
  it('back to ordinary spending drops the segment and the refunded mark', () => {
    const row = withSegment(marked, 'expense', undefined);
    expect(row.segment).toBeUndefined();
    expect(row.outlayRefund).toBeUndefined();
  });
  it('keeps the refunded mark while the row stays an outlay', () => {
    expect(withSegment(marked, 'expense', 'outlay').outlayRefund).toEqual({ month: '2026-12', source: 'manual' });
  });
  it('a row turned into income loses both', () => {
    const row = withSegment(marked, 'income', 'outlay');
    expect(row.segment).toBeUndefined();
    expect(row.outlayRefund).toBeUndefined();
    expect(row.kind).toBe('income');
  });
});

describe('resolveSegment', () => {
  it('drops a one-off on income', () => {
    expect(resolveSegment({ kind: 'expense' }, 'income', 'oneOff')).toBeUndefined();
  });
  it('an outlay row that becomes income loses the mark (it would turn into a refund)', () => {
    expect(resolveSegment({ kind: 'expense', segment: 'outlay' }, 'income', 'outlay')).toBeUndefined();
    expect(resolveSegment({ kind: 'income', segment: 'outlay' }, 'expense', 'outlay')).toBeUndefined();
  });
  it('lets an income row be marked as the refund of an outlay', () => {
    expect(resolveSegment({ kind: 'income' }, 'income', 'outlay')).toBe('outlay');
  });
  it('keeps the other choices as given', () => {
    expect(resolveSegment({ kind: 'expense', segment: 'outlay' }, 'expense', undefined)).toBeUndefined();
    expect(resolveSegment({ kind: 'expense' }, 'expense', 'transfer')).toBe('transfer');
  });
});
