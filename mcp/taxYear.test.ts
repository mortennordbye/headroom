// The MCP forecast for a month taxes with the year of the months it reads, not
// the clock's: in January 2027 a forecast from March 2026 never reaches the 2027
// figures, so its savings seed and its projection agree.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { fullFixture } from './fixture';

vi.mock('../src/lib/norwegianTax', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/lib/norwegianTax')>();
  return { ...real, calcTaxByRegion: vi.fn(real.calcTaxByRegion) };
});

afterEach(() => { vi.useRealTimers(); });

describe('MCP forecast tax year', () => {
  it('never taxes a 2026 forecast with the clock year 2027', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-15T12:00:00'));
    const { calcTaxByRegion } = await import('../src/lib/norwegianTax');
    const derive = await import('./derive');
    vi.mocked(calcTaxByRegion).mockClear();
    derive.forecast(fullFixture(), {}, '2026-03');
    const years = vi.mocked(calcTaxByRegion).mock.calls.map((c) => c[6]);
    expect(years.length).toBeGreaterThan(0);
    expect(years.filter((y) => y === undefined || y > 2026)).toEqual([]);
  });
});
