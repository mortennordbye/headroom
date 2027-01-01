// @vitest-environment happy-dom
// The dialogs for pension from abroad save on the live list: rows and fields
// that another client changed while a dialog was open keep the new figures.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { FinanceProvider, useFinance } from '../context/FinanceContext';
import ForeignPensionCard from '../components/ForeignPensionCard';
import AssetPage from './AssetPage';
import { translations } from '../i18n/translations';
import type { ForeignPension } from '../lib/foreignPension';
import { fullFixture } from '../../mcp/fixture';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const row = (name: string, amount: number, over: Partial<ForeignPension> = {}): ForeignPension => ({
  id: name.toLowerCase(), name, country: 'USA', kind: 'account', amount, startAge: 67, growthRate: 5, payoutYears: 10, tax: 'pension', ...over,
});
const AAA = row('AAA', 100_000);
const BBB = row('BBB', 200_000);
const CCC = row('CCC', 300_000);

let latest: ReturnType<typeof useFinance>;
function Probe() {
  const ctx = useFinance();
  useEffect(() => { latest = ctx; });
  return <ForeignPensionCard rows={ctx.pension.foreignPensions ?? []} readOnly={false} />;
}

let server: { blob: Record<string, unknown>; rev: number };
const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
  await Promise.resolve();
  const headers = () => new Headers({ 'X-Data-Rev': String(server.rev) });
  if (url === '/api/config') return new Response(JSON.stringify({ demoMode: false }));
  if (url !== '/api/data') throw new Error('offline');
  if (init?.method === 'HEAD') return new Response(null, { headers: headers() });
  if (init?.method === 'POST') {
    server = { blob: JSON.parse(init.body as string), rev: server.rev + 1 };
    return new Response(JSON.stringify({ ok: true, rev: server.rev }), { headers: headers() });
  }
  return new Response(JSON.stringify(server.blob), { headers: headers() });
});
const blobWith = (foreignPensions: ForeignPension[]) => {
  const b = fullFixture();
  return { ...b, lang: 'nb', pension: { ...b.pension!, foreignPensions } } as unknown as Record<string, unknown>;
};
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(3_000); });
/** Another client saves this list, and this window picks it up. */
const remote = async (foreignPensions: ForeignPension[]) => {
  server = { blob: { ...server.blob, pension: { ...(server.blob.pension as object), foreignPensions } }, rev: server.rev + 1 };
  act(() => { window.dispatchEvent(new Event('focus')); });
  await settle();
  expect(latest.pension.foreignPensions).toEqual(foreignPensions);
};

let root: Root;
let host: HTMLDivElement;
const start = async (page: 'assets' | 'card', rows: ForeignPension[]) => {
  server = { blob: blobWith(rows), rev: 1 };
  await act(async () => {
    root.render(<MemoryRouter><FinanceProvider><Probe />{page === 'assets' && <AssetPage />}</FinanceProvider></MemoryRouter>);
    await Promise.resolve();
  });
  await settle();
};
const click = (el: Element | null | undefined) => act(() => { (el as HTMLElement).click(); });
const dialog = () => document.querySelector('[role=dialog]')!;
const button = (label: string, within: ParentNode = document) =>
  [...within.querySelectorAll('button')].filter(b => b.getAttribute('aria-label') === label || b.textContent?.trim() === label).at(-1);
const input = (label: string) => {
  const l = [...dialog().querySelectorAll('label')].find(x => x.textContent?.trim() === label)!;
  return document.getElementById(l.htmlFor) as HTMLInputElement;
};
const type = (el: HTMLInputElement, value: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
});
const save = async () => { click(button(t.save, dialog())); await settle(); };
/** The Assets row's own edit button: the last one with that name. */
const openOnAssets = (name: string) => {
  const box = document.querySelector('[data-tour=pension]')!;
  const label = [...box.querySelectorAll('*')].find(e => e.children.length === 0 && e.textContent === name)!;
  let at: Element = label;
  while (!at.querySelector('button')) at = at.parentElement!;
  click(at.matches('button') ? at : at.querySelector('button'));
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('fetch', fetchMock);
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const moved = [{ ...AAA, amount: 150_000 }, { ...BBB, amount: 250_000 }, CCC];

describe('the balance dialog on Assets', () => {
  it.each([[undefined, 150_000], ['175000', 175_000]])('typed %s: AAA ends at %i, BBB and CCC stay as the other client left them', async (typed, amount) => {
    await start('assets', [AAA, BBB]);
    openOnAssets('AAA');
    expect(input(t.foreignPension.amount).value).toBe('100000');
    await remote(moved);
    if (typed) type(input(t.foreignPension.amount), typed);
    await save();
    expect(latest.pension.foreignPensions).toEqual([{ ...AAA, amount }, moved[1], CCC]);
  });

  it('does not bring back a row that is gone, and says so', async () => {
    await start('assets', [AAA, BBB]);
    openOnAssets('AAA');
    await remote([BBB]);
    type(input(t.foreignPension.amount), '175000');
    await save();
    expect(latest.pension.foreignPensions).toEqual([BBB]);
    expect(dialog().textContent).toContain(t.foreignPension.rowGone);
    expect(latest.touched).not.toContain('pension.foreignPensions.aaa.amount');
  });
});

describe('the dialog on Pension', () => {
  it('writes only the fields the user changed', async () => {
    await start('card', [{ ...AAA, currency: 'USD' }, BBB]);
    click(button(`${t.edit}: AAA`));
    // The other client also moves the return, clears the currency and marks the wealth tax.
    const live = [{ ...AAA, amount: 150_000, growthRate: 4, inWealthTax: true }, moved[1], CCC];
    await remote(live);
    type(input(t.foreignPension.payoutYears), '15');
    await save();
    expect(latest.pension.foreignPensions).toEqual([{ ...live[0], payoutYears: 15 }, moved[1], CCC]);
  });

  it('does not bring back a row that is gone, and says so', async () => {
    await start('card', [AAA, BBB]);
    click(button(`${t.edit}: AAA`));
    await remote([BBB]);
    type(input(t.foreignPension.amount), '175000');
    await save();
    expect(latest.pension.foreignPensions).toEqual([BBB]);
    expect(dialog().textContent).toContain(t.foreignPension.rowGone);
    click(button(t.cancel, dialog()));
    expect(document.querySelector('[role=dialog]')).toBeNull();
  });

  it('adds to and deletes from the live list', async () => {
    await start('card', [AAA, BBB]);
    click(button(t.foreignPension.add));
    await remote(moved);
    type(input(t.foreignPension.name), 'DDD');
    type(input(t.foreignPension.country), 'Canada');
    type(input(t.foreignPension.amount), '5');
    await save();
    expect(latest.pension.foreignPensions).toEqual([...moved, { ...row('DDD', 5), id: expect.any(String), country: 'Canada' }]);
    click(button(`${t.delete}: AAA`));
    const later = [moved[0], { ...BBB, amount: 260_000 }];
    await remote(later);
    click(button(t.delete, dialog()));
    await settle();
    expect(latest.pension.foreignPensions).toEqual([later[1]]);
  });
});
