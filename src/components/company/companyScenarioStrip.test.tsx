import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { translations } from '../../i18n/translations';
import { DEFAULT_COMPANY_MODEL, NEUTRAL_LEVERS, type CompanyModel } from '../../lib/company/companyCost';
import { chooseScenario } from '../../lib/company/companyScenarios';
import { blockNo } from './companyBlockNav';

let lang: 'nb' | 'en' = 'nb';
vi.mock('../../context/FinanceContext', () => ({
  useFinance: () => ({ lang, t: translations[lang], formatCurrency: (v: number) => `${v} kr`, formatCurrencyShort: (v: number) => `${v} kr` }),
}));

const { CompanyScenarioStrip } = await import('./CompanyScenarioStrip');
const { default: ChartTooltip } = await import('../ChartTooltip');
const text = (html: string) => html.replace(/<[^>]+>/g, '|').replace(/\|+/g, '|');
const strip = (m: CompanyModel) => text(renderToStaticMarkup(<CompanyScenarioStrip model={m} year={2027} />));
const base: CompanyModel = { ...DEFAULT_COMPANY_MODEL, levers: { ...NEUTRAL_LEVERS } };
const lost = (months: number, fromMonth: number): CompanyModel => ({ ...base, clientLoss: { active: true, sharePct: 20, months, fromMonth } });

describe('CompanyScenarioStrip', () => {
  it('is empty at the baseline, and names a ready scenario or levers of your own', () => {
    lang = 'nb';
    expect(strip(base)).toBe('');
    expect(strip({ ...base, clientLoss: { active: false, sharePct: 20, months: 4, fromMonth: 3 } })).toBe('');
    expect(strip(chooseScenario(base, 'costlierPeople'))).toContain('Scenario på: |Dyrere folk| (lønn +6 % · pris +2 %)');
    expect(strip({ ...base, levers: { ...NEUTRAL_LEVERS, ratePct: 5 } })).toContain('Scenario på: |Egne spaker| (pris +5 %)');
  });

  it('gives the months of a lost client, to the end of the year at most, and the levers beside it', () => {
    lang = 'nb';
    expect(strip(lost(4, 3))).toContain('Mister største kunde| (20 % av timene, mars til juni)');
    expect(strip(lost(1, 3))).toContain('(20 % av timene, mars)');
    expect(strip(lost(6, 10))).toContain('oktober til desember)');
    expect(strip(lost(0, 3))).toContain('(0 måneder)');
    expect(strip({ ...lost(4, 3), levers: { ...NEUTRAL_LEVERS, ratePct: 5 } })).toContain('mars til juni · og egne spaker)');
    lang = 'en';
    expect(strip(lost(4, 3))).toContain('Lose the largest client| (20% of the hours, March to June)');
  });

  it('names a new hire, alone or beside the scenario, and only in its own year', () => {
    lang = 'nb';
    const hire = { active: true, year: 2027, groupId: 'kons', count: 2, fromMonth: 4, rampMonths: 3, onceEach: 100_000 };
    expect(strip({ ...base, hire })).toContain('Scenario på: |Ny ansettelse| (2 i Konsulenter, fra april)|');
    expect(strip({ ...lost(4, 3), hire: { ...hire, count: 1.5 } })).toContain('Mister største kunde| (20 % av timene, mars til juni) og |Ny ansettelse| (1,5 i Konsulenter, fra april)|');
    expect(strip({ ...base, hire: { ...hire, active: false } })).toBe('');
    expect(strip({ ...base, hire: { ...hire, year: 2026 } })).toBe('');
    lang = 'en';
    expect(strip({ ...base, hire })).toContain('New hire| (2 in Konsulenter, from April)');
  });

  it('links with the number the block has on the page', () => {
    lang = 'nb';
    expect(strip(lost(4, 3))).toContain(`Endre i blokk ${blockNo('whatIf')}`);
  });
});

describe('ChartTooltip', () => {
  it('leaves out a series with tooltipType "none"', () => {
    const html = renderToStaticMarkup(<ChartTooltip active payload={[{ name: 'Nå', value: 5, type: 'none' }, { name: 'Nå', value: 5 }]} />);
    expect(html.match(/Nå/g)).toHaveLength(1);
  });
});
