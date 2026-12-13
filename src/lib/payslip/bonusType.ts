import type { BonusType } from '../../context/FinanceContext';

/** Words in a bonus line's text and the type they point to, checked in order. */
const RULES: readonly [RegExp, BonusType][] = [
  [/sertifiser|certific/i, 'certification'],
  [/signer|signing|velkomst/i, 'signing'],
  [/ytelse|prestasjon|performance/i, 'performance'],
  [/overskudd|profit/i, 'profit_share'],
  [/årsbonus|annual/i, 'annual'],
];

/** The bonus type a payslip line's text points to; «other» when no word fits. */
export function guessBonusType(text: string): BonusType {
  return RULES.find(([re]) => re.test(text))?.[1] ?? 'other';
}
