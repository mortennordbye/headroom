// A year on the skattekort, month by month: the salary model's gross for each
// month and what the card withholds from it. The Skattekort card shows these
// months, and the restskatt estimate uses them for the months that have no
// payslip. The card rules (no trekk in June and half in December on a table
// card, every month on a percent card) live in `withholdingForMonth`.
import type { BonusEntry, JobEntry, OvertimeEntry, SalaryEntry } from '../context/FinanceContext';
import type { HolidayPayYear } from './feriepenger';
import { holidayPayInMonth, withholdingByMonth, type TaxCard } from './forskuddstrekk';
import { activeJobBreakdown } from './salary';

export interface CardMonth {
  /** The month's gross: salary, bonus and overtime paid that month, and holiday pay landing in it. */
  gross: number;
  /** What the card withholds that month. */
  withheld: number;
}

export interface TaxCardYearInput {
  card: TaxCard;
  salaries: SalaryEntry[];
  jobs: JobEntry[];
  bonuses: BonusEntry[];
  overtime: OvertimeEntry[];
  /** `holidayPayYear` for the card's year, or null outside the Norwegian model. */
  holiday: HolidayPayYear | null;
}

/** Jan–Dec (index 0 = January) of the card's year. */
export function taxCardYearMonths(i: TaxCardYearInput): CardMonth[] {
  const year = i.card.year;
  const key = (m: number) => `${year}-${String(m).padStart(2, '0')}`;
  const grossFor = (m: number) => activeJobBreakdown(i.salaries, i.jobs, key(m)).reduce((s, c) => s + c.gross, 0) / 12;
  // Every bonus and overtime payout dated this year, in the month it lands.
  const extraFor = (m: number) =>
    i.bonuses.reduce((s, b) => (b.date.startsWith(key(m)) ? s + b.amount : s), 0) +
    i.overtime.reduce((s, o) => (o.date.startsWith(key(m)) ? s + o.amount : s), 0);
  // Holiday pay lands in June (payout less the fratrekk) and in any exit month,
  // withheld or not by `holidayPayWithheld`. A negative June part lowers June's
  // pay, down to 0; the rest of the fratrekk comes off July.
  const hp = i.holiday;
  const juneAmount = hp ? hp.junePay - hp.juneDeduction : 0;
  const holiday = (m: number) => holidayPayInMonth(i.card, key(m), juneAmount, hp?.exitPayouts ?? [], grossFor(6));
  const payFor = (m: number) => grossFor(m) + Math.min(0, holiday(m).withheld);
  const withheld = withholdingByMonth(i.card, payFor, (m) => extraFor(m) + Math.max(0, holiday(m).withheld), year);
  return withheld.map((w, idx) => ({ gross: grossFor(idx + 1) + extraFor(idx + 1) + holiday(idx + 1).gross, withheld: w }));
}
