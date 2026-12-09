import { describe, it, expect } from 'vitest';
import { bufferSplit, earmarkActive, earmarkedTotal, sanitizeBufferEarmarks } from './bufferEarmarks';
import { calcEmergencyFundStatus } from './calculations';

describe('buffer earmarks', () => {
  const holiday = { id: 'e1', label: 'Holiday-pay deduction', amount: 30_000, until: '2027-06' };
  const repair = { id: 'e2', label: 'Car service', amount: 5_000 };

  it('counts an earmark through its until month, and one without until always', () => {
    expect(earmarkActive(holiday, '2027-06')).toBe(true);
    expect(earmarkActive(holiday, '2027-07')).toBe(false);
    expect(earmarkActive(repair, '2099-01')).toBe(true);
    expect(earmarkedTotal([holiday, repair], '2027-06')).toBe(35_000);
    expect(earmarkedTotal([holiday, repair], '2027-07')).toBe(5_000);
    expect(earmarkedTotal(undefined, '2027-07')).toBe(0);
  });

  it('splits the balance into earmarked and free, never below 0', () => {
    expect(bufferSplit(100_000, [holiday, repair], '2026-12')).toEqual({ balance: 100_000, earmarked: 35_000, free: 65_000 });
    expect(bufferSplit(20_000, [holiday], '2026-12')).toEqual({ balance: 20_000, earmarked: 20_000, free: 0 });
    expect(bufferSplit(100_000, [], '2026-12')).toEqual({ balance: 100_000, earmarked: 0, free: 100_000 });
  });

  it('keeps a broken amount out of the sum', () => {
    const broken = { id: 'x', label: 'x', amount: NaN };
    const negative = { id: 'y', label: 'y', amount: -500 };
    expect(bufferSplit(10_000, [broken, negative], '2026-12').free).toBe(10_000);
  });

  it('makes the emergency fund cover fewer months when part is set aside', () => {
    const all = calcEmergencyFundStatus(100_000, 20_000);
    const free = calcEmergencyFundStatus(bufferSplit(100_000, [holiday], '2026-12').free, 20_000);
    expect(all.monthsCovered).toBe(5);
    expect(free.monthsCovered).toBe(3.5);
    expect(free.shortfallToMin).toBe(0);
  });

  it('sanitizes a stored list', () => {
    expect(sanitizeBufferEarmarks(undefined)).toEqual([]);
    expect(sanitizeBufferEarmarks([
      { id: 'a', label: 'Ferie', amount: '12 000', until: '2027-06' },
      { label: 7, amount: 'x', until: '2027-13' },
      null,
    ])).toEqual([
      { id: 'a', label: 'Ferie', amount: 12_000, until: '2027-06' },
      { id: 'earmark-2', label: '', amount: 0 },
    ]);
  });
});
