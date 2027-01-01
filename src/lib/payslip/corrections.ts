import type { PayslipCorrection } from './types';

/**
 * Takes a slip's negative lines out of its pay lines. A negative line cancels
 * one positive line with the same text and amount; the ones left are returned
 * as corrections.
 */
export function splitCorrections<T extends { text: string; amount: number }>(
  rows: readonly T[], of: PayslipCorrection['of'],
): { lines: T[]; corrections: PayslipCorrection[] } {
  const lines = rows.filter(r => r.amount > 0);
  const corrections: PayslipCorrection[] = [];
  for (const { text, amount } of rows.filter(r => r.amount < 0)) {
    const at = lines.findIndex(l => l.text === text && Math.abs(l.amount + amount) < 0.005);
    if (at === -1) corrections.push({ text, amount, of });
    else lines.splice(at, 1);
  }
  return { lines, corrections };
}
