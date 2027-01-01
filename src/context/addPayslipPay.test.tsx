// @vitest-environment happy-dom
// Imported payslip rows and their OTP records are saved together, under the same ids.
import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type JobEntry, type SalaryEntry } from './FinanceContext';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Every render's rows and records, to see that none has the one without the other. */
let renders: { rows: string[]; records: string[] }[] = [];
let latest: ReturnType<typeof useFinance> | null = null;
function Probe() {
  const ctx = useFinance();
  useEffect(() => {
    latest = ctx;
    renders.push({
      rows: [...ctx.bonuses.map((b) => `bonus:${b.id}`), ...ctx.overtime.map((o) => `overtime:${o.id}`)],
      records: Object.keys(ctx.pension.otpBonusPosted ?? {}),
    });
  });
  return null;
}
let root: Root;
let host: HTMLDivElement;
const jobs: JobEntry[] = [{ id: 'j', startDate: '2020-01', endDate: null, employer: 'A', role: 'R', contractedHoursPerWeek: 37.5 }];
const salaries: SalaryEntry[] = [{ id: 's', jobId: 'j', effectiveDate: '2020-01', grossAnnual: 600_000, changeType: 'initial' }];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2027-01-15T12:00:00'));
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it('records imported rows older than the confirmed OTP balance as settled', () => {
  act(() => latest!.importAll({ jobs, salaries, region: 'no', pension: { ...latest!.pension, otpAutoPost: true, otpLastPostedMonth: '2027-01', otpBonusPosted: {} } }));
  act(() => latest!.updatePension('otpBalance', 100_000));
  renders = [];
  act(() => latest!.addPayslipPay({
    bonuses: [{ date: '2026-11-20', amount: 10_000, type: 'annual' }],
    overtime: [{ date: '2026-11-20', hours: 0, amount: 6_000, kind: 'onCall' }, { date: '2027-01-10', hours: 2, amount: 900 }],
  }));
  const [bonus, onCall, january] = renders.at(-1)!.rows;
  expect(january).toBeDefined();
  for (const r of renders) expect(r).toEqual({ rows: [bonus, onCall, january], records: [bonus, onCall] });
  expect(latest!.pension.otpBonusPosted![onCall]).toMatchObject({ pay: 6_000, otp: 0 });
});
