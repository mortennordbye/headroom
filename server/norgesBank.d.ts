// Type surface for the CommonJS Norges Bank client
// (server/norgesBank.js). Runtime is plain JS.
export interface PolicyRatePoint {
  period: string; // ISO date, e.g. '2026-07-16'
  rate: number; // percent, e.g. 4.25
}

export function fetchPolicyRate(lastN?: number): Promise<PolicyRatePoint[]>;
export function parseSdmxJson(data: unknown): PolicyRatePoint[];
export function buildUrl(lastN: number): string;

export interface ExchangeRatePoint {
  currency: string;
  date: string; // ISO date
  rate: number; // NOK for one unit of the currency
}

export function buildRatesUrl(currencies: string[], firstDay: string, lastDay: string): string;
export function parseExchangeRates(data: unknown): ExchangeRatePoint[];
export function rateOn(points: ExchangeRatePoint[], currency: string, day: string): number | null;
export function fetchExchangeRates(currencies: string[], firstDay: string, lastDay: string): Promise<ExchangeRatePoint[]>;
export function isIsoDay(v: unknown): boolean;
