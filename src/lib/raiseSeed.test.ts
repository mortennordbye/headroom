import { describe, it, expect } from 'vitest';
import { historicRaisePct, raiseSeedPct } from './raiseSeed';

const pay = (...rows: [string, number][]) => rows.map(([effectiveDate, grossAnnual]) => ({ effectiveDate, grossAnnual }));

describe('historicRaisePct', () => {
  it('is the average yearly raise over the whole history, in any order', () => {
    expect(historicRaisePct(pay(['2024-01', 605_000], ['2022-01', 500_000]))).toBe(10);
  });
  it('is null without two salaries apart in time, without a first salary, and when pay fell', () => {
    expect(historicRaisePct(pay(['2024-01', 600_000]))).toBeNull();
    expect(historicRaisePct(pay(['2024-01', 600_000], ['2024-01', 610_000]))).toBeNull();
    expect(historicRaisePct(pay(['2022-01', 0], ['2024-01', 610_000]))).toBeNull();
    expect(historicRaisePct(pay(['2022-01', 600_000], ['2024-01', 500_000]))).toBeNull();
  });
});

describe('raiseSeedPct', () => {
  it('stops at 4.5 % however fast pay has grown', () => {
    expect(raiseSeedPct(pay(['2022-01', 500_000], ['2024-01', 605_000]))).toBe(4.5);
  });
  it('follows a slower history', () => {
    expect(raiseSeedPct(pay(['2022-01', 500_000], ['2024-01', 530_450]))).toBe(3);
  });
  it('is 4.5 % without a history', () => {
    expect(raiseSeedPct([])).toBe(4.5);
  });
});
