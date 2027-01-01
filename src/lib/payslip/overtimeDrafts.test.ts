import { describe, it, expect } from 'vitest';
import { overtimeEntryOf, payslipOvertimeDrafts } from './overtimeDrafts';
import { overtimeKind } from './overtimeType';
import type { JobEntry, OvertimeEntry } from '../../context/FinanceContext';
import type { PayslipOvertime } from './types';

const job = (id: string, over: Partial<JobEntry> = {}): JobEntry =>
  ({ id, employer: `Employer ${id}`, startDate: '2024-01', endDate: null, role: '', contractedHoursPerWeek: 37.5, ...over });
const line = (amount: number, over: Partial<PayslipOvertime> = {}): PayslipOvertime => ({ text: 'Overtid', kind: 'overtime', hours: 4, amount, ...over });
const row = (amount: number, over: Partial<OvertimeEntry> = {}): OvertimeEntry => ({ id: `o${amount}`, date: '2026-10-05', hours: 4, amount, ...over });
const run = (lines: PayslipOvertime[], stored: OvertimeEntry[] = [], jobs = [job('A')], month = '2026-10') =>
  payslipOvertimeDrafts({ month, payDate: '2026-10-20', employer: 'EMPLOYER A AS', overtime: lines }, jobs, stored, 0);
const registered = (...a: Parameters<typeof run>) => run(...a).map((d) => d.registered);

describe('overtimeKind', () => {
  it('tells overtime, on-call and work on call apart', () => {
    expect(['Overtid 50 %', 'Overtime 100%', 'Overtid fastlønnede 50 %'].map(overtimeKind)).toEqual(Array(3).fill('overtime'));
    expect(['On-Call support 24/7', 'Beredskapsvakt', 'Hjemmevakt', 'Vakttillegg', 'Helgevakt'].map(overtimeKind)).toEqual(Array(5).fill('onCall'));
    expect(['On-Call service', 'Utrykning', 'Aktiv vakt'].map(overtimeKind)).toEqual(Array(3).fill('callOut'));
    expect(['Fastlønn', 'Vaktmester', 'Feriepenger av overtid', 'Overtidsbonus', 'Fast vakttillegg', 'Fast overtid', 'Fastlønn inkl. overtid', 'Nattevakt', 'Ekstravakt'].map(overtimeKind)).toEqual(Array(9).fill(null));
  });
});

describe('payslipOvertimeDrafts', () => {
  it('dates a line on the pay date, on the job of the month', () => {
    expect(run([line(2000)])).toEqual([{ ...line(2000), date: '2026-10-20', jobId: 'A', covered: false, registered: false }]);
    expect(run([line(2000)], [], [job('A')], '')).toEqual([]);
  });

  it('saves nothing when the same slip is imported again', () => {
    const lines = [line(2000), line(2000), line(900, { kind: 'onCall', hours: 50 })];
    const saved = run(lines).map((d, i) => ({ ...overtimeEntryOf(d, '')!, id: `s${i}` }));
    expect(registered(lines, saved)).toEqual([true, true, true]);
    expect(registered(lines, saved.slice(0, 1))).toEqual([true, false, false]);
  });

  it('lets one typed total stand for several lines, equal or not', () => {
    expect(run([line(2000), line(900)], [row(2900)]).map((d) => [d.registered, d.storedAmount, d.slipAmount])).toEqual([[true, 2900, 2900], [true, 2900, 2900]]);
    expect(run([line(2000), line(900)], [row(3000)]).map((d) => [d.registered, d.storedAmount, d.slipAmount])).toEqual([[true, 3000, 2900], [true, 3000, 2900]]);
  });

  it('leaves on-call that the yearly pay covers out of the total', () => {
    const jobs = [job('A', { onCallAnnual: 72000 })];
    const drafts = run([line(6000, { kind: 'onCall', hours: 100 }), line(1800)], [row(1750)], jobs);
    expect(drafts.map((d) => [d.registered, d.covered, d.storedAmount, d.slipAmount]))
      .toEqual([[false, true, undefined, undefined], [true, false, 1750, 1800]]);
  });

  it('lets stored on-call pay stand for on-call lines only, and pairs the same kind first', () => {
    const onCall = line(1000, { kind: 'onCall' });
    expect(registered([onCall, line(1800)], [row(990, { kind: 'onCall' })])).toEqual([true, false]);
    expect(registered([onCall, line(1000)], [row(1000)])).toEqual([false, true]);
  });

  it('puts a final payout on the job that ended, by the employer name', () => {
    const old = job('old', { employer: 'Gammel Kunde', endDate: '2026-09' });
    const jobs = [old, job('new', { employer: 'Ny Kunde', startDate: '2026-10' })];
    const at = (employer: string, all = jobs, month = '2026-10') =>
      payslipOvertimeDrafts({ month, payDate: null, employer, overtime: [line(2000)] }, all, [], 0)[0].jobId;
    expect(at('GAMMEL KUNDE AS')).toBe('old');
    expect(at('NY KUNDE AS')).toBe('new');
    expect(at('UKJENT AS')).toBe('new');
    expect(at('')).toBe('new');
    expect(at('GAMMEL KUNDE AS', jobs, '2027-02')).toBe('new');
  });

  it('pairs a final payout with the same amount on the job active then, not with another amount', () => {
    const jobs = [job('old', { employer: 'Gammel Kunde', endDate: '2026-09' }), job('new', { employer: 'Ny Kunde', startDate: '2026-10' })];
    const on = (employer: string, amount: number, jobId: string) => payslipOvertimeDrafts(
      { month: '2026-10', payDate: null, employer, overtime: [line(2000)] }, jobs, [row(amount, { jobId })], 0)[0].registered;
    expect(on('GAMMEL KUNDE AS', 2000, 'new')).toBe(true);
    expect(on('GAMMEL KUNDE AS', 1900, 'new')).toBe(false);
    expect(on('NY KUNDE AS', 2000, 'old')).toBe(false);
  });

  it('leaves another month and another job out', () => {
    expect(registered([line(2000)], [row(2000, { date: '2026-09-30' })])).toEqual([false]);
    const jobs = [job('A'), job('B')];
    expect(registered([line(2000)], [row(2000, { jobId: 'B' })], jobs)).toEqual([false]);
    expect(registered([line(2000)], [row(2000, { jobId: 'A' })], jobs)).toEqual([true]);
    expect(registered([line(2000)], [row(2000)], jobs)).toEqual([true]);
  });

  it('marks on-call lines that the yearly on-call pay of the job counts, not overtime', () => {
    const lines = [line(900, { kind: 'onCall' }), line(800, { kind: 'callOut' }), line(2000)];
    const covered = (jobs: JobEntry[]) => run(lines, [], jobs).map((d) => d.covered);
    expect(covered([job('A', { onCallAnnual: 24000 })])).toEqual([true, true, false]);
    expect(covered([job('A'), job('B', { onCallAnnual: 24000 })])).toEqual([false, false, false]);
    // No job fits the slip, and one of the active ones has on-call pay.
    expect(covered([job('X'), job('Y', { onCallAnnual: 24000 })])).toEqual([true, true, false]);
  });
});

describe('overtimeEntryOf', () => {
  const entry = (over: Partial<PayslipOvertime>) => overtimeEntryOf(run([line(2000, over)])[0], 'note');

  it('keeps hours worked, and saves time on call with none', () => {
    expect(entry({})).toEqual({ date: '2026-10-20', hours: 4, amount: 2000, jobId: 'A', includeInBudget: false, notes: 'note' });
    expect(entry({ kind: 'callOut' })?.hours).toBe(4);
    expect(entry({ kind: 'onCall', hours: 108 })).toMatchObject({ hours: 0, kind: 'onCall' });
    expect(entry({ kind: 'callOut' })).not.toHaveProperty('kind');
    expect(entry({ kind: 'onCall', hours: null })?.hours).toBe(0);
  });

  it('gives nothing without valid hours or amount', () => {
    for (const over of [{ hours: null }, { hours: NaN }, { hours: -1 }, { amount: NaN }, { amount: 0 }, { amount: -5 }]) expect(entry(over)).toBeNull();
  });
});
