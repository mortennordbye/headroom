import { describe, it, expect } from 'vitest';
import type { DailyTransaction, MonthlyPayslip } from '../context/FinanceContext';
import {
  applyOutlayRule, clearOutlayRefund, isOpenOutlay, isPayslipIncome, markOutlaysRefunded,
  openOutlays, outlayAdjustedIncomes, outlayRuleApplies, outlayTotal, refundedOutlays, refundedOutlaysByMonth, withSegment,
  clearOutlaySegment, incomeEditValue, outlayBackApplySince, outlayIncomeCut, outlayRefundMonth, outlayRuleTargets,
  outlayOwnShare, outlayRefunded, outlayRemainder, refundParts, settleOutlays, shareClaim, suggestedPartialRefund, undoLatestRefund,
  linkableAmount, sanitizeOutlayFields, applyPayslipRefunds, matchPayslipRefunds, MAX_COMBO_CANDIDATES, payslipReimbursementTotal,
  withPayslipIncomes, withoutOutlays, linkPayslipLine, unlinkedPayslipLines, outlayLinkCandidates, isOutlayRefund,
} from './outlays';
import { resolveSegment } from './segments';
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

describe('withPayslipIncomes', () => {
  it('fills a payslip month with no stored income with the payslip net', () => {
    const incomes = { '2026-08': 57_000 };
    const out = withPayslipIncomes(incomes, { '2026-08': slip(57_000), '2026-09': slip(59_000) });
    expect(out).toEqual({ '2026-08': 57_000, '2026-09': 59_000 });
    expect(incomes).toEqual({ '2026-08': 57_000 });
  });

  it('keeps a stored income, also 0, over the payslip net', () => {
    expect(withPayslipIncomes({ '2026-09': 45_000 }, { '2026-09': slip(59_000) })['2026-09']).toBe(45_000);
    expect(withPayslipIncomes({ '2026-09': 0 }, { '2026-09': slip(59_000) })['2026-09']).toBe(0);
  });

  it('returns the same object when nothing is filled, and skips a broken net', () => {
    const incomes = { '2026-09': 45_000 };
    expect(withPayslipIncomes(incomes, { '2026-09': slip(59_000) })).toBe(incomes);
    expect(withPayslipIncomes(incomes, { '2026-10': slip(NaN) })).toBe(incomes);
    expect(withPayslipIncomes(incomes, { '2026-10': slip(-500) })).toBe(incomes);
    expect(withPayslipIncomes({}, { '2026-10': slip(0) })).toEqual({ '2026-10': 0 });
  });

  it('lets the outlay cut apply to a filled month', () => {
    const refunded = tx({ id: 'r', amount: 1200, segment: 'outlay', outlayRefund: { month: '2026-09', source: 'manual' } });
    const payslips = { '2026-09': slip(59_000) };
    expect(outlayAdjustedIncomes(withPayslipIncomes({}, payslips), payslips, [refunded])['2026-09']).toBe(57_800);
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
    // "Not a transfer" is ordinary spending, so an outlay rule still marks it.
    expect(outlayRuleApplies(tx({ segment: 'notTransfer' }), [rule], [])).toBe(true);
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

describe('review fixes', () => {
  const refunded = (month: string, amount: number, id = 'r') =>
    tx({ id, amount, segment: 'outlay', outlayRefund: { month, source: 'manual' } });
  const deposit = (date: string, amount: number, id = 'd') => tx({ id, date, amount, kind: 'income', segment: 'outlay' });

  it('a refund paid as its own deposit in the month is not cut from the payslip again', () => {
    const incomes = { '2026-12': 50_000 };
    const slips = { '2026-12': slip(50_000) };
    // 1200 refunded, 1000 of it came as a separate deposit: only 200 was in the payslip.
    expect(outlayAdjustedIncomes(incomes, slips, [refunded('2026-12', 1200), deposit('2026-12-10', 1000)])['2026-12']).toBe(49_800);
    // The deposit covers all of it: no cut (floored at 0, never added).
    expect(outlayAdjustedIncomes(incomes, slips, [refunded('2026-12', 1200), deposit('2026-12-10', 1500)])).toBe(incomes);
    // A deposit in another month does not count against this month's cut.
    expect(outlayAdjustedIncomes(incomes, slips, [refunded('2026-12', 1200), deposit('2026-11-30', 1200)])['2026-12']).toBe(48_800);
  });

  it('a malformed refunded mark reads as open everywhere, and is dropped on load', () => {
    const bad = tx({ id: 'b', segment: 'outlay', outlayRefund: { month: '2026-13', source: 'manual' } });
    expect(isOpenOutlay(bad)).toBe(true);
    expect(refundedOutlays([bad], ['2026-13'])).toEqual([]);
    expect(refundedOutlaysByMonth([bad])).toEqual({});
    const rows = [bad, tx({ id: 'ok' }), tx({ id: 'o', outlayOptOut: 'yes' as unknown as true })];
    const clean = sanitizeOutlayFields(rows);
    expect('outlayRefund' in clean[0]).toBe(false);
    expect(clean[1]).toBe(rows[1]);
    expect('outlayOptOut' in clean[2]).toBe(false);
    const fine = [tx({ outlayRefund: { month: '2026-12', source: 'payslip' } })];
    expect(sanitizeOutlayFields(fine)).toBe(fine);
  });

  it('the refund month is the month of the last payday, else the current month', () => {
    expect(outlayRefundMonth(20, new Date(2026, 11, 5))).toBe('2026-11');
    expect(outlayRefundMonth(20, new Date(2026, 11, 20))).toBe('2026-12');
    expect(outlayRefundMonth(20, new Date(2027, 0, 3))).toBe('2026-12');
    expect(outlayRefundMonth(0, new Date(2026, 11, 5))).toBe('2026-12');
  });

  it('back-apply starts the day after the last payday, else on the first of the month', () => {
    expect(outlayBackApplySince(20, new Date(2026, 11, 5))).toBe('2026-11-21');
    expect(outlayBackApplySince(31, new Date(2026, 1, 28))).toBe('2026-03-01');
    expect(outlayBackApplySince(0, new Date(2026, 11, 5))).toBe('2026-12-01');
  });

  it('a row set back from outlay is opted out, and no rule marks it again', () => {
    const back = withSegment(tx({ segment: 'outlay' }), 'expense', undefined);
    expect(back.outlayOptOut).toBe(true);
    expect(outlayRuleApplies(back, [{ id: 'o', match: 'Lunsj' }], [])).toBe(false);
    expect(outlayRuleTargets([back], { id: 'o', match: 'Lunsj' }, [], '2026-01-01')).toEqual([]);
    // Made an outlay again by hand, the opt-out goes.
    expect('outlayOptOut' in withSegment(back, 'expense', 'outlay')).toBe(false);
    // A row that was never an outlay gets no opt-out.
    expect('outlayOptOut' in withSegment(tx({}), 'expense', 'oneOff')).toBe(false);
  });

  it('undo of a back-apply makes the rows ordinary again, without an opt-out', () => {
    const rows = [tx({ id: 'a', segment: 'outlay' }), tx({ id: 'b', segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual' } })];
    const next = clearOutlaySegment(rows, ['a', 'b']);
    expect(next[0]).toEqual(tx({ id: 'a' }));
    expect(next[1]).toBe(rows[1]);
  });

  it('the income editor round trip: open and save unchanged keeps the payslip match and the cut', () => {
    const stored = { '2026-12': 50_000 };
    const slips = { '2026-12': slip(50_000) };
    const txs = [refunded('2026-12', 1200)];
    const budget = outlayAdjustedIncomes(stored, slips, txs);
    expect(outlayIncomeCut(stored, budget, '2026-12')).toBe(1200);
    // The editor shows the stored net, not the cut figure ...
    const shown = incomeEditValue(stored, '2026-12', budget['2026-12']);
    expect(shown).toBe(50_000);
    // ... so saving it unchanged keeps the month a payslip month.
    const saved = { ...stored, '2026-12': shown };
    expect(isPayslipIncome(saved, slips, '2026-12')).toBe(true);
    expect(outlayAdjustedIncomes(saved, slips, txs)['2026-12']).toBe(48_800);
    // No stored figure: the editor falls back to the budget figure.
    expect(incomeEditValue({}, '2026-12', 41_000)).toBe(41_000);
    expect(outlayIncomeCut({}, {}, '2026-12')).toBe(0);
  });
});

describe('matchPayslipRefunds', () => {
  const open = (id: string, amount: number, date = '2026-11-10', merchant?: string) =>
    tx({ id, amount, date, segment: 'outlay', ...(merchant ? { merchant } : {}) });
  const line = (ref: string, amount: number) => ({ ref, amount });

  it('matches a line to an open outlay of the same amount, to the øre', () => {
    const rows = [open('a', 812.4), open('b', 812.41)];
    const out = matchPayslipRefunds(rows, [line('12-2026', 812.4)], '2026-11-20');
    expect(out.matched).toEqual([{ ref: '12-2026', amount: 812.4, ids: ['a'] }]);
    expect(out.unmatched).toEqual([]);
  });

  it('with equal amounts, takes the oldest and uses each row once', () => {
    const rows = [open('new', 500, '2026-11-12'), open('old', 500, '2026-11-02')];
    const out = matchPayslipRefunds(rows, [line('1', 500), line('2', 500), line('3', 500)], '2026-11-20');
    expect(out.matched.map((m) => m.ids)).toEqual([['old'], ['new']]);
    expect(out.unmatched).toEqual([line('3', 500)]);
  });

  it('matches a line to the smallest set of open outlays that adds up to it', () => {
    const rows = [open('a', 100), open('b', 250.5), open('c', 149.5), open('d', 50), open('e', 350)];
    // b+c is a pair; a+d+e is three rows. The pair wins.
    const out = matchPayslipRefunds(rows, [line('X', 400)], '2026-11-20');
    expect(out.matched).toEqual([{ ref: 'X', amount: 400, ids: ['b', 'c'] }]);
  });

  it('prefers a set from one merchant, then the oldest rows', () => {
    const rows = [
      open('a', 100, '2026-11-01', 'Taxi'), open('b', 200, '2026-11-02', 'Kafe'),
      open('c', 100, '2026-11-03', 'Kafe'), open('d', 200, '2026-11-04', 'Kafe'),
    ];
    expect(matchPayslipRefunds(rows, [line('X', 300)], '2026-11-20').matched[0].ids).toEqual(['b', 'c']);
    const mixed = [open('a', 100, '2026-11-01', 'Taxi'), open('b', 200, '2026-11-02', 'Kafe'), open('c', 200, '2026-11-03', 'Hotell')];
    expect(matchPayslipRefunds(mixed, [line('X', 300)], '2026-11-20').matched[0].ids).toEqual(['a', 'b']);
  });

  it('an exact single match wins over a set, even for a later line', () => {
    const rows = [open('a', 100), open('b', 200), open('c', 300)];
    const out = matchPayslipRefunds(rows, [line('sum', 300), line('one', 100)], '2026-11-20');
    expect(out.matched).toEqual([{ ref: 'sum', amount: 300, ids: ['c'] }, { ref: 'one', amount: 100, ids: ['a'] }]);
  });

  it('leaves a line with no match, and never returns NaN', () => {
    const rows = [open('a', 100), open('b', NaN)];
    const out = matchPayslipRefunds(rows, [line('X', 999), line('Y', NaN), line('Z', -5)], '2026-11-20');
    expect(out.matched).toEqual([]);
    expect(out.unmatched.map((l) => l.ref)).toEqual(['X', 'Y', 'Z']);
  });

  it('ignores refunded rows, ordinary rows, refund deposits and rows after the pay date', () => {
    const rows = [
      tx({ id: 'done', amount: 300, segment: 'outlay', outlayRefund: { month: '2026-11', source: 'manual' } }),
      tx({ id: 'plain', amount: 300 }),
      tx({ id: 'in', amount: 300, kind: 'income', segment: 'outlay' }),
      open('late', 300, '2026-11-21'),
      open('ok', 300, '2026-11-20'),
    ];
    expect(matchPayslipRefunds(rows, [line('X', 300)], '2026-11-20').matched[0].ids).toEqual(['ok']);
    expect(matchPayslipRefunds(rows.slice(0, 4), [line('X', 300)], '2026-11-20').unmatched).toHaveLength(1);
  });

  it('gives up on a set when too many rows could fit', () => {
    const rows = Array.from({ length: MAX_COMBO_CANDIDATES + 1 }, (_, i) => open(`r${i}`, 100 + i));
    expect(matchPayslipRefunds(rows, [line('X', 203)], '2026-11-20').unmatched).toEqual([line('X', 203)]);
    const fewer = rows.slice(0, MAX_COMBO_CANDIDATES);
    expect(matchPayslipRefunds(fewer, [line('X', 203)], '2026-11-20').matched[0].ids).toEqual(['r0', 'r3']);
    // No set adds up: the search ends cleanly.
    expect(matchPayslipRefunds(fewer, [line('X', 99_999)], '2026-11-20').unmatched).toHaveLength(1);
  });

  it('ends at once when the candidates together are less than the line', () => {
    const rows = Array.from({ length: MAX_COMBO_CANDIDATES }, (_, i) => open(`r${i}`, 1));
    const t0 = performance.now();
    expect(matchPayslipRefunds(rows, [line('X', 21)], '2026-11-20').unmatched).toHaveLength(1);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

describe('outlayAdjustedIncomes with payslip reimbursement lines', () => {
  const refunded = (month: string, amount: number, id = 'r', source: 'manual' | 'payslip' = 'manual') =>
    tx({ id, amount, segment: 'outlay', outlayRefund: { month, source } });
  const deposit = (date: string, amount: number, id = 'd') => tx({ id, date, amount, kind: 'income', segment: 'outlay' });
  const withLines = (net: number, ...amounts: number[]): MonthlyPayslip =>
    ({ ...slip(net), reimbursements: amounts.map((amount, i) => ({ ref: `${i + 1}-2026`, amount })) });
  const incomes = { '2026-12': 50_000 };

  it("cuts exactly the payslip's lines, matched or not", () => {
    const slips = { '2026-12': withLines(50_000, 800, 1200) };
    expect(outlayAdjustedIncomes(incomes, slips, [])['2026-12']).toBe(48_000);
    expect(payslipReimbursementTotal(slips['2026-12'])).toBe(2000);
  });

  it('does not cut twice when outlays were also marked refunded by hand in the month', () => {
    const slips = { '2026-12': withLines(50_000, 800) };
    const rows = [refunded('2026-12', 800, 'p', 'payslip'), refunded('2026-12', 500, 'm', 'manual')];
    expect(outlayAdjustedIncomes(incomes, slips, rows)['2026-12']).toBe(49_200);
  });

  it('cuts nothing when the payslip lists no lines, whatever was marked refunded', () => {
    const slips = { '2026-12': withLines(50_000) };
    expect(outlayAdjustedIncomes(incomes, slips, [refunded('2026-12', 800)])).toBe(incomes);
  });

  it('keeps the old rule for a payslip without reimbursement data', () => {
    const slips = { '2026-12': slip(50_000) };
    expect(outlayAdjustedIncomes(incomes, slips, [refunded('2026-12', 1200), deposit('2026-12-10', 1000)])['2026-12']).toBe(49_800);
    expect(payslipReimbursementTotal(slips['2026-12'])).toBeNull();
  });

  it('a separate refund deposit does not change the cut of a payslip with lines', () => {
    const slips = { '2026-12': withLines(50_000, 800) };
    expect(outlayAdjustedIncomes(incomes, slips, [deposit('2026-12-10', 600)])['2026-12']).toBe(49_200);
  });

  it('leaves a month the user typed alone, and ignores broken line amounts', () => {
    expect(outlayAdjustedIncomes({ '2026-12': 45_000 }, { '2026-12': withLines(50_000, 800) }, [])).toEqual({ '2026-12': 45_000 });
    const broken = { '2026-12': withLines(50_000, NaN, -100, 300) };
    expect(outlayAdjustedIncomes(incomes, broken, [])['2026-12']).toBe(49_700);
  });
});

describe('applyPayslipRefunds', () => {
  const open = (id: string, amount: number, date = '2026-11-10') => tx({ id, amount, date, segment: 'outlay' });

  it('marks the matched outlays refunded in the month with source payslip', () => {
    const rows = [open('a', 812.4), open('b', 99)];
    const { txs, result } = applyPayslipRefunds(rows, [{ ref: '12-2026', amount: 812.4 }, { ref: '13-2026', amount: 1150 }], '2026-11', '2026-11-20');
    expect(txs[0].outlayRefund).toEqual({ month: '2026-11', source: 'payslip', ref: '12-2026' });
    expect(txs[1]).toBe(rows[1]);
    expect(result.unmatched).toEqual([{ ref: '13-2026', amount: 1150 }]);
  });

  it('a re-import of the month starts over and gives the same result', () => {
    const rows = [open('a', 812.4), open('b', 99)];
    const lines = [{ ref: '12-2026', amount: 812.4 }];
    const first = applyPayslipRefunds(rows, lines, '2026-11', '2026-11-20');
    const again = applyPayslipRefunds(first.txs, lines, '2026-11', '2026-11-20');
    expect(again.txs).toBe(first.txs);
    expect(again.result.matched).toEqual([{ ref: '12-2026', amount: 812.4, ids: ['a'] }]);
    // A changed slip for the month opens the row it no longer pays back.
    const changed = applyPayslipRefunds(first.txs, [{ ref: '14-2026', amount: 99 }], '2026-11', '2026-11-20');
    expect(openOutlays(changed.txs).map((r) => r.id)).toEqual(['a']);
    expect(changed.reopened).toEqual(['a']);
    expect(again.reopened).toEqual([]);
    // No lines: only reopens.
    const none = applyPayslipRefunds(first.txs, [], '2026-11', '2026-11-20');
    expect(none.reopened).toEqual(['a']);
    expect(openOutlays(none.txs)).toHaveLength(2);
  });

  it('leaves manual marks and other months alone', () => {
    const other = tx({ id: 'o', amount: 300, segment: 'outlay', outlayRefund: { month: '2026-10', source: 'manual' } });
    expect(applyPayslipRefunds([other], [{ ref: 'X', amount: 300 }], '2026-11', '2026-11-20').txs[0]).toBe(other);
  });

  it('a manual mark of the month with the same amount is the line, and gets its claim number', () => {
    const rows = [
      tx({ id: 'm', amount: 300, segment: 'outlay', outlayRefund: { month: '2026-11', source: 'manual' } }),
      tx({ id: 'o', amount: 300, segment: 'outlay', outlayRefund: { month: '2026-10', source: 'payslip' } }),
    ];
    const { txs, result } = applyPayslipRefunds(rows, [{ ref: 'X', amount: 300 }], '2026-11', '2026-11-20');
    expect(txs[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', ref: 'X' });
    expect(txs[1]).toBe(rows[1]);
    expect(result).toEqual({ matched: [], unmatched: [] });
  });
});

describe('claim numbers on refund marks', () => {
  it('accepts a mark with or without a ref, and rejects an empty or non-string ref', () => {
    expect(isOutlayRefund({ month: '2026-12', source: 'payslip', ref: '10-2026' })).toBe(true);
    expect(isOutlayRefund({ month: '2026-12', source: 'payslip' })).toBe(true);
    expect(isOutlayRefund({ month: '2026-12', source: 'manual', ref: '' })).toBe(false);
    expect(isOutlayRefund({ month: '2026-12', source: 'manual', ref: 395 })).toBe(false);
  });

  it('applyPayslipRefunds stores the claim number on each matched row', () => {
    const rows = [tx({ id: 'a', amount: 900, segment: 'outlay' })];
    const { txs } = applyPayslipRefunds(rows, [{ ref: '11-2026', amount: 900 }], '2026-12', '2026-12-08');
    expect(txs[0].outlayRefund).toEqual({ month: '2026-12', source: 'payslip', ref: '11-2026' });
  });
});

describe('linkPayslipLine', () => {
  const open = (id: string, amount: number) => tx({ id, amount, segment: 'outlay' });
  const plain = (id: string, amount: number, over: Partial<DailyTransaction> = {}) => tx({ id, amount, ...over });

  it('makes the picked rows outlays refunded in the month with the claim number', () => {
    const rows = [open('cafe', 1200.5), plain('kiosk', 80, { outlayOptOut: true }), plain('other', 80)];
    const next = linkPayslipLine(rows, ['cafe', 'kiosk'], '2026-12', '10-2026');
    const mark = { month: '2026-12', source: 'manual', ref: '10-2026' };
    expect(next[0]).toMatchObject({ segment: 'outlay', outlayRefund: mark });
    expect(next[1]).toMatchObject({ segment: 'outlay', outlayRefund: mark });
    expect(next[1].outlayOptOut).toBeUndefined();
    expect(next[2]).toBe(rows[2]);
  });

  it('leaves income, transfers and rows refunded for another line alone', () => {
    const rows = [
      plain('in', 500, { kind: 'income' }),
      plain('move', 500, { segment: 'transfer' }),
      tx({ id: 'other', amount: 500, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'payslip', ref: '11-2026' } }),
    ];
    expect(linkPayslipLine(rows, ['in', 'move', 'other'], '2026-12', '10-2026')).toBe(rows);
  });

  it('a new link for the same line replaces the old one; the dropped row stays an open outlay', () => {
    const first = linkPayslipLine([open('a', 100), open('b', 200)], ['a'], '2026-12', '10-2026');
    const second = linkPayslipLine(first, ['b'], '2026-12', '10-2026');
    expect(isOpenOutlay(second[0])).toBe(true);
    expect(second[1].outlayRefund).toEqual({ month: '2026-12', source: 'manual', ref: '10-2026' });
    expect(linkPayslipLine(second, ['b'], '2026-12', '10-2026')).toBe(second);
    // No rows: the line has no link again.
    expect(openOutlays(linkPayslipLine(second, [], '2026-12', '10-2026')).map((r) => r.id)).toEqual(['a', 'b']);
  });

  it('a hand link survives a re-import, and that line is not matched again', () => {
    const rows = [open('cafe', 1200.5), plain('kiosk', 80), open('conf', 900)];
    const linked = linkPayslipLine(rows, ['cafe', 'kiosk'], '2026-12', '10-2026');
    const lines = [{ ref: '10-2026', amount: 1280.5 }, { ref: '11-2026', amount: 900 }, { ref: '12-2026', amount: 300 }];
    const { txs, result } = applyPayslipRefunds(linked, lines, '2026-12', '2026-12-08');
    expect(txs[0].outlayRefund?.ref).toBe('10-2026');
    expect(txs[1].outlayRefund?.ref).toBe('10-2026');
    expect(result.matched.map((m) => m.ref)).toEqual(['11-2026']);
    expect(result.unmatched).toEqual([{ ref: '12-2026', amount: 300 }]);
  });
});

describe('unlinkedPayslipLines', () => {
  const lines = [{ ref: '10-2026', amount: 1280.5 }, { ref: '11-2026', amount: 900 }, { ref: '12-2026', amount: 300 }];

  it('lists the lines no refunded row of the month carries', () => {
    const rows = [
      tx({ id: 'a', amount: 900, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'payslip', ref: '11-2026' } }),
      tx({ id: 'b', amount: 1280.5, segment: 'outlay', outlayRefund: { month: '2026-11', source: 'manual', ref: '10-2026' } }),
    ];
    expect(unlinkedPayslipLines(rows, lines, '2026-12').map((l) => l.ref)).toEqual(['10-2026', '12-2026']);
  });

  it('counts rows marked by an import without claim numbers when they still match a line', () => {
    const rows = [tx({ id: 'a', amount: 900, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'payslip' } })];
    expect(unlinkedPayslipLines(rows, lines, '2026-12').map((l) => l.ref)).toEqual(['10-2026', '12-2026']);
  });

  it('skips broken lines', () => {
    expect(unlinkedPayslipLines([], [{ ref: 'x', amount: NaN }, { ref: 'y', amount: 0 }], '2026-12')).toEqual([]);
  });
});

describe('outlayLinkCandidates', () => {
  const opts = { month: '2026-12', ref: '10-2026', until: '2026-12-08', transferIds: new Set(['pair']) };

  it('lists money out in the window, newest first, without transfers, income or refunded rows', () => {
    const rows = [
      tx({ id: 'old', date: '2026-08-07', amount: 10 }),
      tx({ id: 'edge', date: '2026-08-08', amount: 10 }),
      tx({ id: 'nov', date: '2026-11-11', amount: 80 }),
      tx({ id: 'after', date: '2026-12-09', amount: 10 }),
      tx({ id: 'in', date: '2026-11-11', amount: 10, kind: 'income' }),
      tx({ id: 'pair', date: '2026-11-11', amount: 10 }),
      tx({ id: 'move', date: '2026-11-11', amount: 10, segment: 'transfer' }),
      tx({ id: 'done', date: '2026-11-11', amount: 10, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'payslip', ref: '11-2026' } }),
      tx({ id: 'mine', date: '2026-11-24', amount: 1200.5, segment: 'outlay', outlayRefund: { month: '2026-12', source: 'manual', ref: '10-2026' } }),
      tx({ id: 'open', date: '2026-12-01', amount: 50, segment: 'outlay' }),
    ];
    expect(outlayLinkCandidates(rows, opts).map((r) => r.id)).toEqual(['open', 'mine', 'nov', 'edge']);
  });
});

describe('partial refunds', () => {
  const open = (id: string, amount: number, over: Partial<DailyTransaction> = {}) => tx({ id, amount, segment: 'outlay', ...over });
  const part = (rows: DailyTransaction[], month: string, amount?: number, ref?: string) => markOutlaysRefunded(rows, ['a'], month, 'manual', ref, amount);

  it('a mark without an amount is a full refund', () => {
    const row = open('a', 812.4, { outlayRefund: { month: '2026-11', source: 'manual' } });
    expect(isOpenOutlay(row)).toBe(false);
    expect([outlayRefunded(row), outlayRemainder(row), outlayOwnShare(row)]).toEqual([812.4, 0, 0]);
  });

  it('keeps the rest open, and only the refunded kroner leave the payslip income', () => {
    const rows = part([open('a', 1000.3)], '2026-11', 600.1);
    expect(rows[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', amount: 600.1 });
    expect(openOutlays(rows)).toHaveLength(1);
    expect(outlayTotal(rows)).toBe(400.2);
    expect(withoutOutlays(rows)).toEqual([]);
    expect(outlayAdjustedIncomes({ '2026-11': 50_000 }, { '2026-11': slip(50_000) }, rows)['2026-11']).toBeCloseTo(49_399.9);
  });

  it('a later refund counts in its own month and closes the row', () => {
    const rows = part(part([open('a', 1000)], '2026-11', 600), '2026-12');
    expect(rows[0].outlayRefund).toEqual({ month: '2026-12', source: 'manual', earlier: [{ month: '2026-11', source: 'manual', amount: 600 }] });
    expect(isOpenOutlay(rows[0])).toBe(false);
    expect(refundedOutlaysByMonth(rows)).toEqual({ '2026-11': 600, '2026-12': 400 });
    expect(refundedOutlays(rows, ['2026-11'])).toHaveLength(1);
    // One step back: the rest waits again.
    const back = undoLatestRefund(rows, 'a');
    expect(back[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', amount: 600 });
    expect('outlayRefund' in undoLatestRefund(back, 'a')[0]).toBe(false);
  });

  it('an amount that covers what is open is a full refund, and a broken one does nothing', () => {
    const rows = [open('a', 1000)];
    expect(part(rows, '2026-11', 1500)[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual' });
    for (const bad of [0, -5, NaN, 0.001]) expect(part(rows, '2026-11', bad)).toBe(rows);
  });

  it('a settled rest is ordinary spending of that amount, and can be opened again', () => {
    const rows = settleOutlays(part([open('a', 1000, { category: 'travel' }), open('b', 50)], '2026-11', 600), ['a'], '2026-12');
    expect(rows[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', amount: 600, settled: '2026-12' });
    expect(openOutlays(rows).map((r) => r.id)).toEqual(['b']);
    const own = withoutOutlays(rows);
    expect(own).toHaveLength(1);
    expect(own[0]).toMatchObject({ id: 'a', amount: 400, category: 'travel' });
    expect('segment' in own[0]).toBe(false);
    expect(refundedOutlaysByMonth(rows)).toEqual({ '2026-11': 600 });
    expect(undoLatestRefund(rows, 'a')[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', amount: 600 });
  });

  it('settling an outlay with no refund makes it an ordinary row no rule marks again', () => {
    const [row] = settleOutlays([open('a', 1000)], ['a'], '2026-12');
    expect(row.segment).toBeUndefined();
    expect(row.outlayOptOut).toBe(true);
    expect(withoutOutlays([row])).toEqual([row]);
  });

  it('settling a closed or ordinary row changes nothing', () => {
    const rows = [...part([open('a', 1000)], '2026-11'), tx({ id: 'b' })];
    expect(settleOutlays(rows, ['a', 'b'], '2026-12')).toBe(rows);
  });

  it('never pays back more than the row, also when its amount was lowered or is broken', () => {
    const lowered = { ...part([open('a', 1000)], '2026-11', 600)[0], amount: 500 };
    expect([outlayRefunded(lowered), outlayRemainder(lowered), isOpenOutlay(lowered)]).toEqual([500, 0, false]);
    const broken = { ...lowered, amount: NaN };
    expect([outlayRefunded(broken), outlayRemainder(broken), outlayOwnShare(broken)]).toEqual([0, 0, 0]);
  });

  it('a mark with a broken amount, settled or earlier part is dropped on load', () => {
    const mark = { month: '2026-11', source: 'manual' as const };
    for (const bad of [{ amount: 0 }, { amount: NaN }, { amount: '5' }, { settled: 'yes' }, { earlier: {} }, { earlier: [mark] }, { earlier: [{ ...mark, month: 'x', amount: 1 }] }]) {
      expect(isOutlayRefund({ ...mark, ...bad })).toBe(false);
    }
    const fine = part(part([open('a', 1000)], '2026-10', 100), '2026-11', 200);
    expect(sanitizeOutlayFields(fine)).toBe(fine);
  });

  it('undo of a rule back-apply leaves a partly refunded row alone', () => {
    const rows = part([open('a', 1000)], '2026-11', 600);
    expect(clearOutlaySegment(rows, ['a'])).toBe(rows);
  });
});

describe('partial refunds and payslip lines', () => {
  const open = (id: string, amount: number, over: Partial<DailyTransaction> = {}) => tx({ id, amount, segment: 'outlay', date: '2026-11-10', ...over });
  const line = (ref: string, amount: number) => ({ ref, amount });

  it('a line smaller than the outlay is not matched on its own, only suggested', () => {
    const rows = [open('a', 1000)];
    const { txs, result } = applyPayslipRefunds(rows, [line('1', 600)], '2026-11', '2026-11-20');
    expect(txs).toBe(rows);
    expect(result.unmatched).toEqual([line('1', 600)]);
    expect(suggestedPartialRefund(rows, line('1', 600), '2026-11-20', '2026-11', [line('1', 600)])?.id).toBe('a');
  });

  it('suggests nothing when it is ambiguous', () => {
    const l = line('1', 600);
    expect(suggestedPartialRefund([open('a', 1000), open('b', 700)], l, '2026-11-20', '2026-11', [l])).toBeNull();
    expect(suggestedPartialRefund([open('a', 1000), tx({ id: 'plain', amount: 600, date: '2026-11-11' })], l, '2026-11-20', '2026-11', [l])).toBeNull();
    expect(suggestedPartialRefund([open('a', 1000, { date: '2026-11-21' })], l, '2026-11-20', '2026-11', [l])).toBeNull();
    expect(suggestedPartialRefund([open('a', 600)], l, '2026-11-20', '2026-11', [l])).toBeNull();
    expect(suggestedPartialRefund([open('a', 1000)], line('1', NaN), '2026-11-20', '2026-11', [line('1', NaN)])).toBeNull();
  });

  it('a linked smaller line refunds a part, survives a re-import, and the rest matches the next slip', () => {
    const linked = linkPayslipLine([open('a', 1000)], ['a'], '2026-11', '1', 600);
    expect(linked[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', ref: '1', amount: 600 });
    expect(unlinkedPayslipLines(linked, [line('1', 600)], '2026-11')).toEqual([]);
    expect(linkPayslipLine(linked, ['a'], '2026-11', '1', 600)).toBe(linked);
    expect(applyPayslipRefunds(linked, [line('1', 600)], '2026-11', '2026-11-20').txs).toBe(linked);

    const dec = applyPayslipRefunds(linked, [line('2', 400)], '2026-12', '2026-12-20');
    expect(dec.result.matched).toEqual([{ ref: '2', amount: 400, ids: ['a'] }]);
    expect(refundParts(dec.txs[0]).map((p) => [p.month, p.ref, p.amount])).toEqual([['2026-11', '1', 600], ['2026-12', '2', 400]]);
    expect(applyPayslipRefunds(dec.txs, [line('2', 400)], '2026-12', '2026-12-20').txs).toBe(dec.txs);
    expect(applyPayslipRefunds(dec.txs, [line('1', 600)], '2026-11', '2026-11-20').txs).toBe(dec.txs);
    // The December slip loses its line: only that part opens again.
    const none = applyPayslipRefunds(dec.txs, [], '2026-12', '2026-12-20');
    expect(none.reopened).toEqual(['a']);
    expect(none.txs[0].outlayRefund).toEqual(linked[0].outlayRefund);
    // The November link goes: December keeps its own 400.
    const unlinked = linkPayslipLine(dec.txs, [], '2026-11', '1');
    expect(outlayRemainder(unlinked[0])).toBe(600);
    expect(refundedOutlaysByMonth(unlinked)).toEqual({ '2026-12': 400 });
  });

  it('linking the same rows again keeps a settled rest', () => {
    const settled = settleOutlays(linkPayslipLine([open('a', 1000)], ['a'], '2026-11', '1', 600), ['a'], '2026-12');
    expect(linkPayslipLine(settled, ['a'], '2026-11', '1', 600)).toBe(settled);
    expect(isOpenOutlay(linkPayslipLine(settled, ['a'], '2026-11', '1', 500)[0])).toBe(true);
  });

  it('a short claim over more rows pays the largest in part, or is refused when a row gets nothing', () => {
    expect(shareClaim([100, 700, 200.5], 900.5)).toEqual([100, 600, 200.5]);
    expect(shareClaim([100, 200], 300)).toEqual([100, 200]);
    expect(shareClaim([100, 200], 350)).toEqual([100, 200]);
    expect(shareClaim([100, 200], 100)).toBeNull();
    const rows = [open('a', 100), open('b', 200)];
    expect(linkPayslipLine(rows, ['a', 'b'], '2026-11', '1', 100)).toBe(rows);
    expect(linkPayslipLine(rows, ['a', 'b'], '2026-11', '1', 250).map(outlayRemainder)).toEqual([0, 50]);
  });

  it('offers a partly refunded outlay with what is open on it', () => {
    const rows = linkPayslipLine([open('a', 1000)], ['a'], '2026-11', '1', 600);
    const opts = { month: '2026-12', ref: '2', until: '2026-12-20', transferIds: new Set<string>() };
    expect(outlayLinkCandidates(rows, opts).map((r) => r.id)).toEqual(['a']);
    expect(linkableAmount(rows[0], '2026-12', '2')).toBe(400);
    expect(linkableAmount(rows[0], '2026-11', '1')).toBe(1000);
  });
});

describe('a part refund typed by hand and the payslip line it came on', () => {
  const open = (id: string, amount: number, over: Partial<DailyTransaction> = {}) => tx({ id, amount, segment: 'outlay', date: '2026-11-03', ...over });
  const hand = (rows: DailyTransaction[], id: string, amount: number) => markOutlaysRefunded(rows, [id], '2026-11', 'manual', undefined, amount);
  const line = (ref: string, amount: number) => ({ ref, amount });
  const total = (rows: DailyTransaction[]) => refundedOutlaysByMonth(rows)['2026-11'] ?? 0;
  const imported = (rows: DailyTransaction[], ...lines: { ref: string; amount: number }[]) => applyPayslipRefunds(rows, lines, '2026-11', '2026-11-20');

  it('an import does not pay the open rest with the line already typed in', () => {
    const { txs, result } = imported(hand([open('a', 1000)], 'a', 500), line('1', 500));
    expect(total(txs)).toBe(500);
    expect(txs[0].outlayRefund).toEqual({ month: '2026-11', source: 'manual', ref: '1', amount: 500 });
    expect(isOpenOutlay(txs[0])).toBe(true);
    expect(result).toEqual({ matched: [], unmatched: [] });
    expect(imported(txs, line('1', 500)).txs).toBe(txs);
  });

  it('a second line of the same amount still pays the rest', () => {
    const { txs, result } = imported(hand([open('a', 1000)], 'a', 500), line('1', 500), line('2', 500));
    expect(total(txs)).toBe(1000);
    expect(result.matched.map((m) => m.ref)).toEqual(['2']);
  });

  it('the line is not listed as unlinked', () => {
    expect(unlinkedPayslipLines(hand([open('a', 1000)], 'a', 300), [line('1', 300), line('2', 80)], '2026-11').map((l) => l.ref)).toEqual(['2']);
    expect(unlinkedPayslipLines(hand([open('a', 1000)], 'a', 300), [line('1', 300)], '2026-12')).toHaveLength(1);
  });

  it('two parts that could be the line: nothing is guessed, and the user can say which', () => {
    const rows = hand(hand([open('a', 1000), open('b', 900), open('c', 500)], 'a', 500), 'b', 500);
    const { txs, result } = imported(rows, line('1', 500));
    expect(txs).toBe(rows);
    expect(result).toEqual({ matched: [], unmatched: [line('1', 500)] });
    expect(unlinkedPayslipLines(rows, [line('1', 500)], '2026-11')).toHaveLength(1);
    const two = hand(hand([open('a', 1000)], 'a', 300), 'a', 300);
    expect(suggestedPartialRefund(two, line('1', 300), '2026-11-20', '2026-11', [line('1', 300)])).toBeNull();
    // Picking one of them links that part; it does not add 500.
    const picked = linkPayslipLine(rows, ['b'], '2026-11', '1', 500);
    expect(total(picked)).toBe(1000);
    expect(picked[1].outlayRefund?.ref).toBe('1');
    expect(linkableAmount(rows[1], '2026-11', '1', 500)).toBe(900);
  });

  it('a row closed by such a part can be picked', () => {
    const rows = hand(hand([open('a', 500), open('b', 500)], 'a', 500), 'b', 500);
    const opts = { month: '2026-11', ref: '1', amount: 500, until: '2026-11-20', transferIds: new Set<string>() };
    expect(outlayLinkCandidates(rows, opts)).toHaveLength(2);
  });

  it('the line first, then the same amount by hand: both count, and a re-import keeps both', () => {
    for (const first of [linkPayslipLine([open('a', 1000)], ['a'], '2026-11', '1', 300), imported([open('b', 300), open('a', 1000)], line('1', 300)).txs]) {
      const rows = hand(first, 'a', 300);
      expect(total(rows)).toBe(600);
      expect(imported(rows, line('1', 300)).txs).toBe(rows);
      expect(unlinkedPayslipLines(rows, [line('1', 300)], '2026-11')).toEqual([]);
    }
  });

  it('marking the same claim again replaces it', () => {
    const once = markOutlaysRefunded([open('a', 1000)], ['a'], '2026-11', 'manual', '1', 300);
    expect(markOutlaysRefunded(once, ['a'], '2026-11', 'manual', '1', 300)).toBe(once);
    expect(total(markOutlaysRefunded(once, ['a'], '2026-11', 'manual', '1', 400))).toBe(400);
  });
});

describe('a settled rest', () => {
  const part = tx({ id: 'a', amount: 1000, segment: 'outlay', date: '2026-09-01', outlayRefund: { month: '2026-09', source: 'manual', amount: 600 } });

  it('keeps the month it was settled in, and is listed by it', () => {
    const rows = settleOutlays([part], ['a'], '2026-12');
    expect(rows[0].outlayRefund?.settled).toBe('2026-12');
    expect(refundedOutlays(rows, ['2026-12'])).toEqual([]);
    expect(refundedOutlays(rows, [], ['2026-12'])).toHaveLength(1);
    expect(isOutlayRefund({ month: '2026-09', source: 'manual', amount: 600, settled: 'x' })).toBe(false);
  });

  it('can be paid by a later payslip line the user links', () => {
    const rows = settleOutlays([part], ['a'], '2026-10');
    const opts = { month: '2026-12', ref: '9', amount: 400, until: '2026-12-20', transferIds: new Set<string>() };
    expect(outlayLinkCandidates(rows, opts)).toHaveLength(1);
    const linked = linkPayslipLine(rows, ['a'], '2026-12', '9', 400);
    expect(refundedOutlaysByMonth(linked)).toEqual({ '2026-09': 600, '2026-12': 400 });
    expect(outlayOwnShare(linked[0])).toBe(0);
  });
});

describe('money typed in that the slip does not name the same way', () => {
  const open = (id: string, amount: number) => tx({ id, amount, segment: 'outlay', date: '2026-10-03' });
  const line = (ref: string, amount: number) => ({ ref, amount });
  const typed = (month: string, amount: number, ref?: string) => markOutlaysRefunded([open('a', 1000)], ['a'], month, 'manual', ref, amount);
  const november = (rows: DailyTransaction[], ...lines: { ref: string; amount: number }[]) => applyPayslipRefunds(rows, lines, '2026-11', '2026-11-20');

  it.each([
    ['in another month', typed('2026-10', 500)],
    ['with another claim number', typed('2026-11', 500, '1')],
    ['with the claim number in another month', typed('2026-10', 500, '1-2026')],
  ])('%s: a line of that amount does not close the outlay', (_name, rows) => {
    const out = november(rows, line('1-2026', 500));
    expect(out.txs).toBe(rows);
    expect(out.result).toEqual({ matched: [], unmatched: [line('1-2026', 500)] });
    // The user can still say it is one more refund.
    expect(isOpenOutlay(linkPayslipLine(rows, ['a'], '2026-12', '9', 500)[0])).toBe(false);
  });

  it('nor as one of several outlays that add up to the line', () => {
    const rows = [...markOutlaysRefunded([open('a', 700)], ['a'], '2026-10', 'manual', undefined, 500), open('b', 300)];
    expect(november(rows, line('1', 500)).txs).toBe(rows);
  });

  it('a line of another amount still pays the rest', () => {
    expect(november(typed('2026-10', 600), line('1', 400)).result.matched).toHaveLength(1);
  });

  it('is not suggested again', () => {
    const suggest = (rows: DailyTransaction[], l: { ref: string; amount: number }, lines = [l]) =>
      suggestedPartialRefund(rows, l, '2026-11-20', '2026-11', lines)?.id;
    const split = [line('1', 200), line('2', 300)];
    for (const l of split) expect(suggest(typed('2026-11', 500), l, split)).toBeUndefined();
    expect(suggest(typed('2026-10', 300), line('1', 300))).toBeUndefined();
    expect(suggest(typed('2026-11', 300, '1'), line('1-2026', 300))).toBeUndefined();
    // Known money does not stand in the way: another amount, or a line of this slip.
    expect(suggest(typed('2026-10', 300), line('1', 200))).toBe('a');
    expect(suggest(typed('2026-11', 300, '1'), line('2', 300), [line('1', 300), line('2', 300)])).toBe('a');
  });
});
