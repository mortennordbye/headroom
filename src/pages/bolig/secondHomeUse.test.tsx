// @vitest-environment happy-dom
// Each question shows only when it matters, and each result says why.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../../i18n/translations';
import { DEFAULT_SECOND_HOME_SCENARIO, calcScenarioTax, type SecondHomeScenario } from '../../lib/secondHome';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const u = t.boligPage.use;
vi.mock('../../context/FinanceContext', () => ({
  useFinance: () => ({ t: translations.nb, lang: 'nb', region: 'no', profile: { civilStatus: 'married' }, formatCurrency: (n: number) => `${n} kr` }),
}));
const { HomeUseChoices, HomeUseRentFields, HomeUseSaleField, RentTaxNote, SaleTaxNote, WealthTaxNote } = await import('./SecondHomeUse');

let host: HTMLDivElement;
let root: Root;
const set = vi.fn();
const scenario = (over: Partial<SecondHomeScenario> = {}): SecondHomeScenario => ({ id: 'a', name: 'A', ...DEFAULT_SECOND_HOME_SCENARIO, ...over });
const show = (s: SecondHomeScenario, gross?: number) => {
  const tax = calcScenarioTax(s, gross === undefined ? undefined : { gross, interest: 0 });
  act(() => root.render(<>
    <HomeUseChoices scenario={s} set={set} /><HomeUseRentFields scenario={s} set={set} /><HomeUseSaleField scenario={s} set={set} />
    <RentTaxNote tax={tax.rent} /><WealthTaxNote scenario={s} wealth={{ ...tax.wealth, fromBalances: true }} /><SaleTaxNote scenario={s} sale={tax.sale} />
  </>));
  return host.textContent ?? '';
};

beforeEach(() => { set.mockClear(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('second home: own use', () => {
  it('asks a landlord only what the sale needs', () => {
    const text = show(scenario());
    for (const q of [u.letScope, u.letTerm, u.letMonths, u.ownShare, u.holidayYears]) expect(text).not.toContain(q);
    expect(text).toContain(u.livedMonths);
    expect(text).toContain(u.rentWhy.net);
    expect(text).toContain(u.wealthWhy.couple);
    expect(text).toContain(u.saleWhy.taxable);
    expect(text).toContain(u.saleWhy.exceptions);
  });

  it('asks an owner who lives there about the part, the tenancy and the months', () => {
    const text = show(scenario({ homeUse: 'own' }));
    for (const q of [u.letScope, u.letTerm, u.letMonths, u.ownShare, u.livedMonths]) expect(text).toContain(q);
    expect(text).toContain(u.rentWhy.ownHalf);
    expect(text).toContain(u.wealthWhy.oldHome);
    expect(text).toContain(u.saleWhy.lived);
    expect(show(scenario({ homeUse: 'own', letScope: 'whole' }))).not.toContain(u.ownShare);
  });

  it('asks about holiday use, and puts the limit of the year in the text', () => {
    const text = show(scenario({ homeUse: 'holiday', letMonths: 3 }));
    expect(text).toContain(u.holidayYears);
    expect(text).not.toContain(u.livedMonths);
    expect(text).toContain(u.rentWhy.flatTaxed('15000 kr', 85));
    expect(text).toContain(u.saleWhy.holidayUsed);
  });

  it('describes the value the calculation uses, also right after the choice and at 12 months', () => {
    for (const over of [{ homeUse: 'holiday' }, { homeUse: 'holiday', letMonths: 12 }] as const) {
      expect(show(scenario(over))).toContain(u.wealthWhy.holiday);
    }
    const whole = scenario({ homeUse: 'own', letScope: 'whole' });
    expect(show(whole)).toContain(u.wealthWhy.primary);
    expect(show(whole)).toContain(u.saleWhy.absence);
    const allYear = show({ ...whole, letMonths: 12 });
    expect(allYear).toContain(u.wealthWhy.secondary);
    expect(allYear).not.toContain(u.wealthWhy.primary);
    expect(allYear).not.toContain(u.wealthWhy.oldHome);
    expect(show(scenario())).toContain(u.wealthWhy.cabin);
  });

  it('says what a loss is worth, and when the income cannot use it', () => {
    const loss = scenario({ monthlyRent: 0, annualAppreciationPct: 0 });
    expect(show(loss, 700_000)).toContain(u.rentWhy.loss);
    expect(show(loss, 0)).toContain(u.rentWhy.lossCarried);
    expect(show(loss)).toContain(u.saleWhy.lossDeductible);
    expect(show({ ...loss, homeUse: 'own' })).toContain(u.saleWhy.lossNotDeductible);
  });

  it('stores the choice', () => {
    show(scenario());
    act(() => { [...host.querySelectorAll('button')].find((b) => b.textContent === u.own)!.click(); });
    expect(set).toHaveBeenCalledWith({ homeUse: 'own' });
  });
});
