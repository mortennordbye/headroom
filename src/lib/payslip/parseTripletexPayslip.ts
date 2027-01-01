import { splitCorrections } from './corrections';
import { isBonusLine } from './bonusType';
import type { ParsedPayslip, PayslipBonus, PayslipReimbursement } from './types';
import { parsePayslipAmount, STRICT_AMOUNT as AMOUNT, STRICT_DIGITS as DIGITS } from './parsePayslipAmount';

/**
 * Parse a Tripletex payslip ("Lønnsslipp for <måned> <år>") into structured values.
 *
 * Input is the text of the PDF, one entry per visual line (see extractPdfText).
 * The page has a period section (pay lines, tax, reimbursements) followed by a
 * "Totalt i <år>" year-to-date section that repeats the same labels, so every
 * period figure is read from the lines before that heading.
 *
 * Returns null when the text doesn't look like a Tripletex payslip, so the
 * provider registry can fall through to another parser.
 */

const MONTHS: Record<string, string> = {
  januar: '01', februar: '02', mars: '03', april: '04', mai: '05', juni: '06',
  juli: '07', august: '08', september: '09', oktober: '10', november: '11', desember: '12',
};

function looksLikeTripletex(lines: string[]): boolean {
  const hay = lines.join('\n');
  return /Lønnsslipp for/.test(hay) && /Lønnsbilag:/.test(hay);
}

/** Parse an amount string, or null when absent/malformed. */
function amount(raw: string | undefined): number | null {
  if (raw == null) return null;
  const n = parsePayslipAmount(raw);
  return Number.isNaN(n) ? null : n;
}

/**
 * Employer name. The first line holds the employee name (left column) and the
 * employer's registered name (right column) joined by a space; Tripletex prints
 * the registered name in capitals, so take the trailing all-caps run ending in
 * a legal-form suffix. Falls back to the whole line (editable in review).
 */
function parseEmployer(line: string): string {
  const m = /((?:[^\s\p{Ll}]+\s+)*(?:AS|ASA|DA|ANS|BA|ENK|NUF|SA))$/u.exec(line);
  return m && m[1].includes(' ') ? m[1] : line;
}

/**
 * Expense reimbursements in the period section. Each claim starts with an
 * «Ansattutlegg nummer X, <name>» line; its block runs to the next claim, the
 * «Sum (utbetales …)» line or the end of the section, and must hold exactly
 * one «Gjeld til ansatte …» line. The amount is read from the end of that
 * line, else from the next line when it holds only an amount, else from the
 * end of the claim line. A name that wraps onto its own line is skipped.
 *
 * Returns null when unsure: a «Gjeld til ansatte» line outside a claim, a
 * claim with no or two such lines, or a claim with no amount. The budget then
 * keeps its fallback (outlays refunded by hand) for the month.
 */
function parseReimbursements(period: string[]): PayslipReimbursement[] | null {
  const claim = /^Ansattutlegg nummer (\S+?),?(?:\s|$)/;
  const debt = /^Gjeld til ansatte\b/;
  const trailing = new RegExp(String.raw`(${AMOUNT})$`);
  const bare = new RegExp(String.raw`^(${AMOUNT})$`);
  const end = /^Sum\b/;

  const out: PayslipReimbursement[] = [];
  let claimed = 0;
  for (let i = 0; i < period.length; i++) {
    const c = claim.exec(period[i]);
    if (!c) continue;
    let stop = i + 1;
    while (stop < period.length && !claim.test(period[stop]) && !end.test(period[stop])) stop++;
    const block = period.slice(i + 1, stop);
    const debtAt = block.flatMap((l, j) => (debt.test(l) ? [j] : []));
    if (debtAt.length !== 1) return null;
    claimed++;
    const j = debtAt[0];
    const raw = trailing.exec(block[j])?.[1]
      ?? bare.exec(block[j + 1] ?? '')?.[1]
      ?? trailing.exec(period[i].slice(c[0].length))?.[1];
    const n = amount(raw);
    if (n == null || !(n > 0)) return null;
    out.push({ ref: c[1], amount: n });
    i = stop - 1;
  }
  // Every «Gjeld til ansatte» line of the period must belong to a claim.
  if (period.filter((l) => debt.test(l)).length !== claimed) return null;
  return out;
}

/**
 * Bonus lines in the period section: «<Lønnsart> <Beskrivelse> [Grunnlag] <Beløp>»
 * with «bonus», «provisjon» or «commission» in the text, e.g. «Bonus Kvartalsbonus Prosent 5 000,00». The
 * text drops the amount, the column words after it and a leading «Bonus» when
 * a description follows, so the line reads «Kvartalsbonus».
 */
function parseBonuses(period: string[]): PayslipBonus[] {
  const trailing = new RegExp(String.raw`\s*(${AMOUNT})$`);
  const columns = new RegExp(String.raw`(?:\s+(?:Prosent|${AMOUNT}))+$`);
  const out: PayslipBonus[] = [];
  for (const line of period) {
    if (!isBonusLine(line) || /^(?:Ansattutlegg|Gjeld til ansatte|Sum|Skattetrekk|Forskuddstrekk)\b/.test(line)) continue;
    const m = trailing.exec(line);
    const n = amount(m?.[1]);
    if (!m || n == null) continue;
    let text = line.slice(0, m.index).replace(columns, '').trim();
    const rest = /^Bonus\s+(.+)$/i.exec(text);
    if (rest) text = rest[1];
    out.push({ text, amount: n });
  }
  return out;
}

export function parseTripletexPayslip(lines: string[]): ParsedPayslip | null {
  if (!looksLikeTripletex(lines)) return null;

  const ytdStart = lines.findIndex(l => /^Totalt i \d{4}$/.test(l));
  const period = ytdStart === -1 ? lines : lines.slice(0, ytdStart);
  const text = period.join(' ');

  // Header row under "Lønnsslipp for / Utbetalingsdato / Til utbetaling".
  const header = new RegExp(String.raw`^(\p{L}+) (\d{4}) (\d{2})\.(\d{2})\.(\d{4}) (${AMOUNT})$`, 'u');
  const h = period.map(l => header.exec(l)).find(m => m && MONTHS[m[1].toLowerCase()]);

  const fixed = period
    .map(l => new RegExp(String.raw`^Fastlønn\b.*?(${AMOUNT})$`).exec(l))
    .find(Boolean);

  // Tax line: "Skattetrekk Grunnlag prosenttrekk (38,0%): -25 650,00 67 500,00."
  // The description (ending in the base and a full stop) wraps onto the next
  // line when it's long, so match against the joined text in either order.
  const tax = new RegExp(String.raw`Skattetrekk\b.*?(?<![\d,])(-${DIGITS})`).exec(text);
  const base = new RegExp(String.raw`Grunnlag \p{L}*trekk[^:]*:\s*(?:${AMOUNT}\s+)?(${AMOUNT})\.`, 'u').exec(text);
  const pct = /Grunnlag prosenttrekk \((\d+(?:,\d+)?)%\)/.exec(text);

  const taxWithheld = amount(tax?.[1]);
  const gross = amount(base?.[1]);

  // Holiday pay is only printed year-to-date, so derive this period's accrual
  // from the year's rate (accrued ÷ holiday base) applied to the period's pay.
  // The accrual line names its year; earlier years' balances are skipped.
  const ytd = ytdStart === -1 ? [] : lines.slice(ytdStart);
  const ytdAmount = (re: RegExp) => amount(ytd.map(l => re.exec(l)).find(Boolean)?.[1]);
  const holidayBase = ytdAmount(new RegExp(String.raw`^Grunnlag feriepenger (${AMOUNT})$`));
  const holidayAccrued = h
    ? ytdAmount(new RegExp(String.raw`^Feriepenger til gode - opptjent i ${h[2]} (${AMOUNT})$`))
    : null;
  const holidayPay = gross != null && holidayBase && holidayAccrued != null
    ? Math.round((gross * holidayAccrued / holidayBase) * 100) / 100
    : null;

  const bonuses = splitCorrections(parseBonuses(period), 'bonus');

  return {
    provider: 'tripletex',
    period: h ? `${h[2]}-${MONTHS[h[1].toLowerCase()]}` : null,
    payDate: h ? `${h[5]}-${h[4]}-${h[3]}` : null,
    employer: parseEmployer(lines[0] ?? ''),
    jobStartMonth: null,
    annualSalary: null,
    monthlySalary: amount(fixed?.[1]),
    taxPercent: pct ? parseFloat(pct[1].replace(',', '.')) : null,
    positionPct: null,
    // The slip has no gross line; the tax base is the period's taxable pay.
    gross,
    // What's paid to the account, including any expense reimbursements.
    net: amount(h?.[6]),
    taxWithheld: taxWithheld == null ? null : Math.abs(taxWithheld),
    holidayPayThisYear: holidayPay,
    reimbursements: parseReimbursements(period),
    bonuses: bonuses.lines,
    overtime: [],
    corrections: bonuses.corrections,
  };
}
