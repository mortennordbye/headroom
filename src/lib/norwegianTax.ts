/**
 * Approximate Norwegian wage tax (lønnsinntekt).
 *
 * Components:
 *   - Skatt på alminnelig inntekt (22%) on income after minstefradrag og personfradrag
 *   - Trinnskatt (progressive bracket tax) on gross
 *   - Trygdeavgift on gross above the lower threshold
 *
 * Brackets and deductions are estimates rounded to public figures. Real tax
 * depends on residence, marital status, deductions etc. — this is a
 * "good-enough" estimate for take-home calculations, not a tax return.
 *
 * All year-specific constants live in the `TAX_PARAMS` table below so a new tax
 * year is a single-place update and staleness is visible. `taxYearNow()` selects
 * the active set from the clock on each call, and is used for display in the UI.
 */

export interface TaxParams {
  skattAlminneligRate: number;
  trygdeavgiftRate: number;
  trygdeavgiftLowerLimit: number;
  minstefradragRate: number;
  minstefradragMax: number;
  personfradrag: number;
  /** Trinnskatt brackets (NOK lower bound, rate). */
  trinnskatt: Array<{ from: number; rate: number }>;
  /**
   * Upward adjustment factor (oppjusteringsfaktor) for dividends paid to a
   * person: the dividend is multiplied by it and taxed at the corporate rate,
   * `corporateTaxPct(year)` (`CORPORATE_TAX_PCT` in norwegianCalendar.ts).
   * Source: Skatteetaten, faktor for oppjustering av gevinst/tap eller utbytte
   * på aksjer
   * (https://www.skatteetaten.no/en/rates/factor-for-upward-adjustment-of-gainloss-or-dividend-on-shares/).
   */
  dividendUpwardFactor: number;
}

export const TAX_PARAMS: Record<number, TaxParams> = {
  2025: {
    skattAlminneligRate: 0.22,
    trygdeavgiftRate: 0.077,
    trygdeavgiftLowerLimit: 99_650,
    minstefradragRate: 0.46,
    minstefradragMax: 92_000,
    personfradrag: 108_550,
    trinnskatt: [
      { from: 0,          rate: 0      },
      { from: 217_400,    rate: 0.017  },
      { from: 306_050,    rate: 0.040  },
      { from: 697_150,    rate: 0.137  },
      { from: 942_400,    rate: 0.167  },
      { from: 1_410_750,  rate: 0.177  },
    ],
    dividendUpwardFactor: 1.72,
  },
  // Skatteetaten, Forskuddsutskrivingen 2026 (final adopted figures).
  2026: {
    skattAlminneligRate: 0.22,
    trygdeavgiftRate: 0.076,
    trygdeavgiftLowerLimit: 99_650,
    minstefradragRate: 0.46,
    minstefradragMax: 95_700,
    personfradrag: 114_540,
    trinnskatt: [
      { from: 0,          rate: 0      },
      { from: 226_100,    rate: 0.017  },
      { from: 318_300,    rate: 0.040  },
      { from: 725_050,    rate: 0.137  },
      { from: 980_100,    rate: 0.168  },
      { from: 1_467_200,  rate: 0.178  },
    ],
    dividendUpwardFactor: 1.72,
  },
  // Adopted by Stortinget 14 December 2026: Stortingets skattevedtak 2027
  // (https://lovdata.no/dokument/STV/forskrift/2026-12-14-2922) and, for the
  // trygdeavgift rates, https://lovdata.no/dokument/STV/forskrift/2026-12-14-2923.
  // Set in law, not in the vote: the trygdeavgift lower limit (folketrygdloven
  // § 23-3), the minstefradrag rate (skatteloven § 6-32) and the dividend factor
  // (§ 10-11).
  // The wage figures match Skatteetaten's 2027 trekkrutine (TREKK_PARAMS[2027]
  // in forskuddstrekk.ts).
  2027: {
    skattAlminneligRate: 0.22,
    trygdeavgiftRate: 0.075,
    trygdeavgiftLowerLimit: 99_650,
    minstefradragRate: 0.46,
    minstefradragMax: 99_550,
    personfradrag: 121_155,
    trinnskatt: [
      { from: 0,          rate: 0      },
      { from: 235_150,    rate: 0.017  },
      { from: 331_050,    rate: 0.040  },
      { from: 754_050,    rate: 0.137  },
      { from: 1_019_300,  rate: 0.169  },
      { from: 1_525_900,  rate: 0.179  },
    ],
    dividendUpwardFactor: 1.72,
  },
};

/** The newest year at or before `year` that has an entry in `table`, else the oldest. */
export function knownYear(table: Record<number, unknown>, year: number): number {
  const years = Object.keys(table).map(Number).sort((a, b) => a - b);
  const past = years.filter((y) => y <= year);
  return past.length > 0 ? past[past.length - 1] : years[0];
}

/**
 * Active tax year: the newest `TAX_PARAMS` year that has started. Read from the
 * clock on each call, so a tab or a server that runs over New Year moves to the
 * new year's figures, and a missed update falls back to the latest known year.
 */
export function taxYearNow(): number {
  return knownYear(TAX_PARAMS, new Date().getFullYear());
}

const taxParams = (year: number): TaxParams => TAX_PARAMS[knownYear(TAX_PARAMS, year)];

/**
 * The most an IPS contribution lowers alminnelig inntekt by, per income year.
 * Raised from 15 000 to 25 000 kr from income year 2026 (regjeringen.no,
 * "Endringer i lover og regler fra 1. januar 2026"; "Skattesatser 2027" lists
 * 25 000 for 2026 and 2027).
 */
export const IPS_MAX_DEDUCTION: Record<number, number> = {
  2025: 15_000,
  2026: 25_000,
};

/** The IPS deduction cap for an income year: the newest known year at or before it. */
export function ipsMaxDeduction(year: number = taxYearNow()): number {
  return IPS_MAX_DEDUCTION[knownYear(IPS_MAX_DEDUCTION, year)];
}

/**
 * The amounts in skatteloven § 7-2 for a home the owner uses, per income year.
 * Checked for 2026 (Skatte-ABC 2025/2026 B-17-4.3, B-17-4.5 and B-17-5.4) and 2027
 * (Lovvedtak 20 (2026-2027) of 14 December 2026 does not change § 7-2).
 */
export interface LettingTaxParams {
  /** First paragraph letter b: rent for all or most of the home, tax-free up to this. */
  ownHomeLimit: number;
  /** Second paragraph: rent from short lets and from a holiday home, tax-free up to this. */
  flatRateFree: number;
  /** Second paragraph: the taxable part of the rent above `flatRateFree`. */
  flatRateShare: number;
}

export const LETTING_TAX_PARAMS: Record<number, LettingTaxParams> = {
  // 15 000 kr from income year 2025 (lov 20 December 2024 no. 86).
  2025: { ownHomeLimit: 20_000, flatRateFree: 15_000, flatRateShare: 0.85 },
};

/** The § 7-2 amounts for an income year: the newest known year at or before it. */
export function lettingTaxParams(year: number = taxYearNow()): LettingTaxParams {
  return LETTING_TAX_PARAMS[knownYear(LETTING_TAX_PARAMS, year)];
}

// Mortgage-interest tax deduction (rentefradrag) rate. This is not a per-loan
// choice — interest lowers alminnelig inntekt, taxed back at the flat 22% rate —
// so it is the single source of truth for the Bolig page's "skattefradrag" line
// (previously an editable copy duplicated on both the loan and homeowner forms).
export function rentefradragRatePct(year: number = taxYearNow()): number {
  return taxParams(year).skattAlminneligRate * 100;
}

// In the opptrapping band just above the lower limit, trygdeavgift is capped at
// 25% of income exceeding the limit — a statutory rate that phases the avgift in
// smoothly instead of it jumping to the full rate at the threshold.
const TRYGDE_OPPTRAPPING_RATE = 0.25;

function trinnskatt(gross: number, brackets: TaxParams['trinnskatt']): number {
  let tax = 0;
  for (let i = 0; i < brackets.length; i++) {
    const lower = brackets[i].from;
    const upper = i + 1 < brackets.length ? brackets[i + 1].from : Infinity;
    if (gross <= lower) break;
    const inBracket = Math.min(gross, upper) - lower;
    tax += inBracket * brackets[i].rate;
  }
  return tax;
}

export interface NorwegianTaxBreakdown {
  gross: number;
  inntektsskatt: number;   // skatt på alminnelig inntekt
  trinnskatt: number;
  trygdeavgift: number;
  totalTax: number;
  netAnnual: number;
  netMonthly: number;
  effectiveRatePct: number;
}

export type Region = 'no' | 'generic';

/**
 * Region-aware tax calculation. For 'no' uses the Norwegian model above.
 * For 'generic' applies a flat effective rate the user sets in Settings.
 * Returned breakdown still uses the Norwegian field names so call sites stay
 * uniform; in 'generic' mode only `totalTax`, `netAnnual`, `netMonthly`,
 * `effectiveRatePct`, and `gross` are meaningful.
 */
export function calcTaxByRegion(
  grossAnnual: number,
  region: Region,
  customRatePct: number,
  ipsContribution: number = 0,
  interestDeduction: number = 0,
  bsuTaxCredit: number = 0,
  /** The tax year; pass the year of the month being computed. */
  year: number = taxYearNow(),
): NorwegianTaxBreakdown {
  if (region === 'no') return calcNorwegianTax(grossAnnual, ipsContribution, year, interestDeduction, bsuTaxCredit);
  const gross = Math.max(0, grossAnnual);
  const rate = Math.min(100, Math.max(0, customRatePct)) / 100;
  // Approximate: IPS + interest deductions also lower taxable income in generic mode at the flat rate.
  const ipsDeduction = Math.min(Math.max(0, ipsContribution), ipsMaxDeduction(year));
  const interest = Math.max(0, interestDeduction);
  const taxable = Math.max(0, gross - ipsDeduction - interest);
  const rawTax = taxable * rate;
  // BSU credit applies in generic mode too, non-refundable against the flat tax.
  const totalTax = rawTax - Math.min(Math.max(0, bsuTaxCredit), rawTax);
  const netAnnual = gross - totalTax - ipsDeduction;
  return {
    gross,
    inntektsskatt: 0,
    trinnskatt: 0,
    trygdeavgift: 0,
    totalTax,
    netAnnual,
    netMonthly: netAnnual / 12,
    effectiveRatePct: gross > 0 ? (totalTax / gross) * 100 : 0,
  };
}

/**
 * Marginal tax rate on the next krone of wage income, as a percent. Computed as
 * a finite difference of `totalTax` so it captures every moving part at once:
 * the trinnskatt bracket you're in, the 22% on alminnelig inntekt (net of the
 * minstefradrag phase-in at low income), and trygdeavgift (incl. its opptrapping
 * band). Norwegian model only — in generic mode the marginal rate equals the
 * flat effective rate, so this isn't needed there.
 */
export function calcMarginalTaxRate(
  grossAnnual: number,
  ipsContribution: number = 0,
  year: number = taxYearNow(),
  interestDeduction: number = 0,
): number {
  const gross = Math.max(0, grossAnnual);
  const delta = 1000;
  const base = calcNorwegianTax(gross, ipsContribution, year, interestDeduction).totalTax;
  const bumped = calcNorwegianTax(gross + delta, ipsContribution, year, interestDeduction).totalTax;
  return ((bumped - base) / delta) * 100;
}

export function calcNorwegianTax(
  grossAnnual: number,
  ipsContribution: number = 0,
  year: number = taxYearNow(),
  interestDeduction: number = 0,
  bsuTaxCredit: number = 0,
): NorwegianTaxBreakdown {
  const P = taxParams(year);
  const gross = Math.max(0, grossAnnual);
  const ipsDeduction = Math.min(Math.max(0, ipsContribution), ipsMaxDeduction(year));
  // Mortgage/loan interest (rentefradrag) reduces alminnelig inntekt, taxed back
  // at the 22% rate. Uncapped, unlike the IPS deduction.
  const interest = Math.max(0, interestDeduction);

  const minstefradrag = Math.min(gross * P.minstefradragRate, P.minstefradragMax);
  const alminneligInntekt = Math.max(0, gross - minstefradrag - ipsDeduction - interest);
  const skattegrunnlag = Math.max(0, alminneligInntekt - P.personfradrag);
  const inntektsskatt = skattegrunnlag * P.skattAlminneligRate;

  const trinn = trinnskatt(gross, P.trinnskatt);

  const trygde = gross > P.trygdeavgiftLowerLimit
    ? Math.min(
        gross * P.trygdeavgiftRate,
        TRYGDE_OPPTRAPPING_RATE * (gross - P.trygdeavgiftLowerLimit),
      )
    : 0;

  // BSU credit is a non-refundable fradrag i skatt — it can only cancel tax owed.
  const bsuCredit = Math.min(Math.max(0, bsuTaxCredit), inntektsskatt + trinn + trygde);
  const totalTax = inntektsskatt + trinn + trygde - bsuCredit;
  // IPS contribution leaves the paycheck (locked savings) — subtract from take-home.
  const netAnnual = gross - totalTax - ipsDeduction;
  const netMonthly = netAnnual / 12;
  const effectiveRatePct = gross > 0 ? (totalTax / gross) * 100 : 0;

  return {
    gross,
    inntektsskatt,
    trinnskatt: trinn,
    trygdeavgift: trygde,
    totalTax,
    netAnnual,
    netMonthly,
    effectiveRatePct,
  };
}

// ─────────────────────────── Pension-income tax (drawdown) ───────────────────
//
// Pension income (folketrygd alderspensjon, OTP and IPS payouts) is taxed
// differently from wages: a lower trygdeavgift (5.1%), its own minstefradrag
// rate/cap, and a "skattefradrag for pensjonsinntekt" that fully offsets tax on a
// minimum pension and phases out at higher pensions — so a minstepensjonist pays
// no tax. Alminnelig-inntekt rate (22%), personfradrag and the trinnskatt
// brackets are shared with the wage model (TAX_PARAMS).
//
// Simplification: we treat all three streams as ordinary pension income. New IPS
// (post-2017) is in fact taxed only as alminnelig inntekt (no trinnskatt/trygde);
// folding it in here slightly over-states its tax, which under-states net pension
// — the conservative direction — and keeps one coherent drawdown-tax function.

export interface PensionTaxParams {
  minstefradragRate: number;
  minstefradragMax: number;
  trygdeavgiftRate: number;
  skattefradragMax: number;
  skattefradragT1From: number;  // reduction starts here
  skattefradragT1Rate: number;
  skattefradragT2From: number;  // steeper reduction from here
  skattefradragT2Rate: number;
}

export const PENSION_TAX_PARAMS: Record<number, PensionTaxParams> = {
  2025: {
    minstefradragRate: 0.40,
    minstefradragMax: 73_150,
    trygdeavgiftRate: 0.051,
    skattefradragMax: 36_000,
    skattefradragT1From: 276_400,
    skattefradragT1Rate: 0.167,
    skattefradragT2From: 422_950,
    skattefradragT2Rate: 0.060,
  },
  2026: {
    minstefradragRate: 0.40,
    minstefradragMax: 75_400,
    trygdeavgiftRate: 0.051,
    // Revised budget (Innst. 459 L 2025-2026), per skatteetaten.no/satser.
    skattefradragMax: 39_100,
    skattefradragT1From: 294_200,
    skattefradragT1Rate: 0.191,
    skattefradragT2From: 437_100,
    skattefradragT2Rate: 0.060,
  },
  // Stortingets skattevedtak 2027 §§ 6-1 and 6-5 (see TAX_PARAMS[2027]); reduction
  // rates: skatteloven § 16-1; minstefradrag rate: § 6-32. On 31 December 2026 the
  // Norwegian skatteetaten.no/satser page showed 305 250 for tier 1; the adopted
  // text and Skatteetaten's English page say 306 250.
  2027: {
    minstefradragRate: 0.40,
    minstefradragMax: 77_950,
    trygdeavgiftRate: 0.051,
    skattefradragMax: 40_750,
    skattefradragT1From: 306_250,
    skattefradragT1Rate: 0.191,
    skattefradragT2From: 457_550,
    skattefradragT2Rate: 0.060,
  },
};

/** Skattefradrag for pensjonsinntekt: max, reduced in two tiers, floored at 0. */
function pensionTaxCredit(gross: number, PP: PensionTaxParams): number {
  let reduction = 0;
  if (gross > PP.skattefradragT1From) {
    reduction += (Math.min(gross, PP.skattefradragT2From) - PP.skattefradragT1From) * PP.skattefradragT1Rate;
  }
  if (gross > PP.skattefradragT2From) {
    reduction += (gross - PP.skattefradragT2From) * PP.skattefradragT2Rate;
  }
  return Math.max(0, PP.skattefradragMax - reduction);
}

/**
 * Tax on gross annual pension income in drawdown. Norwegian model only (in
 * generic mode the caller should apply its flat rate). Returns the same shape as
 * calcNorwegianTax so tiles/memos stay uniform.
 *
 * `abroadApart` is pension from abroad whose income tax is not worked out here (a
 * tax treaty exempts or limits it). It is not in `gross`, but it still counts twice:
 *   - skatteloven § 16-1 (3): "Pensjonsinntekt fra utlandet som ikke er
 *     skattepliktig hit, inngår i samlet pensjonsinntekt mv. etter dette ledd", so
 *     it reduces the credit.
 *   - Trygdeavgift: "Skatteetaten beregner trygdeavgift av bruttoytelsen uavhengig
 *     av om en eventuell skatteavtale begrenser norsk beskatningsrett" (samhandlings-
 *     rutine Nav-Skatteetaten utland, "Skatteberegningen", 1 December 2026). The
 *     page's exception (pension only from another EEA country, no Norwegian pension,
 *     pay or business income) is not modelled: the app does not know the EEA countries.
 */
export function calcPensionIncomeTax(
  grossPensionAnnual: number,
  year: number = taxYearNow(),
  abroadApart = 0,
): NorwegianTaxBreakdown {
  const P = taxParams(year);
  const PP = PENSION_TAX_PARAMS[knownYear(PENSION_TAX_PARAMS, year)];
  const gross = Math.max(0, grossPensionAnnual);

  const minstefradrag = Math.min(gross * PP.minstefradragRate, PP.minstefradragMax);
  const alminneligInntekt = Math.max(0, gross - minstefradrag);
  const skattegrunnlag = Math.max(0, alminneligInntekt - P.personfradrag);
  const inntektsskatt = skattegrunnlag * P.skattAlminneligRate;

  // Pension is personinntekt, so the trinnskatt brackets apply.
  const trinn = trinnskatt(gross, P.trinnskatt);
  const trygde = (gross + abroadApart) * PP.trygdeavgiftRate;

  const rawTax = inntektsskatt + trinn + trygde;
  // The credit is non-refundable — it can only cancel tax already owed.
  // Without a pension taxed here there is none (§ 16-1 (1)).
  const credit = gross > 0 ? Math.min(pensionTaxCredit(gross + abroadApart, PP), rawTax) : 0;
  const totalTax = Math.max(0, rawTax - credit);

  const netAnnual = gross - totalTax;
  return {
    gross,
    inntektsskatt,
    trinnskatt: trinn,
    trygdeavgift: trygde,
    totalTax,
    netAnnual,
    netMonthly: netAnnual / 12,
    effectiveRatePct: gross > 0 ? (totalTax / gross) * 100 : 0,
  };
}

// ─────────────────────────── Formuesskatt (wealth tax) ───────────────────────
//
// Approximate Norwegian net-wealth tax. Net wealth = valued assets − debt; tax
// applies to the slice above the personal deduction (bunnfradrag). Assets are
// valued at official rates (verdsettingsrabatt): a primary residence at 25% of
// market value (70% on the part above the year's threshold), listed shares/funds at 80%, and
// everything else (deposits, crypto, BSU, buffer) at full value.
//
// Gjeldsreduksjon (skatteloven § 4-19): the share of debt matching the share of
// gross assets held in discounted shares/funds is valued at the same rate as the
// shares. Gross assets count the primary home and shares at market value (§ 4-19
// third ledd); for a co-owned home, the owner's share of its market value. The
// primary-home discount gives no reduction; a secondary home is valued at 100 %,
// so it gives none either.
//
// Spouses (`WealthTaxComponents.spouse`) are taxed together: skatteloven § 2-10
// assesses the couple's joint net wealth, with every threshold doubled
// (`SPOUSE_THRESHOLD_FACTOR`), and § 2-13 splits the tax by each one's net
// wealth. One with more debt than wealth passes the excess debt to the other
// (§ 4-30 third paragraph) and pays none of the tax.
//
// Simplification: § 4-19 second paragraph reduces the debt on the couple's joint
// assets and debt. The spouse is known only by their net wealth, so the user's
// debt is reduced on the user's own assets.

export interface WealthTaxParams {
  /** Personal deduction per person — net wealth below this is untaxed. */
  bunnfradrag: number;
  /** Rate brackets on net wealth: `from` is the NOK lower bound (first = bunnfradrag). */
  brackets: Array<{ from: number; rate: number }>;
  /** Primary residence: valued at `primaryHomeRate` up to `primaryHomeHighThreshold`, then `primaryHomeHighRate`. */
  primaryHomeRate: number;
  primaryHomeHighThreshold: number;
  primaryHomeHighRate: number;
  /** Holiday home: the most it can be valued at (skatteloven § 4-10 sixth paragraph). */
  holidayHomeMaxRate: number;
  /** Listed shares & equity funds valuation rate (aksjerabatt). */
  sharesRate: number;
}

export const WEALTH_TAX_PARAMS: Record<number, WealthTaxParams> = {
  2025: {
    bunnfradrag: 1_760_000,
    brackets: [
      { from: 1_760_000, rate: 0.010 },
      { from: 20_700_000, rate: 0.011 },
    ],
    primaryHomeRate: 0.25,
    primaryHomeHighThreshold: 10_000_000,
    primaryHomeHighRate: 0.70,
    holidayHomeMaxRate: 0.30,
    sharesRate: 0.80,
  },
  // Skatteetaten 2026: skatteetaten.no/satser/formuesskatt and
  // skatteetaten.no/en/rates/tax-value-of-housing (income year 2026).
  2026: {
    bunnfradrag: 1_900_000,
    brackets: [
      { from: 1_900_000, rate: 0.010 },
      { from: 21_500_000, rate: 0.011 },
    ],
    primaryHomeRate: 0.25,
    primaryHomeHighThreshold: 14_000_000,
    primaryHomeHighRate: 0.70,
    holidayHomeMaxRate: 0.30,
    sharesRate: 0.80,
  },
  // Stortingets skattevedtak 2027 §§ 2-1 and 2-3 (see TAX_PARAMS[2027]), skatteloven §§ 4-10 and 4-12:
  // innslagspunkt 1 990 000 kr (kommune 0.35 % + stat 0.65 %), stat trinn 2 from
  // 21.5 mill. kr (0.75 %); primary home 25 % up to 14 mill. kr, 70 % above.
  2027: {
    bunnfradrag: 1_990_000,
    brackets: [
      { from: 1_990_000, rate: 0.010 },
      { from: 21_500_000, rate: 0.011 },
    ],
    primaryHomeRate: 0.25,
    primaryHomeHighThreshold: 14_000_000,
    primaryHomeHighRate: 0.70,
    holidayHomeMaxRate: 0.30,
    sharesRate: 0.80,
  },
};

/**
 * Spouses taxed together get every threshold doubled. Stortingets skattevedtak
 * §§ 2-1 and 2-3 state the doubled amounts each year: 3 520 000 and 41 400 000
 * for 2025 (FOR-2024-12-13-3203), 3 800 000 and 43 000 000 for 2026
 * (FOR-2025-12-18-2747), 3 980 000 and 43 000 000 for 2027 (FOR-2026-12-14-2922).
 */
export const SPOUSE_THRESHOLD_FACTOR = 2;

/** A year's wealth-tax figures: the newest year at or before it (default: the active year). */
export function wealthTaxParams(year: number = taxYearNow()): WealthTaxParams {
  return WEALTH_TAX_PARAMS[knownYear(WEALTH_TAX_PARAMS, year)];
}

export interface WealthTaxComponents {
  /** The owner's market value of the primary residence (valued at 25% / 70%). */
  primaryHomeValue: number;
  /** The owner's share (0..1) of a co-owned primary residence; default 1. The 70 %
   *  threshold is tested on the whole home (`primaryHomeValue / primaryHomeShare`),
   *  then the valued amount is scaled back to the share. Skatte-ABC B-11-2.7.1:
   *  "Vurderingen av om boligen har så høy verdi at 70 %-regelen skal benyttes,
   *  gjøres imidlertid med utgangspunkt i hele eiendommens omsetningsverdi." */
  primaryHomeShare?: number;
  /** Listed shares & equity funds market value (valued at 80%). */
  shares: number;
  /** Deposits, crypto, BSU, buffer — everything valued at 100%. */
  otherAssets: number;
  /** Total debt (mortgage + non-mortgage), before gjeldsreduksjon. */
  debt: number;
  /** Set when the user is taxed together with a spouse. `netWealth` is the
   *  spouse's own net wealth for tax (may be negative); null = not known, then
   *  taken as equal to the user's, which gives the same tax as a single person's. */
  spouse?: SpouseWealth;
}

export interface SpouseWealth {
  netWealth: number | null;
}

/** The joint assessment behind a married user's figure. */
export interface CoupleWealthTax {
  /** The user's own net wealth with its sign: `WealthTaxBreakdown.netWealth` before the floor at 0. */
  ownNetWealth: number;
  /** The spouse's net wealth used: as entered, or the user's own when `assumed`. */
  spouseNetWealth: number;
  /** True when the spouse's net wealth is not known. */
  assumed: boolean;
  /** Joint net wealth, floored at 0. */
  netWealth: number;
  /** The couple's tax; the user's part is `WealthTaxBreakdown.tax`. */
  tax: number;
}

export interface WealthTaxBreakdown {
  /** Assets after valuation discounts. */
  valuedAssets: number;
  /** Valued assets − debt after gjeldsreduksjon, floored at 0. */
  netWealth: number;
  /** The deduction used: one person's, or the couple's when `couple` is set. */
  bunnfradrag: number;
  /** Net wealth above the bunnfradrag (the taxed slice): the couple's joint one when `couple` is set. */
  taxableBase: number;
  /** Annual formuesskatt: the user's part of it when `couple` is set. */
  tax: number;
  /** tax ÷ net wealth, as a percent (0 when there's no net wealth). */
  effectiveRatePct: number;
  /** Only for a user taxed together with a spouse. */
  couple?: CoupleWealthTax;
}

/** The wealth-tax value of a primary home (skatteloven § 4-10 second paragraph). */
export function valuePrimaryHome(marketValue: number, P: WealthTaxParams = wealthTaxParams()): number {
  const v = Math.max(0, marketValue);
  if (v <= P.primaryHomeHighThreshold) return v * P.primaryHomeRate;
  return P.primaryHomeHighThreshold * P.primaryHomeRate + (v - P.primaryHomeHighThreshold) * P.primaryHomeHighRate;
}

/**
 * Annual Norwegian wealth tax (formuesskatt) on the user's net wealth. See the
 * section header for the valuation rules and simplifications.
 */
export function calcWealthTax(c: WealthTaxComponents, year: number = taxYearNow()): WealthTaxBreakdown {
  const P = wealthTaxParams(year);
  const home = Math.max(0, c.primaryHomeValue);
  const homeShare = Math.min(1, Math.max(0, c.primaryHomeShare ?? 1));
  const shares = Math.max(0, c.shares);
  const other = Math.max(0, c.otherAssets);
  const debt = Math.max(0, c.debt);
  const valuedHome = homeShare > 0 ? valuePrimaryHome(home / homeShare, P) * homeShare : 0;
  const valuedAssets = valuedHome + shares * P.sharesRate + other;
  const grossAssets = home + shares + other;
  const deductibleDebt = grossAssets > 0
    ? debt * (1 - (1 - P.sharesRate) * (shares / grossAssets))
    : debt;
  const ownNet = valuedAssets - deductibleDebt;
  const netWealth = Math.max(0, ownNet);
  if (!c.spouse) {
    const tax = wealthTaxOf(netWealth, P, 1);
    return {
      valuedAssets, netWealth, bunnfradrag: P.bunnfradrag, taxableBase: Math.max(0, netWealth - P.bunnfradrag), tax,
      effectiveRatePct: netWealth > 0 ? (tax / netWealth) * 100 : 0,
    };
  }
  const assumed = c.spouse.netWealth === null || !Number.isFinite(c.spouse.netWealth);
  const spouseNetWealth = assumed ? ownNet : c.spouse.netWealth as number;
  const joint = Math.max(0, ownNet + spouseNetWealth);
  const coupleTax = wealthTaxOf(joint, P, SPOUSE_THRESHOLD_FACTOR);
  const positive = netWealth + Math.max(0, spouseNetWealth);
  const tax = positive > 0 ? coupleTax * (netWealth / positive) : 0;
  const bunnfradrag = P.bunnfradrag * SPOUSE_THRESHOLD_FACTOR;
  return {
    valuedAssets, netWealth, bunnfradrag, taxableBase: Math.max(0, joint - bunnfradrag), tax,
    effectiveRatePct: netWealth > 0 ? (tax / netWealth) * 100 : 0,
    couple: { ownNetWealth: ownNet, spouseNetWealth, assumed, netWealth: joint, tax: coupleTax },
  };
}

/** The tax on `netWealth`. Each bracket taxes the slice between its `from` and
 *  the next bracket's `from` (both times `factor`); the first bracket starts at
 *  the bunnfradrag. */
function wealthTaxOf(netWealth: number, P: WealthTaxParams, factor: number): number {
  let tax = 0;
  for (let i = 0; i < P.brackets.length; i++) {
    const from = P.brackets[i].from * factor;
    if (netWealth <= from) break;
    const to = (P.brackets[i + 1]?.from ?? Infinity) * factor;
    tax += (Math.min(netWealth, to) - from) * P.brackets[i].rate;
  }
  return tax;
}
