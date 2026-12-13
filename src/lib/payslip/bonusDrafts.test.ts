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
