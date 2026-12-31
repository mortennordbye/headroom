import type { BonusType } from '../../context/FinanceContext';

/** A pay line the importer reads as a bonus row: a bonus or a commission, not the holiday pay on one. */
export const isBonusLine = (text: string): boolean => /bonus|provisjon|commission/i.test(text) && !/feriepeng/i.test(text);

/** Words in a bonus line's text and the type they point to, checked in order. */
const RULES: readonly [RegExp, BonusType][] = [
  [/provisjon|commission/i, 'commission'],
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
