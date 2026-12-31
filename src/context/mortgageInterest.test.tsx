// @vitest-environment happy-dom
// The mortgage interest in the net pay is that of the month's own year, and a
// projection from one month carries a normal year.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type JobEntry, type SalaryEntry } from './FinanceContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return null;
}
let root: Root;
let host: HTMLDivElement;
const jobs: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const salaries: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 750_000, changeType: 'initial' }];

beforeEach(async () => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-15T12:00:00'));
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  latest = null;
});

const load = (startDate: string) => act(() => latest!.importAll({
  jobs, salaries, region: 'no', savingsTargetPercent: 20, housingMode: 'homeowner',
  assets: { ...latest!.assets, houseDebt: 3_000_000 },
  homeowner: { ...latest!.homeowner, rente: 5, nedbetalingstid: 25, nedbetalingstidAsOf: '2026-12', currentMortgageBalanceAsOf: '2026-12', startDate },
}));

describe('a mortgage paid out in November', () => {
  it('counts one month this year, a full year from January, and a normal year in projections', () => {
    load('2020-01');
    const normal = { month: latest!.projectionMonthlySaving, now: latest!.currentPlanMonthlySaving, full: latest!.fullYearMortgageInterest };
    load('2026-11');
    expect(latest!.mortgageInterestFor(2026)).toBeCloseTo(12_522, -1);
    expect(latest!.mortgageInterestFor(2027)).toBeCloseTo(latest!.fullYearMortgageInterest, 4);
    const december = latest!.derivedMonthlyIncome;
    expect({ month: latest!.projectionMonthlySaving, now: latest!.currentPlanMonthlySaving, full: latest!.fullYearMortgageInterest }).toEqual(normal);
    act(() => latest!.setCurrentMonth(new Date(2027, 0, 1)));
    // 22 % of the difference in interest, over 12 months.
    const more = (latest!.mortgageInterestFor(2027) - latest!.mortgageInterestFor(2026)) * 0.22 / 12;
    expect(more).toBeGreaterThan(2_000);
    expect(latest!.derivedMonthlyIncome - december).toBeGreaterThan(more * 0.9);
  });
});
