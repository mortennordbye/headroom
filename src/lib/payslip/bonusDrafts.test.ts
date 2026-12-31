import { describe, it, expect } from 'vitest';
import { guessBonusType } from './bonusType';
import { payslipBonusDrafts } from './bonusDrafts';
import type { BonusEntry, JobEntry } from '../../context/FinanceContext';

describe('guessBonusType', () => {
  it('reads the type from words in the line', () => {
    expect(guessBonusType('Sertifiseringsbonus')).toBe('certification');
    expect(guessBonusType('Certification bonus')).toBe('certification');
    expect(guessBonusType('Signeringsbonus')).toBe('signing');
    expect(guessBonusType('Velkomstbonus')).toBe('signing');
    expect(guessBonusType('Ytelsesbonus')).toBe('performance');
    expect(guessBonusType('Prestasjonsbonus')).toBe('performance');
    expect(guessBonusType('Overskuddsdeling bonus')).toBe('profit_share');
    expect(guessBonusType('Årsbonus 2026')).toBe('annual');
  });

  it('falls back to other', () => {
    expect(guessBonusType('Bonus')).toBe('other');
    expect(guessBonusType('Kvartalsbonus')).toBe('other');
    expect(guessBonusType('Provisjon')).toBe('commission');
    expect(guessBonusType('Sales commission')).toBe('commission');
  });
});

describe('payslipBonusDrafts', () => {
  const job = (id: string, employer: string, startDate: string, endDate: string | null): JobEntry =>
    ({ id, employer, startDate, endDate, role: '', contractedHoursPerWeek: 37.5 });
  const jobs = [job('old', 'Old Employer', '2023-08', '2026-09'), job('new', 'Example', '2026-09', null)];
  const slip = { month: '2026-10', payDate: '2026-10-20', employer: 'EXAMPLE CONSULT AS', bonuses: [{ text: 'Sertifiseringsbonus', amount: 8000 }] };

  it('saves a line on the pay date, on the one job of the month, with the guessed type', () => {
    expect(payslipBonusDrafts(slip, jobs, [], 0)).toEqual([
      { text: 'Sertifiseringsbonus', amount: 8000, type: 'certification', date: '2026-10-20', jobId: 'new', registered: false },
    ]);
  });

  it('picks the job named on the slip in a job change month, else none', () => {
    const sept = { ...slip, month: '2026-09', payDate: '2026-09-20' };
    expect(payslipBonusDrafts(sept, jobs, [], 0)[0].jobId).toBe('new');
    expect(payslipBonusDrafts({ ...sept, employer: 'OLD EMPLOYER AS' }, jobs, [], 0)[0].jobId).toBe('old');
    expect(payslipBonusDrafts({ ...sept, employer: 'Someone Else AS' }, jobs, [], 0)[0].jobId).toBeNull();
    expect(payslipBonusDrafts({ ...slip, month: '2022-01', payDate: null }, jobs, [], 0)[0].jobId).toBeNull();
  });

  it('falls back to the payday, capped at the month end, then the last day', () => {
    const noDate = { ...slip, month: '2026-02', payDate: null };
    expect(payslipBonusDrafts(noDate, jobs, [], 20)[0].date).toBe('2026-02-20');
    expect(payslipBonusDrafts(noDate, jobs, [], 31)[0].date).toBe('2026-02-28');
    expect(payslipBonusDrafts(noDate, jobs, [], 0)[0].date).toBe('2026-02-28');
    expect(payslipBonusDrafts({ ...slip, payDate: '2026-11-02' }, jobs, [], 0)[0].date).toBe('2026-10-31');
  });

  it('marks a line whose amount is already stored in the month, once per stored bonus', () => {
    const stored: BonusEntry[] = [{ id: 'b1', date: '2026-10-05', amount: 8000, type: 'other' }];
    const two = { ...slip, bonuses: [slip.bonuses[0], { text: 'Bonus', amount: 8000 }] };
    expect(payslipBonusDrafts(two, jobs, stored, 0).map((d) => d.registered)).toEqual([true, false]);
    expect(payslipBonusDrafts(slip, jobs, [{ ...stored[0], date: '2026-09-30' }], 0)[0].registered).toBe(false);
    expect(payslipBonusDrafts(slip, jobs, [{ ...stored[0], amount: 7999 }], 0)[0].registered).toBe(false);
  });

  it('gives nothing for a slip with no bonus lines or no valid month', () => {
    expect(payslipBonusDrafts({ ...slip, bonuses: [] }, jobs, [], 0)).toEqual([]);
    expect(payslipBonusDrafts({ ...slip, month: '' }, jobs, [], 0)).toEqual([]);
  });
});

describe('a commission line', () => {
  const jobs: JobEntry[] = [{ id: 'j', startDate: '2024-01', endDate: null, employer: 'Example Consult', role: 'R', contractedHoursPerWeek: 37.5 }];
  const slip = { month: '2026-10', payDate: '2026-10-20', employer: 'EXAMPLE CONSULT AS', bonuses: [{ text: 'Provisjon', amount: 12500 }] };
  const stored = (over: Partial<BonusEntry> = {}): BonusEntry => ({ id: 'c', date: '2026-10-15', amount: 12500, type: 'commission', jobId: 'j', ...over });

  it('is new when the month has no commission', () => {
    expect(payslipBonusDrafts(slip, jobs, [stored({ date: '2026-09-15' }), stored({ type: 'annual', amount: 3000 })], 0)[0]).toMatchObject({ type: 'commission', registered: false });
  });

  it('is not saved twice, also when the typed amount differs', () => {
    expect(payslipBonusDrafts(slip, jobs, [stored()], 0)[0]).toMatchObject({ registered: true });
    expect(payslipBonusDrafts(slip, jobs, [stored({ amount: 12000 })], 0)[0]).toMatchObject({ registered: true, storedAmount: 12000 });
  });

  it('is new when the stored commission is from another job, or answers for another line', () => {
    expect(payslipBonusDrafts(slip, jobs, [stored({ amount: 12000, jobId: 'other' })], 0)[0].registered).toBe(false);
    const two = { ...slip, bonuses: [{ text: 'Provisjon', amount: 900 }, slip.bonuses[0]] };
    expect(payslipBonusDrafts(two, jobs, [stored()], 0).map((d) => d.registered)).toEqual([false, true]);
  });
});
