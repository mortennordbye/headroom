import { describe, it, expect } from 'vitest';
import { parsePayslipAmount } from './parsePayslipAmount';
import { parseVismaPayslip } from './parseVismaPayslip';
import { parseTripletexPayslip } from './parseTripletexPayslip';
import { parsePayslip } from './index';

// Text lines extracted from a real Visma payslip (payslip-3.pdf) via pdfjs,
// grouped top-to-bottom / left-to-right. The PDF itself is never stored — this
// fixture is the parser's contract.
const VISMA_LINES: string[] = [
  'Eksempel Digital Norway',
  'Lønnsslipp',
  'AS',
  'Org.nr. 999999999',
  'Lønnskjøring 2026-06',
  'Kongens gate 1, 0153 OSLO',
  'Månedslønn',
  'Utbetalingsdato 19.06.2026',
  'Fødselsdato 01.01.1990',
  'Fødselsnummer 01019012345',
  'Ola Nordmann',
  'Ansattnummer 1',
  'Storgata 10',
  '0155 Oslo',
  'Startdato stilling 16.08.2021 Skatteprosent 21 Årslønn 740 000,00',
  'Stillingsprosent 100,00 Månedslønn 61 666,67',
  'Timesats 379,49',
  'Overtidssats 379,49',
  'S Beskrivelse Antall Sats Beløp Hittil i år',
  '1 Fastlønn 61 666,67 61 666,67 370 000,02',
  '1 On-Call support 24/7 108,00 75,90 8 196,98 54 874,24',
  '1 On-Call support 24/7 Public Holiday 24,00 151,80 3 643,10 3 643,10',
  '1 On-Call service 8,50 145,00 1 232,50 70 615,00',
  '1 Feriepenger, fjoråret 37 353,45 37 353,45',
  '1 Trekk i lønn for ferie -36 994,31 -36 994,31',
  '1 Kollektive forsikringer 803,92 4 823,52',
  'Bruttolønn 75 902,31',
  'Prosenttrekk -8 095,00 -42 472,00',
  'Nettolønn 67 003,39',
  'Andre trekk Bankkonto Beløp',
  '0,00',
  'Netto til utbetaling Bankkonto Beløp',
  'Ola Nordmann 12345678903 67 003,39',
  '67 003,39',
  'Beskrivelse Totalt for Akkumulert totalt Beskrivelse Totalt for Akkumulert totalt',
  'perioden perioden',
  'Bruttolønn 75 902,31 522 530,55 Feriepengegrunnlag 37 744,94 480 353,58',
  'Forskuddstrekk -8 095,00 -140 572,00 Feriepenger årets 4 529,39 57 642,43',
  'Balanse negativ lønn 0,00 0,00 Feriepenger, fjoråret -37 353,45 0,00',
  'Fagforeningstrekk 0,00 0,00 Grunnlag tabelltrekk 38 548,86 485 177,10',
  'Grunnlag prosenttrekk 0,00 0,00',
  'Copyright © Visma',
  'Side:1/1',
];

// Line layout of a Tripletex payslip as extractPdfText emits it. Every name,
// number and amount is invented; only the structure mirrors a real payslip.
// The first line joins the employee (left column) and employer (right column);
// the tax-base description wraps onto the line after "Skattetrekk".
const TRIPLETEX_LINES: string[] = [
  'Kari Nordmann EKSEMPEL KONSULT AS',
  'Storgata 10 NO 999 999 999 MVA',
  'Kongens gate 1, 0153 OSLO',
  '0155 Oslo',
  'E-post: lonn@eksempel.no',
  'Lønnsslipp for Utbetalingsdato Til utbetaling',
  'Mars 2026 20.03.2026 43 812,40',
  'Lønnsbilag: 3-2026',
  'Fødselsnummer: 01019012345',
  'Lønnsart Beskrivelse Antall Sats Grunnlag Beløp',
  'Fastlønn Mars 2026 Prosent 62 500,00',
  'Bonus Kvartalsbonus Prosent 5 000,00',
  'Skattetrekk Grunnlag prosenttrekk (38,0%): -25 650,00',
  '67 500,00.',
  'Ansattutlegg nummer 12-2026, Kari Nordmann',
  'Gjeld til ansatte Private utlegg 812,40',
  'Ansattutlegg nummer 13-2026, Kari Nordmann',
  'Gjeld til ansatte Private utlegg 1 150,00',
  'Sum (utbetales til konto 1234.56.78903) 43 812,40',
  'Totalt i 2026',
  'Beskrivelse Beløp',
  'Gjeld til ansatte 3 924,80',
  'Fastlønn 187 500,00',
  'Bonus 5 000,00',
  'Grunnlag skatt 192 500,00',
  'Skattetrekk -73 150,00',
  'Grunnlag feriepenger 192 500,00',
  'Feriepenger til gode - opptjent i 2026 23 100,00',
];

describe('parsePayslipAmount', () => {
  it('parses space-grouped thousands with comma decimal', () => {
    expect(parsePayslipAmount('740 000,00')).toBe(740000);
    expect(parsePayslipAmount('61 666,67')).toBeCloseTo(61666.67, 2);
    expect(parsePayslipAmount('0,00')).toBe(0);
  });

  it('parses non-breaking and thin spaces as separators', () => {
    expect(parsePayslipAmount('740 000,00')).toBe(740000);
    expect(parsePayslipAmount('8 196,98')).toBeCloseTo(8196.98, 2);
  });

  it('keeps the leading minus for deductions', () => {
    expect(parsePayslipAmount('-8 095,00')).toBe(-8095);
    expect(parsePayslipAmount('-36 994,31')).toBeCloseTo(-36994.31, 2);
  });

  it('returns NaN for non-amounts', () => {
    expect(parsePayslipAmount('')).toBeNaN();
    expect(parsePayslipAmount('abc')).toBeNaN();
    expect(parsePayslipAmount('12,3,4')).toBeNaN();
  });
});

describe('parseVismaPayslip', () => {
  const p = parseVismaPayslip(VISMA_LINES)!;

  it('recognises the payslip and reports the provider', () => {
    expect(p).not.toBeNull();
    expect(p.provider).toBe('visma');
  });

  it('extracts the period and payment date', () => {
    expect(p.period).toBe('2026-06');
    expect(p.payDate).toBe('2026-06-19');
  });

  it('reconstructs the employer name across the wrapped header', () => {
    expect(p.employer).toBe('Eksempel Digital Norway AS');
  });

  it('extracts the annual salary — the value v1 imports', () => {
    expect(p.annualSalary).toBe(740000);
  });

  it('extracts the monthly salary, not the standalone header token', () => {
    expect(p.monthlySalary).toBeCloseTo(61666.67, 2);
  });

  it('extracts tax percent and position percent', () => {
    expect(p.taxPercent).toBe(21);
    expect(p.positionPct).toBe(100);
  });

  it('extracts the job start month', () => {
    expect(p.jobStartMonth).toBe('2021-08');
  });

  it('extracts gross and net for the period', () => {
    expect(p.gross).toBeCloseTo(75902.31, 2);
    expect(p.net).toBeCloseTo(67003.39, 2);
  });

  it('stores tax withheld as a positive number', () => {
    expect(p.taxWithheld).toBeCloseTo(8095, 2);
  });

  it('extracts holiday pay accrued this year', () => {
    expect(p.holidayPayThisYear).toBeCloseTo(4529.39, 2);
  });

  it('does not read reimbursement lines', () => {
    expect(p.reimbursements).toBeNull();
  });

  it('reads no bonus from a slip without bonus lines', () => {
    expect(p.bonuses).toEqual([]);
  });

  it('reads a bonus pay line with its period amount, not the year to date', () => {
    const at = VISMA_LINES.indexOf('Bruttolønn 75 902,31');
    const lines = [...VISMA_LINES.slice(0, at), '1 Sertifiseringsbonus 8 000,00 8 000,00', '1 Bonus 1,00 2 500,00 2 500,00 12 500,00', ...VISMA_LINES.slice(at)];
    expect(parseVismaPayslip(lines)!.bonuses).toEqual([
      { text: 'Sertifiseringsbonus', amount: 8000 },
      { text: 'Bonus', amount: 2500 },
    ]);
  });

  it('reads a commission line, not the holiday pay on it', () => {
    const at = VISMA_LINES.indexOf('Bruttolønn 75 902,31');
    const lines = [...VISMA_LINES.slice(0, at), '1 Provisjon 12 500,00 40 000,00', '1 Feriepenger av provisjon 1 500,00 4 800,00', ...VISMA_LINES.slice(at)];
    expect(parseVismaPayslip(lines)!.bonuses).toEqual([{ text: 'Provisjon', amount: 12500 }]);
  });

  it('skips a bonus line with one amount, a negative one, and holiday pay on a bonus', () => {
    const at = VISMA_LINES.indexOf('Bruttolønn 75 902,31');
    const lines = [...VISMA_LINES.slice(0, at), '1 Bonus 8 000,00', '1 Bonus korreksjon -500,00 7 500,00', '1 Feriepenger av bonus 960,00 960,00', ...VISMA_LINES.slice(at)];
    expect(parseVismaPayslip(lines)!.bonuses).toEqual([]);
  });

  it('reads the on-call lines with hours, and no number of the text in them («24/7 108,00»)', () => {
    expect(p.overtime).toEqual([
      { text: 'On-Call support 24/7', kind: 'onCall', hours: 108, amount: 8196.98 },
      { text: 'On-Call support 24/7 Public Holiday', kind: 'onCall', hours: 24, amount: 3643.1 },
      { text: 'On-Call service', kind: 'callOut', hours: 8.5, amount: 1232.5 },
    ]);
  });

  // The fixture with only these pay lines.
  const withPay = (...pay: string[]) => {
    const start = VISMA_LINES.findIndex(l => l.startsWith('S Beskrivelse'));
    return parseVismaPayslip([...VISMA_LINES.slice(0, start + 1), ...pay, ...VISMA_LINES.slice(VISMA_LINES.indexOf('Bruttolønn 75 902,31'))])!;
  };
  const overtimeOf = (...pay: string[]) => withPay(...pay).overtime.map(o => [o.text, o.hours, o.amount]);

  it('reads overtime with a percentage in the text, by hours x rate', () => {
    expect(overtimeOf(
      '1 Overtid 50 % 4,00 569,24 2 276,96 9 000,00',
      '1 Overtid 50 108,00 100,00 10 800,00 20 000,00',
      '1 Overtid 133,33 % 2,00 885,46 1 770,92 1 770,92',
      '1 Overtid 1 100,00 100,00 110 000,00 110 000,00',
    )).toEqual([
      ['Overtid 50 %', 4, 2276.96],
      ['Overtid 50', 108, 10800],
      ['Overtid 133,33 %', 2, 1770.92],
      ['Overtid', 1100, 110000],
    ]);
  });

  it('leaves the hours empty when they are missing or do not fit', () => {
    expect(overtimeOf(
      '1 Overtid 2 500,00 12 500,00',
      '1 Overtid 4,00 500,00 3 000,00 9 000,00',
      '1 Overtid 500,00 3 000,00 9 000,00',
    )).toEqual([['Overtid', null, 2500], ['Overtid', null, 3000], ['Overtid', null, 3000]]);
  });

  it('reads a quantity of 1 as an hour only at an hourly rate', () => {
    expect(overtimeOf('1 Overtid 1,00 569,24 569,24 569,24', '1 Overtid 1,00 2 500,00 2 500,00 2 500,00'))
      .toEqual([['Overtid', 1, 569.24], ['Overtid', null, 2500]]);
    expect(overtimeOf('1 Vakttillegg uke 1,00 2 500,00 2 500,00 2 500,00')).toEqual([['Vakttillegg uke', 1, 2500]]);
  });

  it('reads no overtime from corrections, empty lines and other pay', () => {
    expect(overtimeOf(
      '1 Overtid korreksjon -2,00 569,24 -1 138,48 500,00',
      '1 Overtid korreksjon -1 138,48 500,00',
      '1 Overtid 0,00 569,24 0,00 500,00',
      '1 Overtid 500,00',
      '1 Feriepenger av overtid 120,00 120,00',
      '1 Trekk overtid 100,00 100,00',
      '1 Avspasering overtid 4,00 100,00 400,00 400,00',
      '1 Overtidsmat 1,00 105,00 105,00 105,00',
      '1 Fast vakttillegg 2 000,00 12 000,00',
      '1 Fastlønn 61 666,67 61 666,67 370 000,02',
      '1 Vaktmestertjenester 2,00 100,00 200,00 200,00',
      '1 Overtidsbonus 2 000,00 2 000,00',
    )).toEqual([]);
  });

  it('cancels a correction against the line it takes back, and tells the ones left', () => {
    const back = withPay('1 Overtid 4,00 450,00 1 800,00 3 150,00', '1 Overtid -4,00 450,00 -1 800,00 3 150,00', '1 Overtid 3,00 450,00 1 350,00 3 150,00');
    expect(back.overtime.map(o => [o.hours, o.amount])).toEqual([[3, 1350]]);
    expect(back.corrections).toEqual([]);
    const left = withPay('1 Overtid 4,00 450,00 1 800,00 1 300,00', '1 Overtid korreksjon -500,00 1 300,00', '1 Bonus 900,00 900,00', '1 Bonus -900,00 0,00', '1 Bonus korreksjon -200,00 0,00');
    expect(left.overtime.map(o => o.amount)).toEqual([1800]);
    expect(left.bonuses).toEqual([]);
    expect(left.corrections).toEqual([
      { text: 'Bonus korreksjon', amount: -200, of: 'bonus' }, { text: 'Overtid korreksjon', amount: -500, of: 'overtime' },
    ]);
  });

  it('counts the hours of a split overtime line once', () => {
    const hours = (...pay: string[]) => withPay(...pay).overtime.map(o => [o.hours, o.amount]);
    expect(hours('1 Overtid 4,00 300,00 1 200,00 1 200,00', '1 Overtidstillegg 50 % 4,00 150,00 600,00 600,00')).toEqual([[4, 1200], [0, 600]]);
    expect(hours('1 Overtid 4,00 300,00 1 200,00 1 200,00', '1 Overtidstillegg 50 % 3,00 150,00 450,00 450,00', '1 Overtidstillegg 100 % 1,00 300,00 300,00 300,00'))
      .toEqual([[4, 1200], [0, 450], [0, 300]]);
    expect(hours('1 Overtidstillegg 50 % 4,00 150,00 600,00 600,00')).toEqual([[4, 600]]);
  });

  it('reads a bonus with a number in brackets in the text, or an amount right after it', () => {
    expect(withPay('1 Bonus (10,00) 5 000,00 5 000,00').bonuses).toEqual([{ text: 'Bonus (10,00)', amount: 5000 }]);
    expect(withPay('1 Bonus:5 000,00 5 000,00').bonuses).toEqual([{ text: 'Bonus:', amount: 5000 }]);
  });

  it('keeps a number glued to the text out of a bonus amount', () => {
    expect(withPay('1 Bonus Q4 500,00 1 500,00').bonuses).toEqual([{ text: 'Bonus Q4', amount: 500 }]);
  });

  it('returns null for non-Visma text', () => {
    expect(parseVismaPayslip(['Some random PDF', 'Invoice #42', 'Total 100,00'])).toBeNull();
  });
});

describe('parseTripletexPayslip', () => {
  const p = parseTripletexPayslip(TRIPLETEX_LINES)!;

  it('recognises the payslip and reports the provider', () => {
    expect(p).not.toBeNull();
    expect(p.provider).toBe('tripletex');
  });

  it('reads the period and payment date from the header row', () => {
    expect(p.period).toBe('2026-03');
    expect(p.payDate).toBe('2026-03-20');
  });

  it('takes the employer from the right-hand column of the first line', () => {
    expect(p.employer).toBe('EKSEMPEL KONSULT AS');
  });

  it('uses the amount paid out as net, reimbursements included', () => {
    expect(p.net).toBeCloseTo(43812.4, 2);
  });

  it('reads the period figures, not the year-to-date totals', () => {
    expect(p.monthlySalary).toBe(62500);
    expect(p.taxWithheld).toBe(25650);
    expect(p.gross).toBe(67500);
  });

  it('reads the withholding percentage', () => {
    expect(p.taxPercent).toBe(38);
  });

  it('leaves fields the payslip does not print as null', () => {
    expect(p.annualSalary).toBeNull();
    expect(p.positionPct).toBeNull();
    expect(p.jobStartMonth).toBeNull();
  });

  it("derives the period's holiday pay from the year's accrual rate", () => {
    // 23 100 / 192 500 = 12 %, applied to the period's 67 500.
    expect(p.holidayPayThisYear).toBe(8100);
  });

  it("ignores holiday pay carried over from an earlier year", () => {
    const lines = [...TRIPLETEX_LINES, 'Feriepenger til gode - opptjent i 2025 90 000,00'];
    expect(parseTripletexPayslip(lines)!.holidayPayThisYear).toBe(8100);
  });

  it('leaves holiday pay empty without a year-to-date holiday base', () => {
    const lines = TRIPLETEX_LINES.filter(l => !l.startsWith('Grunnlag feriepenger'));
    expect(parseTripletexPayslip(lines)!.holidayPayThisYear).toBeNull();
  });

  it('reads the tax base when the description does not wrap', () => {
    const lines = TRIPLETEX_LINES.flatMap(l =>
      l === '67 500,00.' ? [] :
      l.startsWith('Skattetrekk Grunnlag') ? ['Skattetrekk Grunnlag prosenttrekk (38,0%): 67 500,00. -25 650,00'] :
      [l]);
    const q = parseTripletexPayslip(lines)!;
    expect(q.gross).toBe(67500);
    expect(q.taxWithheld).toBe(25650);
  });

  it('falls back to the whole first line when no employer name is found', () => {
    const lines = ['Kari Nordmann Eksempel Konsult', ...TRIPLETEX_LINES.slice(1)];
    expect(parseTripletexPayslip(lines)!.employer).toBe('Kari Nordmann Eksempel Konsult');
  });

  it('reads each expense reimbursement line of the period', () => {
    expect(p.reimbursements).toEqual([
      { ref: '12-2026', amount: 812.4 },
      { ref: '13-2026', amount: 1150 },
    ]);
  });

  it('does not read the year-to-date «Gjeld til ansatte» total as a reimbursement', () => {
    const lines = TRIPLETEX_LINES.filter(l => !l.startsWith('Ansattutlegg') && !l.includes('Private utlegg'));
    expect(parseTripletexPayslip(lines)!.reimbursements).toEqual([]);
  });

  // The fixture with the two claims' lines swapped for `claims`.
  const withClaims = (claims: string[]) => {
    const start = TRIPLETEX_LINES.findIndex(l => l.startsWith('Ansattutlegg'));
    const sum = TRIPLETEX_LINES.findIndex(l => l.startsWith('Sum (utbetales'));
    return [...TRIPLETEX_LINES.slice(0, start), ...claims, ...TRIPLETEX_LINES.slice(sum)];
  };
  const BOTH = [{ ref: '12-2026', amount: 812.4 }, { ref: '13-2026', amount: 1150 }];

  it('reads a claim whose name wraps onto its own line', () => {
    const lines = withClaims([
      'Ansattutlegg nummer 12-2026, Kari', 'Nordmann', 'Gjeld til ansatte Private utlegg 812,40',
      'Ansattutlegg nummer 13-2026, Kari Nordmann', 'Gjeld til ansatte Private utlegg 1 150,00',
    ]);
    expect(parseTripletexPayslip(lines)!.reimbursements).toEqual(BOTH);
  });

  it('reads an amount on its own line after «Gjeld til ansatte»', () => {
    const lines = withClaims([
      'Ansattutlegg nummer 12-2026, Kari Nordmann', 'Gjeld til ansatte Private utlegg', '812,40',
      'Ansattutlegg nummer 13-2026, Kari Nordmann', 'Gjeld til ansatte Private utlegg 1 150,00',
    ]);
    expect(parseTripletexPayslip(lines)!.reimbursements).toEqual(BOTH);
  });

  it('reads an amount printed on the claim line', () => {
    const lines = withClaims([
      'Ansattutlegg nummer 12-2026, Kari Nordmann 812,40', 'Gjeld til ansatte Private utlegg',
      'Ansattutlegg nummer 13-2026, Kari Nordmann', 'Gjeld til ansatte Private utlegg 1 150,00',
    ]);
    expect(parseTripletexPayslip(lines)!.reimbursements).toEqual(BOTH);
  });

  it('gives up (null) on a claim with no «Gjeld til ansatte» line', () => {
    const lines = TRIPLETEX_LINES.filter(l => l !== 'Gjeld til ansatte Private utlegg 812,40');
    expect(parseTripletexPayslip(lines)!.reimbursements).toBeNull();
  });

  it('gives up (null) on two «Gjeld til ansatte» lines in one claim', () => {
    const lines = withClaims([
      'Ansattutlegg nummer 12-2026, Kari Nordmann',
      'Gjeld til ansatte Private utlegg 400,00', 'Gjeld til ansatte Private utlegg 412,40',
    ]);
    expect(parseTripletexPayslip(lines)!.reimbursements).toBeNull();
  });

  it('gives up (null) on a «Gjeld til ansatte» line outside a claim, or a claim with no amount', () => {
    const outside = withClaims(['Gjeld til ansatte Private utlegg 812,40']);
    expect(parseTripletexPayslip(outside)!.reimbursements).toBeNull();
    const noAmount = withClaims(['Ansattutlegg nummer 12-2026, Kari Nordmann', 'Gjeld til ansatte Private utlegg']);
    expect(parseTripletexPayslip(noAmount)!.reimbursements).toBeNull();
  });

  it('reads no overtime lines', () => {
    expect(p.overtime).toEqual([]);
  });

  it('does not read a tax line that names a bonus as a correction', () => {
    const at = TRIPLETEX_LINES.findIndex(l => l.startsWith('Skattetrekk'));
    const q = parseTripletexPayslip([...TRIPLETEX_LINES.slice(0, at), 'Skattetrekk Bonus -1 900,00', 'Forskuddstrekk bonus -100,00', ...TRIPLETEX_LINES.slice(at)])!;
    expect(q.corrections).toEqual([]);
    expect(q.bonuses).toEqual([{ text: 'Kvartalsbonus', amount: 5000 }]);
  });

  it('cancels a bonus correction, and tells one that is left', () => {
    const at = TRIPLETEX_LINES.findIndex(l => l.startsWith('Skattetrekk'));
    const withLine = (line: string) => parseTripletexPayslip([...TRIPLETEX_LINES.slice(0, at), line, ...TRIPLETEX_LINES.slice(at)])!;
    expect(withLine('Bonus Kvartalsbonus Prosent -5 000,00')).toMatchObject({ bonuses: [], corrections: [] });
    expect(withLine('Bonus Korreksjon Prosent -400,00')).toMatchObject({
      bonuses: [{ text: 'Kvartalsbonus', amount: 5000 }], corrections: [{ text: 'Korreksjon', amount: -400, of: 'bonus' }],
    });
  });

  it('reads the bonus line of the period, without the year total', () => {
    expect(p.bonuses).toEqual([{ text: 'Kvartalsbonus', amount: 5000 }]);
  });

  it('reads a commission line', () => {
    const at = TRIPLETEX_LINES.indexOf('Bonus Kvartalsbonus Prosent 5 000,00');
    const lines = [...TRIPLETEX_LINES.slice(0, at), 'Provisjon 12 500,00', ...TRIPLETEX_LINES.slice(at + 1)];
    expect(parseTripletexPayslip(lines)!.bonuses).toEqual([{ text: 'Provisjon', amount: 12500 }]);
  });

  it('keeps a bare «Bonus» line and reads each bonus line', () => {
    const at = TRIPLETEX_LINES.indexOf('Bonus Kvartalsbonus Prosent 5 000,00');
    const lines = [...TRIPLETEX_LINES.slice(0, at), 'Bonus 2 000,00', 'Sertifiseringsbonus Sertifisering AWS 8 000,00', ...TRIPLETEX_LINES.slice(at + 1)];
    expect(parseTripletexPayslip(lines)!.bonuses).toEqual([
      { text: 'Bonus', amount: 2000 },
      { text: 'Sertifiseringsbonus Sertifisering AWS', amount: 8000 },
    ]);
  });

  it('reads no bonus from a slip without bonus lines', () => {
    expect(parseTripletexPayslip(TRIPLETEX_LINES.filter((l) => !l.startsWith('Bonus Kvartalsbonus')))!.bonuses).toEqual([]);
  });

  it('does not claim a Visma payslip, and Visma does not claim it', () => {
    expect(parseTripletexPayslip(VISMA_LINES)).toBeNull();
    expect(parseVismaPayslip(TRIPLETEX_LINES)).toBeNull();
  });
});

describe('parsePayslip (registry)', () => {
  it('routes a Visma payslip to the Visma parser', () => {
    const p = parsePayslip(VISMA_LINES);
    expect(p?.provider).toBe('visma');
    expect(p?.annualSalary).toBe(740000);
  });

  it('routes a Tripletex payslip to the Tripletex parser', () => {
    expect(parsePayslip(TRIPLETEX_LINES)?.provider).toBe('tripletex');
    expect(parsePayslip(TRIPLETEX_LINES, 'visma')).toBeNull();
  });

  it('returns null when no parser recognises the text', () => {
    expect(parsePayslip(['not', 'a', 'payslip'])).toBeNull();
  });

  it('honours an explicit provider id', () => {
    expect(parsePayslip(VISMA_LINES, 'visma')?.annualSalary).toBe(740000);
    // A provider that doesn't exist / doesn't match yields null.
    expect(parsePayslip(VISMA_LINES, 'nonexistent')).toBeNull();
  });
});
