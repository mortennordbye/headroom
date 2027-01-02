import { sanitizeCompanyModel, DEFAULT_COMPANY_MODEL, type CompanyContext, type CompanyGroup, type CompanyModel } from './companyCost';
import { DEFAULT_EMPLOYER_COST_CONFIG } from '../employerCost';

// The made-up example company of the approved plan, year 2027.
export const ctx: CompanyContext = {
  year: 2027, hoursPerDay: 7.5, ownGross: 795_000, otpPct: 5,
  costConfig: DEFAULT_EMPLOYER_COST_CONFIG, holidayPayInSalary: true, otpCap: true,
};
export const group = (id: string, kind: CompanyGroup['kind'], count: number, avgGross: number, billablePct: number, hourlyRate: number, x: Partial<CompanyGroup> = {}): CompanyGroup =>
  ({ id, name: id, kind, count, avgGross, billablePct, hourlyRate, realizationPct: 95, ...x });
export const example = (patch: Partial<CompanyModel> = {}, senior: Partial<CompanyGroup> = {}): CompanyModel => sanitizeCompanyModel({
  ...structuredClone(DEFAULT_COMPANY_MODEL),
  groups: [
    group('kons', 'delivery', 30, 820_000, 84, 1300),
    group('prov', 'delivery', 6, 950_000, 80, 1500, senior),
    group('tl', 'delivery', 4, 950_000, 60, 1450),
    group('led', 'support', 3, 1_200_000, 10, 1600),
    group('stab', 'support', 2, 700_000, 0, 0),
  ],
  costs: DEFAULT_COMPANY_MODEL.costs.map((c) => (c.id === 'office' ? { ...c, amount: 2_900_000 } : c.id === 'services' ? { ...c, amount: 1_300_000 } : c)),
  payoutPct: 50,
  cash: { opening: 6_000_000, openingYear: 2027 },
  ...patch,
});
export const LOSS = { clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3 } };
export const commission: Partial<CompanyGroup> = { payType: 'commission', commissionPct: 47, commissionCovers: 'pay' };
