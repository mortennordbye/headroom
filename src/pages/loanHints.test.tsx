// @vitest-environment happy-dom
// The hints about the mortgage on other pages: the interest that is missing in the net
// pay (Lønn), and the term that a typed balance leaves as it is on a serial loan.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { FinanceProvider } from '../context/FinanceContext';
import AssetPage from './AssetPage';
import SalaryPage from './SalaryPage';
import { translations } from '../i18n/translations';
import { currentMonthKey } from '../lib/date';
import { fullFixture } from '../../mcp/fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const lp = t.loanPage;
const YEAR = Number(currentMonthKey().slice(0, 4));

let root: Root;
let host: HTMLDivElement;
const show = async (page: React.ReactNode, homeowner: object, over: object = {}) => {
  const b = fullFixture();
  const blob = {
    ...b, lang: 'nb', region: 'no', housingMode: 'homeowner', automationEnabled: false, assets: { ...b.assets, houseDebt: 2_000_000 },
    residences: [{ id: 'r', address: 'Gata 1', moveInDate: '2018-01-01', moveOutDate: null }],
    homeowner: { rente: 5, nedbetalingstid: 20, nedbetalingstidAsOf: currentMonthKey(), currentMortgageBalanceAsOf: currentMonthKey(), termingebyr: 0, originalLoanAmount: 2_500_000, ...homeowner }, ...over,
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    await Promise.resolve();
    if (url === '/api/config') return new Response(JSON.stringify({ demoMode: false }));
    if (url !== '/api/data') throw new Error('offline');
    return new Response(JSON.stringify(blob), { headers: { 'X-Data-Rev': '1' } });
  }));
  await act(async () => { root.render(<MemoryRouter><FinanceProvider>{page}</FinanceProvider></MemoryRouter>); await Promise.resolve(); });
  await act(async () => { await vi.advanceTimersByTimeAsync(1_000); });
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('the missing interest on Lønn', () => {
  const link = () => document.querySelector('a[href="/bolig#tax-relief"]');
  it('is named beside the net pay with a link to the field', async () => {
    await show(<SalaryPage />, { startDate: `${YEAR}-01` });
    expect(document.body.textContent).toContain(lp.priorInterestNetPay);
    expect(link()?.textContent).toBe(lp.priorInterestNetPayCta);
  });
  it.each([
    ['the loan is older', { startDate: `${YEAR - 3}-01` }, {}],
    ['the interest is given', { startDate: `${YEAR}-01`, priorLoanInterest: { year: YEAR, amount: 0 } }, {}],
    ['another country has no such deduction here', { startDate: `${YEAR}-01` }, { region: 'generic' }],
    ['the mode has no field for it', { startDate: `${YEAR}-01` }, { housingMode: 'transitioning' }],
  ])('is not named when %s', async (_why, homeowner, over) => {
    await show(<SalaryPage />, homeowner, over);
    expect(document.body.textContent).toContain(t.charts.moneyFlowTitle);
    expect(link()).toBeNull();
  });
});

describe('the mortgage balance on Assets', () => {
  it.each([['serial', true], ['annuity', false]])('of a loan of type %s: says that the term stays = %s', async (loanType, said) => {
    await show(<AssetPage />, { loanType });
    const row = [...document.querySelectorAll('.cursor-pointer')].find(r => r.firstElementChild?.textContent?.startsWith(t.houseDebt)) as HTMLElement;
    act(() => { row.click(); });
    expect(document.querySelector('[role=dialog]')!.textContent.includes(lp.serialBalanceHint)).toBe(said);
  });
});
