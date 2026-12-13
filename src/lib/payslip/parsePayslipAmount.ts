/**
 * Parse a Norwegian payslip money amount into a number.
 *
 * Payslips print amounts as "61 666,67", "740 000,00", "-36 994,31", "0,00" —
 * space-grouped thousands (regular space, non-breaking space, or thin space,
 * depending on how the PDF text extractor emits them) with a comma decimal and
 * a leading minus for deductions.
 *
 * This is deliberately separate from `parseLocaleNumber` (validators.ts), which
 * accepts only exact three-digit space groups as a user types them.
 *
 * Returns NaN when the string isn't a well-formed amount.
 */
export function parsePayslipAmount(s: string): number {
  const cleaned = s
    // Strip every space-like grouping char. JS's \s covers ASCII space, NBSP,
    // thin space and narrow no-break space — all of which a PDF text extractor
    // may emit as the thousands separator.
    .replace(/\s/g, '')
    .replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(cleaned)) return NaN;
  return parseFloat(cleaned);
}

/**
 * One payslip amount token, e.g. "62 500,00", "-25 650,00". Thousands groups
 * are strictly three digits and the token can't start mid-number, so a column
 * value next to it ("2026 62 500,00") isn't bridged into the amount.
 */
export const STRICT_DIGITS = String.raw`\d{1,3}(?: \d{3})*,\d{2}(?!\d)`;
export const STRICT_AMOUNT = String.raw`(?<![\d,])-?${STRICT_DIGITS}`;
