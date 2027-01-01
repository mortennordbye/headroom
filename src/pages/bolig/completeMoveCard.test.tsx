// @vitest-environment happy-dom
// The form asks and never assumes; the confirmation lists every write.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { createRoot, type Root } from 'react-dom/client';
import type { CoOwner, Residence, FixedExpense } from '../../context/FinanceContext';
import { translations } from '../../i18n/translations';
import { DEFAULT_ASSETS, DEFAULT_LOAN, DEFAULT_TRANSITION } from '../../lib/appDefaults';
import { addMonthsKey, currentMonthKey } from '../../lib/date';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const m = t.loanPage.move;
const MONTH = currentMonthKey();
const HOME: Residence = { id: 'b', address: 'Prøvegata 12', moveInDate: '2020-01', moveOutDate: null };
const ctx = {
  t, lang: 'nb' as const,
  residences: [] as Residence[],
  assets: { ...DEFAULT_ASSETS, houseValue: 4_000_000, houseDebt: 2_000_000, coOwners: [] as CoOwner[] },
  homeowner: { originalLoanAmount: 2_500_000, rente: 5.2, nedbetalingstid: 30, nedbetalingstidAsOf: MONTH, termingebyr: 55 },
  transition: { ...DEFAULT_TRANSITION, currentHouseValue: 4_000_000, agentFeePercent: 0, documentFee: 0, nextHomeOwnershipPct: 100 },
  loan: { ...DEFAULT_LOAN, kjoepesum: 6_000_000, egenkapital: 500_000, rente: 5.2, nedbetalingstid: 30, termingebyr: 55 },
  balanceSnapshots: {}, profile: undefined, region: 'no' as const, fixedExpenses: [] as FixedExpense[], debts: [],
  netWorth: 3_000_000,
  completeMove: vi.fn(),
  formatCurrency: (n: number) => `${n} kr`,
  formatCurrencyShort: (n: number) => `${n} kr`,
};
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { default: CompleteMoveCard } = await import('./CompleteMoveCard');

let host: HTMLDivElement;
let root: Root;
const text = () => document.querySelector('[role="dialog"]')?.textContent ?? '';
const click = (label: string) => act(() => { [...document.querySelectorAll('button')].filter(b => b.textContent?.trim() === label).at(-1)!.click(); });
const field = (label: string) => {
  const l = [...document.querySelectorAll('label')].find(x => x.textContent?.trim() === label);
  return l ? document.getElementById(l.htmlFor) as HTMLInputElement : null;
};
const fill = (label: string, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(label), value);
  field(label)!.dispatchEvent(new Event('input', { bubbles: true }));
});
const open = () => { act(() => root.render(<MemoryRouter><CompleteMoveCard /></MemoryRouter>)); click(m.start); };
const fillNewHome = () => { fill(m.newAddress, 'Nyveien 7'); fill(m.moveIn, MONTH); };

beforeEach(() => {
  ctx.residences = [HOME];
  ctx.assets.coOwners = [];
  ctx.transition.nextHomeOwnershipPct = 100;
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('CompleteMoveCard form', () => {
  it('names the sold home and leaves the sale price empty', () => {
    open();
    expect(text()).toContain('Prøvegata 12');
    expect(field(m.salePrice)!.value).toBe('');
  });

  it('shows a sale already recorded as it is and does not ask for it again', () => {
    ctx.residences = [{ ...HOME, moveOutDate: '2024-03', salePrice: 3_900_000 }];
    open();
    expect(text()).toContain('Prøvegata 12');
    expect(text()).toContain('3900000 kr');
    expect(field(m.moveOut)).toBeNull();
    expect(field(m.salePrice)).toBeNull();
    // Sold in an earlier year: no interest on the old loan this year.
    expect(text()).toContain(m.priorInterestAuto.replace('{amount}', '0 kr'));
    fillNewHome();
    click(m.next);
    expect(text()).toContain(m.confirmTitle);
  });

  it('asks which home is sold when several are open', () => {
    ctx.residences = [HOME, { id: 'h', address: 'Fjellveien 9', moveInDate: '2022-01' }];
    open();
    fillNewHome();
    fill(m.moveOut, MONTH);
    click(m.next);
    expect(text()).toContain(m.errors.whichHome);
  });
});

describe('CompleteMoveCard confirmation', () => {
  const confirm = () => { open(); fillNewHome(); fill(m.moveOut, MONTH); fill(m.salePrice, '4000000'); click(m.next); };

  it('shows net worth before and after and what the savings must cover', () => {
    confirm();
    // Home equity 2.0m → 2.5m: the 0.5m comes from savings.
    expect(text()).toContain('3000000 kr');
    expect(text()).toContain('3500000 kr');
    expect(text()).toContain(m.savingsTake.replace('{amount}', '500000 kr'));
  });

  it('lists the loan terms also when they equal today\'s, and the paydown history that starts over', () => {
    confirm();
    for (const label of [t.loanPage.nominalRate, t.yearsRemaining, t.loanPage.termFee]) expect(text()).toContain(label);
    expect(text()).toContain(m.paydownRestart.slice(-40).split('{')[0]);
  });

  it('shows the interest on the old loan in one line, and takes what the user types instead', () => {
    confirm();
    const row = () => [...document.querySelectorAll('[role="dialog"] div')].find(d => d.firstElementChild?.textContent === t.loanPage.priorInterest)?.textContent ?? '';
    expect(row()).toMatch(/\d+ kr$/);
    click(m.back);
    fill(t.loanPage.priorInterest, '37270');
    click(m.next);
    expect(row()).toContain('37270 kr');
    click(m.confirm);
    expect(ctx.completeMove).toHaveBeenLastCalledWith(expect.objectContaining({
      homeowner: expect.objectContaining({ priorLoanInterest: { year: Number(MONTH.slice(0, 4)), amount: 37_270 } }),
    }));
    open(); fillNewHome(); fill(m.moveOut, MONTH); fill(t.loanPage.priorInterest, '-5');
    click(m.next);
    expect(text()).toContain(m.errors.priorInterest);
  });

  it('says that an expense stops following the old serial loan', () => {
    ctx.fixedExpenses = [{ id: 'e', name: 'Lån', amount: 22_600, destinationKind: 'mortgage', followsLoan: true }];
    confirm();
    // 3 500 000 kr at 5.2 % over 30 years: 19 218.86 a month, and a fee of 55.
    expect(text()).toContain(t.loanPage.followerStops.replace('{name}', 'Lån').replace('{amount}', '19274 kr'));
    ctx.fixedExpenses = [];
  });

  it('lists the co-owner rows and always the loan share', () => {
    ctx.assets.coOwners = [{ id: 'c', name: 'Samboer', ownershipPct: 50, since: '2020-01' }];
    ctx.transition.nextHomeOwnershipPct = 50;
    confirm();
    expect(text()).toContain(m.myDebtShare);
    click(m.back);
    click(t.cancel);
    ctx.transition.nextHomeOwnershipPct = 60;
    confirm();
    expect(text()).toContain(m.coOwnerEnds.replace('{name}', 'Samboer').split('{')[0]);
    expect(text()).toContain(m.coOwnerNew.replace('{name}', 'Samboer').replace('{pct}', '40,00\u00a0%').split('{')[0]);
  });

  it('shows what a new home already in the history had before', () => {
    ctx.residences = [HOME, { id: 'n', address: 'Nyveien 7', purchasePrice: 5_555_555, moveInDate: addMonthsKey(MONTH, -1) }];
    open();
    const select = field(m.soldHome) as unknown as HTMLSelectElement;
    act(() => { select.value = 'b'; select.dispatchEvent(new Event('change', { bubbles: true })); });
    fillNewHome(); fill(m.moveOut, MONTH); fill(m.salePrice, '4000000');
    click(m.next);
    expect(text()).toContain('5555555 kr');
  });
});

describe('CompleteMoveCard and the spouse mark', () => {
  const co = (id: string, ownershipPct: number, spouse?: true): CoOwner => ({ id, name: id, ownershipPct, since: '2020-01', ...(spouse ? { spouse } : {}) });
  const confirmText = () => {
    ctx.transition.nextHomeOwnershipPct = 60;
    open(); fill(m.moveOut, MONTH); fillNewHome(); click(m.next);
    return text();
  };
  it('asks to mark the spouse again when the new row cannot be known to be them', () => {
    ctx.assets.coOwners = [co('A', 30, true), co('B', 20)];
    expect(confirmText()).toContain(m.markSpouseAgain);
  });
  it('says nothing when the mark is kept', () => {
    ctx.assets.coOwners = [co('A', 50, true)];
    const shown = confirmText();
    expect(shown).toContain(m.historyHeading);
    expect(shown).not.toContain(m.markSpouseAgain);
  });
});
