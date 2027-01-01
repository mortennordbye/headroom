/**
 * Structured values extracted from a payslip PDF.
 *
 * The parser fills in every headline field it can find, even though v1 of the
 * importer only *writes* `annualSalary` to the salary tracker. The extra fields
 * (gross, net, tax, holiday pay) are shown read-only in the review UI as a
 * confidence check and are the seam for wiring more writers later — see
 * PayslipImportModal.
 *
 * A field is `null` when the payslip didn't contain it (or it couldn't be
 * parsed). Never NaN — callers can treat null as "not present".
 */
export interface ParsedPayslip {
  provider: 'visma' | 'tripletex';
  /** Payroll period, 'YYYY-MM' (Visma: "Lønnskjøring"). */
  period: string | null;
  /** Payment date, 'YYYY-MM-DD' (Visma: "Utbetalingsdato"). */
  payDate: string | null;
  /** Employer name — best-effort, editable in the review UI. */
  employer: string;
  /** When the position started, 'YYYY-MM' (Visma: "Startdato stilling"). */
  jobStartMonth: string | null;
  /** Annual gross salary — the only value v1 writes (Visma: "Årslønn"). */
  annualSalary: number | null;
  /** Monthly gross salary (Visma: "Månedslønn"). */
  monthlySalary: number | null;
  /** Withholding-tax percentage (Visma: "Skatteprosent"). */
  taxPercent: number | null;
  /** Position percentage, e.g. 100 (Visma: "Stillingsprosent"). */
  positionPct: number | null;
  /** Gross pay for the period (Visma: "Bruttolønn"). */
  gross: number | null;
  /** Net pay for the period (Visma: "Nettolønn"). */
  net: number | null;
  /** Tax withheld this period, positive NOK (Visma: "Forskuddstrekk"/"Prosenttrekk"). */
  taxWithheld: number | null;
  /** Holiday pay accrued this year, period column (Visma: "Feriepenger årets"). */
  holidayPayThisYear: number | null;
  /**
   * Expense reimbursements paid with this salary, one per line on the slip
   * (Tripletex: «Ansattutlegg nummer X» + «Gjeld til ansatte … amount»). They
   * are part of `net`. Empty when the slip lists none; null when the parser
   * does not read such lines (Visma) or cannot read them with certainty, so
   * the budget keeps its fallback there.
   */
  reimbursements: PayslipReimbursement[] | null;
  /**
   * Bonus lines of the pay period, one per line on the slip: a pay line whose
   * text holds «bonus», «provisjon» or «commission» (not holiday pay) with a positive amount. The year's
   * totals are not read. Empty when the slip has none.
   */
  bonuses: PayslipBonus[];
  /**
   * Overtime and on-call pay lines of the period with a positive amount.
   * Empty when the slip has none, or the parser does not read them (Tripletex).
   */
  overtime: PayslipOvertime[];
  /**
   * Negative bonus, overtime and on-call lines that no positive line with the
   * same text and amount cancels. They are not saved; the importer warns.
   */
  corrections: PayslipCorrection[];
}

/** One correction line: its text, the negative NOK amount, and the lines it corrects. */
export interface PayslipCorrection {
  text: string;
  amount: number;
  of: 'bonus' | 'overtime';
}

/** One reimbursement line: the payroll's reference and the positive NOK amount. */
export interface PayslipReimbursement {
  ref: string;
  amount: number;
}

/** One bonus line: its text on the slip (without the amount) and the positive NOK amount. */
export interface PayslipBonus {
  text: string;
  amount: number;
}

/** One overtime or on-call line: its text on the slip and the positive NOK amount. */
export interface PayslipOvertime {
  text: string;
  /** Overtime, being on call (standby), or work done while on call. */
  kind: 'overtime' | 'onCall' | 'callOut';
  /**
   * The line's quantity («Antall»); null when it does not fit the rate and the
   * amount, so the line is not certain. 0 for a supplement whose hours another
   * overtime line has.
   */
  hours: number | null;
  amount: number;
}
