// Yearly retirement income in today's kroner, shared by the Pension and Forecast
// pages and the MCP pension summary. Folketrygd and AFP are estimated at today's
// G, so they are already in today's kroner. OTP/IPS payouts come from balances
// projected to the retirement year, so they are future kroner and are discounted
// by inflation over the years to retirement before being added to the rest.
import type { ForeignPayout } from './foreignPension';
import { inTodaysKroner } from './inflation';
import { calcPensionIncomeTax, calcTaxByRegion, type Region } from './norwegianTax';

export interface RetirementIncomeInput {
  folketrygdAnnual: number;
  afpAnnual: number;
  /** Nominal OTP/IPS payout per year, in kroner of the retirement year. */
  otpAnnualPayout: number;
  ipsAnnualPayout: number;
  yearsToRetire: number;
  inflationPct: number;
  /** Pension from abroad (`foreignPayouts`), already in today's kroner. Only 'paid' rows count. */
  foreign?: readonly ForeignPayout[];
}

export interface RetirementIncomeToday {
  folketrygd: number;
  afp: number;
  otp: number;
  ips: number;
  /** The part from abroad (0 without any). */
  foreign: number;
  gross: number;
}

const paid = (rows: readonly ForeignPayout[] = []) => rows.filter(f => f.status === 'paid');

export function retirementIncomeInTodaysKroner(p: RetirementIncomeInput): RetirementIncomeToday {
  const otp = inTodaysKroner(p.otpAnnualPayout, p.yearsToRetire, p.inflationPct);
  const ips = inTodaysKroner(p.ipsAnnualPayout, p.yearsToRetire, p.inflationPct);
  const foreign = paid(p.foreign).reduce((s, f) => s + f.annual, 0);
  return {
    folketrygd: p.folketrygdAnnual,
    afp: p.afpAnnual,
    otp,
    ips,
    foreign,
    gross: p.folketrygdAnnual + p.afpAnnual + otp + ips + foreign,
  };
}

/**
 * Yearly tax on the retirement income and what is left. Everything is taxed
 * together with the pension-income rules (the user's own rate in the generic
 * region), except pension from abroad the user marked tax-free or gave a percent.
 */
export function retirementIncomeTax(
  gross: number, foreign: readonly ForeignPayout[] | undefined, region: Region, customTaxRatePct: number, year: number,
): { tax: number; net: number } {
  const apart = paid(foreign).filter(f => f.tax !== 'pension');
  const apartGross = apart.reduce((s, f) => s + f.annual, 0);
  const taxedTogether = gross - apartGross;
  const own = apart.reduce((s, f) => s + (f.tax === 'percent' ? f.annual * (f.taxPct ?? 0) / 100 : 0), 0);
  const shared = region === 'no'
    ? calcPensionIncomeTax(taxedTogether, year)
    : calcTaxByRegion(taxedTogether, region, customTaxRatePct, 0, 0, 0, year);
  return { tax: shared.totalTax + own, net: shared.netAnnual + apartGross - own };
}
