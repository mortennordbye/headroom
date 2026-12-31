// The rate-change and past-rate dialogs of the mortgage (Bolig) and the debts
// (Gjeld): the same fields, checks and messages.
import type { ModalField } from '../components/EditModal';
import type { Language, translations } from '../i18n/translations';
import { currentMonthKey } from './date';
import type { PastRate } from './rateHistory';
import { isValidYearMonth, parseLocaleNumber } from './validators';

type LoanTexts = (typeof translations)[Language]['loanPage'];

/** "Renten gjelder fra", beside a rate: empty corrects the rate without a past one. */
export const rateFromField = (lp: LoanTexts): ModalField => ({
  key: 'from', label: lp.rateFromField, type: 'monthpicker', pickerMode: 'month', value: '', placeholder: currentMonthKey(), hint: lp.rateFromHint,
});

/** A month given that is malformed or later than this one. */
export const badRateFrom = (from: string): boolean => !!from && (!isValidYearMonth(from) || from > currentMonthKey());

/** The fields for a past rate, `row` when it is edited. */
export const pastRateFields = (lp: LoanTexts, row?: PastRate): ModalField[] => [
  { key: 'value', label: lp.rateEditTitle, type: 'number', value: row ? String(row.ratePct) : '' },
  { key: 'until', label: lp.pastRateLastMonth, type: 'monthpicker', pickerMode: 'month', value: row?.until ?? '', placeholder: '2022-07', hint: lp.pastRateHint },
];

/** The past rate typed, or null when it is not a rate of 0 or more and a month before this one. */
export function readPastRate(vals: Record<string, string>, lang: Language): PastRate | null {
  const ratePct = parseLocaleNumber(vals.value, lang);
  return !(ratePct >= 0) || !isValidYearMonth(vals.until) || vals.until >= currentMonthKey() ? null : { ratePct, until: vals.until };
}
