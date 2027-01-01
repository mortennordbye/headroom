// @vitest-environment happy-dom
// The forecast's split of new saving uses the same income as the planned saving
// it splits: on a tax card, the card year's mean, not December's own take-home.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type JobEntry, type SalaryEntry, type Saving } from './FinanceContext';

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
const savings = [
  { id: 'p', name: 'Fond', amount: 0, mode: 'percent', percent: 10, destinationKind: 'portfolio' },
  { id: 'b', name: 'Buffer', amount: 2_000, destinationKind: 'bufferAccount' },
] as Saving[];

async function at(date: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(`${date}T12:00:00`));
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  await act(async () => { root.render(<FinanceProvider><Probe /></FinanceProvider>); await Promise.resolve(); });
  act(() => latest!.importAll({ jobs, salaries, savings, savingsTargetPercent: 30, region: 'no', taxCard: { kind: 'table', table: '8130', year: 2026 } }));
  return latest!;
}

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  latest = null;
});

describe('projectionSavingsSplit', () => {
  it('adds up to the planned saving, with the part no transfer moves apart', async () => {
    const c = await at('2026-12-15');
    const s = c.projectionSavingsSplit;
    expect(s.toOther).toBe(2_000);
    expect(s.toShares).toBeGreaterThan(0);
    expect(s.unallocated).toBeGreaterThan(0);
    expect(s.toShares + s.toOther + s.unallocated).toBeCloseTo(c.projectionMonthlySaving, 6);
  });
  it.each(['2026-06-15', '2026-12-15'])('is the normal month\'s split in %s too', async (date) => {
    const special = (await at(date)).projectionSavingsSplit;
    act(() => root.unmount());
    root = createRoot(host);
    const normal = (await at('2026-10-15')).projectionSavingsSplit;
    expect(special).toEqual(normal);
  });
});
