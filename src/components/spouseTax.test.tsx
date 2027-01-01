// The spouse fields in Settings and the note about an unknown spouse, as rendered.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { CoOwner } from '../context/FinanceContext';
import { translations } from '../i18n/translations';
import { currentMortgage } from '../lib/existingMortgage';
import type { SpouseWealth } from '../lib/norwegianTax';
import type { Profile } from '../lib/profile';

const s = translations.nb.settings.spouseSection;
const ctx = {
  t: translations.nb, lang: 'nb', region: 'no', updateProfile: () => {}, formatCurrency: (n: number) => `${n} kr`,
  profile: {} as Profile, spouseWealth: undefined as SpouseWealth | undefined, mortgageInterestFor: () => 50_000,
  assets: { houseDebt: 2_000_000, coOwners: [] as CoOwner[] },
  get currentMortgage() {
    return currentMortgage('homeowner', this.assets, { rente: 5, nedbetalingstid: 25 }, undefined, '2026-10');
  },
};
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { SpouseTaxFields } = await import('./SpouseTaxFields');
const { SpouseAssumedNote } = await import('./SpouseAssumedNote');

const partner: CoOwner = { id: 'c', name: 'P', ownershipPct: 50 };
beforeEach(() => {
  ctx.profile = { civilStatus: 'married', interestSharePct: 80 };
  ctx.assets.coOwners = [];
});

describe('SpouseTaxFields', () => {
  const input = (html: string) => /<input[^>]*id="settings-interest-share"[^>]*>/.exec(html)?.[0];

  it('locks the interest part and says why while no co-owner is marked as the spouse', () => {
    for (const pct of [50, 100]) {
      ctx.assets.coOwners = [{ ...partner, ownershipPct: pct }];
      const html = renderToStaticMarkup(<SpouseTaxFields />);
      expect(html).toContain(s.markSpouse);
      expect(input(html)).toContain('disabled');
    }
  });

  it('opens it with the spouse marked, or with nobody else on the loan', () => {
    for (const list of [[], [{ ...partner, spouse: true as const }]]) {
      ctx.assets.coOwners = list;
      const html = renderToStaticMarkup(<SpouseTaxFields />);
      expect(html).not.toContain(s.markSpouse);
      expect(input(html)).not.toContain('disabled');
    }
  });

  it('says who is single for tax: separated spouses, and cohabitants on uføretrygd', () => {
    ctx.profile = {};
    const html = renderToStaticMarkup(<SpouseTaxFields />);
    expect(html).toMatch(/«Gift»[^.]*til dere er separert/);
    expect(html).toContain('ikke uføretrygd');
    const en = translations.en.settings.spouseSection.civilStatusHint;
    expect(en).toMatch(/"Married"[^.]*until you separate/);
    expect(en).toContain('not disability benefit, uføretrygd');
  });
});

describe('SpouseAssumedNote', () => {
  it('shows only for a married user whose spouse\'s net wealth is not entered', () => {
    const shown = (w: SpouseWealth | undefined) => { ctx.spouseWealth = w; return renderToStaticMarkup(<SpouseAssumedNote />); };
    expect(shown({ netWealth: null })).toContain(translations.nb.wealthTax.spouseAssumed);
    expect(shown({ netWealth: 0 })).toBe('');
    expect(shown(undefined)).toBe('');
  });
});

describe('the money flow note', () => {
  it('does not claim that the budget leaves the wealth tax out', () => {
    expect(translations.nb.charts.wealthTaxNote).toContain('Budsjettet har ingen egen linje for den. Den kan alt være med i skattetrekket ditt.');
    expect(translations.en.charts.wealthTaxNote).toContain('The budget has no line of its own for it. It can already be part of your tax withholding.');
  });
});
