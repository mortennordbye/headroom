import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../../i18n/translations';
import { companyCash } from '../../lib/company/companyCash';
import { sanitizeCompanyModel, type CompanyModel } from '../../lib/company/companyCost';
import { commission, ctx, example } from '../../lib/company/companyExample.testHelpers';
import type { CompanyHire } from '../../lib/company/companyHire';

let lang: 'nb' | 'en' = 'nb';
vi.mock('../../context/FinanceContext', () => ({
  useFinance: () => ({ lang, t: translations[lang], formatCurrency: (v: number) => `${v} kr`, formatCurrencyShort: (v: number) => `${v} kr` }),
}));

const { CompanyHirePart } = await import('./CompanyHirePart');
const HIRE: CompanyHire = { active: true, year: 2027, groupId: 'prov', count: 2, fromMonth: 4, rampMonths: 3, onceEach: 100_000 };
const part = (base: CompanyModel, x: Partial<CompanyHire> = {}) => {
  const model = sanitizeCompanyModel({ ...base, hire: { ...HIRE, ...x } });
  return renderToStaticMarkup(<CompanyHirePart model={model} setModel={() => {}} ctx={ctx} cash={companyCash(model, ctx)} />).replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
};

describe('CompanyHirePart', () => {
  it('says that people on commission earn little at the start only when there is a start-up time', () => {
    for (lang of ['nb', 'en'] as const) {
      const { likeGroupCommission, commissionStart } = translations[lang].companyModel.hire;
      expect(part(example({}, commission))).toContain(`${likeGroupCommission} ${commissionStart}`);
      expect(part(example({}, commission), { rampMonths: 0 })).toContain(likeGroupCommission);
      expect(part(example({}, commission), { rampMonths: 0 })).not.toContain(commissionStart);
      expect(part(example())).not.toContain(commissionStart);
    }
  });

  it('says why nothing is shown with 0 people', () => {
    lang = 'nb';
    expect(part(example(), { count: 0 })).toContain('|Antallet er 0, så ansettelsen er ikke med i tallene.|');
    expect(part(example(), { count: 0 })).not.toContain('Selskapet legger ut');
    expect(part(example())).not.toContain('Antallet er 0');
  });

  it('points to the lowest balance of the year, or says that the largest outlay comes after it', () => {
    lang = 'nb';
    expect(part(example(), { groupId: 'kons' })).toContain('faller kontoen mer. Se «Laveste saldo 2027».|');
    expect(part(example(), { groupId: 'kons', fromMonth: 10, rampMonths: 12 })).toContain('faller kontoen mer. Det meste er lagt ut i juli 2028, så saldoen for 2027 viser ikke alt.|');
  });
});
