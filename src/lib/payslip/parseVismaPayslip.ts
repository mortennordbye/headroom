import { isBonusLine } from './bonusType';
import { splitCorrections } from './corrections';
import { overtimeKind } from './overtimeType';
import type { ParsedPayslip, PayslipBonus, PayslipOvertime } from './types';
import { parsePayslipAmount, STRICT_AMOUNT } from './parsePayslipAmount';

/**
 * Parse a Visma Payslip (visma.net) into structured values.
 *
 * Input is the text of the PDF, one entry per visual line, top-to-bottom and
 * left-to-right within a line (see extractPdfText). Pure and deterministic so
 * it can be unit-tested against a fixture of extracted lines.
 *
 * Returns null when the text doesn't look like a Visma payslip, so the provider
 * registry can fall through to another parser.
 */

/** Matches a payslip amount token, e.g. "740 000,00", "-8 095,00", "0,00". */
const AMOUNT = String.raw`-?\d[\d\s]*,\d{2}`;

function looksLikeVisma(lines: string[]): boolean {
  const hay = lines.join('\n');
  return /Lønnsslipp/i.test(hay) && (/Visma/i.test(hay) || /Lønnskjøring/i.test(hay));
}

/** First capture group of the first line matching `re`, or null. */
function firstMatch(lines: string[], re: RegExp): string | null {
  for (const line of lines) {
    const m = re.exec(line);
    if (m) return m[1];
  }
  return null;
}

/** Parse a captured amount string, or null when absent/malformed. */
function amount(raw: string | null): number | null {
  if (raw == null) return null;
  const n = parsePayslipAmount(raw);
  return Number.isNaN(n) ? null : n;
}

/** "DD.MM.YYYY" → "YYYY-MM-DD", or null. */
function toIsoDate(raw: string | null): string | null {
  if (!raw) return null;
  const m = /^(\d{2})\.(\d{2})\.(\d{4})$/.exec(raw);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** "DD.MM.YYYY" → "YYYY-MM", or null. */
function toMonth(raw: string | null): string | null {
  const iso = toIsoDate(raw);
  return iso ? iso.slice(0, 7) : null;
}

/**
 * Employer name. The header wraps the name across lines with the legal-form
 * suffix ("AS", "ASA", …) on its own line, so take the first line and append a
 * nearby bare suffix token when present.
 */
function parseEmployer(lines: string[]): string {
  const base = (lines[0] ?? '').trim();
  const suffix = lines
    .slice(1, 5)
    .map(l => l.trim())
    .find(l => /^(AS|ASA|DA|ANS|BA|ENK|NUF|SA)$/.test(l));
  return suffix ? `${base} ${suffix}` : base;
}

/** One pay line: its text, and the amount columns at its end, left to right. */
interface PayLine {
  text: string;
  amounts: number[];
  /** Every way to read the first column with the text before it, the longest number first. */
  firsts: { text: string; n: number }[];
}

/** The ways to read the amount `raw` at `start` of a line as a column: whole, or without the thousands that are text. */
function columnReadings(body: string, start: number, raw: string): PayLine['firsts'] {
  const out: PayLine['firsts'] = [];
  const groups = raw.split(' ');
  for (let at = start; groups.length > 0; at += groups[0].length + 1, groups.shift()) {
    const n = amount(groups.join(' '));
    if (n != null && (at === 0 || body[at - 1] === ' ') && !/^0\d/.test(groups[0])) out.push({ text: body.slice(0, at).trim(), n });
  }
  return out;
}

/**
 * The pay lines between the «S Beskrivelse …» header and «Bruttolønn»:
 * «<S> <Beskrivelse> [Antall Sats] <Beløp> <Hittil i år>».
 *
 * Every column ends in «,dd», so only the start of the first one is open: a
 * number at the end of the text looks like its thousands («24/7 108,00»,
 * «Overtid 50 108,00»). A column starts after a space, which settles the first;
 * `firsts` holds the readings that are left. A percentage («133,33 %») is text.
 */
function payLines(lines: string[]): PayLine[] {
  const start = lines.findIndex(l => /^S Beskrivelse\b/.test(l));
  if (start === -1) return [];
  const out: PayLine[] = [];
  for (const line of lines.slice(start + 1)) {
    if (/^Bruttolønn\b/.test(line)) break;
    const head = /^\d+\s+/.exec(line);
    if (!head) continue;
    const body = line.slice(head[0].length);
    const all = [...body.matchAll(new RegExp(String.raw`${STRICT_AMOUNT}(?!\s*%)`, 'g'))]
      .map(m => ({ at: m.index, n: amount(m[0])!, readings: columnReadings(body, m.index, m[0]) }));
    // A number that cannot start a column is text («(10,00)»), when the columns are there without it.
    const columns = all.filter(t => t.readings.length > 0);
    const tokens = (columns.length >= 2 ? columns : all).slice(-4);
    if (tokens.length < 2) continue;
    const { at, n, readings } = tokens[0];
    const firsts = readings.length > 0 ? readings : [{ text: body.slice(0, at).trim(), n }];
    out.push({ text: firsts[0].text, amounts: [firsts[0].n, ...tokens.slice(1).map(t => t.n)], firsts });
  }
  return out;
}

/**
 * Bonus lines among the pay lines: «bonus», «provisjon» or «commission» in the
 * text. The period amount is the second amount from the end (the last is the
 * year to date).
 */
function parseBonuses(lines: PayLine[]): PayslipBonus[] {
  return lines
    .filter(l => isBonusLine(l.text))
    .map(l => ({ text: l.text, amount: l.amounts[l.amounts.length - 2] }));
}

/** Whether hours × rate gives the amount, with both printed to two decimals. */
const fits = (hours: number, rate: number, kr: number): boolean =>
  kr !== 0 && Math.abs(hours * rate - kr) <= (Math.abs(hours) + Math.abs(rate)) * 0.005 + 0.01;

/**
 * Overtime and on-call lines among the pay lines. The hours are read only when
 * hours × rate gives the amount. A quantity of 1 can also be a lump sum («1,00
 * 2 500,00 2 500,00»), so for work it counts as an hour only at a rate near
 * the slip's hourly pay. Otherwise the hours are null, for the user to fill in.
 */
function parseOvertime(lines: PayLine[], hourlyPay: number | null): PayslipOvertime[] {
  return lines.flatMap((l): PayslipOvertime[] => {
    const kr = l.amounts[l.amounts.length - 2];
    const rate = l.amounts[1];
    const read = l.amounts.length === 4 ? l.firsts.find(f => fits(f.n, rate, kr)) : undefined;
    const text = read?.text ?? l.text;
    const kind = overtimeKind(text);
    if (!kind || kr === 0) return [];
    const lumpSum = kind !== 'onCall' && read?.n === 1 && !(hourlyPay != null && rate <= hourlyPay * 3);
    return [{ text, kind, hours: read && read.n > 0 && !lumpSum ? read.n : null, amount: kr }];
  });
}

const isSupplement = (o: PayslipOvertime): boolean => o.kind === 'overtime' && /tillegg|supplement/i.test(o.text);

/**
 * A slip can split overtime into the base pay and a supplement for the same
 * hours. The supplement then gets 0 hours: when a base line has its hours, or
 * the base lines together have the hours of the supplements together.
 */
function countHoursOnce(lines: PayslipOvertime[]): PayslipOvertime[] {
  const base = lines.filter(o => o.kind !== 'onCall' && !isSupplement(o));
  const sum = (rows: PayslipOvertime[]) => rows.reduce((s, o) => s + (o.hours ?? 0), 0);
  const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
  const all = same(sum(base), sum(lines.filter(isSupplement)));
  return lines.map(o => (isSupplement(o) && o.hours != null && (all || base.some(b => b.hours != null && same(b.hours, o.hours!)))
    ? { ...o, hours: 0 } : o));
}

export function parseVismaPayslip(lines: string[]): ParsedPayslip | null {
  if (!looksLikeVisma(lines)) return null;

  const pay = payLines(lines);
  const bonuses = splitCorrections(parseBonuses(pay), 'bonus');
  const hourlyPay = amount(firstMatch(lines, new RegExp(String.raw`Timesats\s+(${AMOUNT})`)));
  const overtime = splitCorrections(parseOvertime(pay, hourlyPay), 'overtime');
  const num = new RegExp(String.raw`(\d+)`);

  return {
    provider: 'visma',
    period: firstMatch(lines, /Lønnskjøring\s+(\d{4}-\d{2})/),
    payDate: toIsoDate(firstMatch(lines, /Utbetalingsdato\s+(\d{2}\.\d{2}\.\d{4})/)),
    employer: parseEmployer(lines),
    jobStartMonth: toMonth(firstMatch(lines, /Startdato stilling\s+(\d{2}\.\d{2}\.\d{4})/)),
    annualSalary: amount(firstMatch(lines, new RegExp(String.raw`Årslønn\s+(${AMOUNT})`))),
    monthlySalary: amount(firstMatch(lines, new RegExp(String.raw`Månedslønn\s+(${AMOUNT})`))),
    taxPercent: (() => {
      const raw = firstMatch(lines, new RegExp(String.raw`Skatteprosent\s+${num.source}`));
      return raw == null ? null : parseInt(raw, 10);
    })(),
    positionPct: amount(firstMatch(lines, new RegExp(String.raw`Stillingsprosent\s+(${AMOUNT})`))),
    gross: amount(firstMatch(lines, new RegExp(String.raw`^Bruttolønn\s+(${AMOUNT})`))),
    net: amount(firstMatch(lines, new RegExp(String.raw`^Nettolønn\s+(${AMOUNT})`))),
    // Tax withheld prints as a negative deduction; store it positive.
    taxWithheld: (() => {
      const n = amount(firstMatch(lines, new RegExp(String.raw`^(?:Forskuddstrekk|Prosenttrekk)\s+(${AMOUNT})`)));
      return n == null ? null : Math.abs(n);
    })(),
    holidayPayThisYear: amount(firstMatch(lines, new RegExp(String.raw`Feriepenger årets\s+(${AMOUNT})`))),
    reimbursements: null,
    bonuses: bonuses.lines,
    overtime: countHoursOnce(overtime.lines),
    corrections: [...bonuses.corrections, ...overtime.corrections],
  };
}
