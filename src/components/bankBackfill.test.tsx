// @vitest-environment happy-dom
// The bank card's «Fyll inn fra banken»: when it is offered, and what it says after.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DailyTransaction } from '../context/FinanceContext';
import type { OlderRows } from '../lib/bankBackfill';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const b = t.settings.bank.backfill;
const row = (over: Partial<DailyTransaction>): DailyTransaction => ({ id: 'eb-1', date: '2026-02-01', description: 'x', amount: 100, kind: 'expense', ...over });
const ctx = { t, lang: 'nb', dailyTransactions: [] as DailyTransaction[], transferRules: [], applyBankSync: vi.fn() };
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { BankBackfill } = await import('./BankBackfill');

let host: HTMLDivElement;
let root: Root;
const bank = (over: Partial<OlderRows['banks'][number]> = {}): OlderRows['banks'][number] =>
  ({ id: 'a', bank: 'Bank A', state: 'ready', from: null, older: 0, retryAt: null, ...over });
const show = (older: OlderRows) => { act(() => root.render(<BankBackfill olderRows={older} disabled={false} />)); };
const answer = (status: number, body: unknown) => vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))));
const run = () => act(async () => { host.querySelector('button')!.click(); await Promise.resolve(); });

beforeEach(() => {
  ctx.applyBankSync = vi.fn((txs: DailyTransaction[]) => { ctx.dailyTransactions = txs; return Promise.resolve(); });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('BankBackfill', () => {
  it('is not shown when no bank row misses its account', () => {
    show({ missing: 0, banks: [] });
    expect(host.textContent).toBe('');
  });

  it('applies the rows and says how many were filled in, are transfers, and were left alone', async () => {
    const savings = row({ id: 'eb-s', kind: 'income', amount: 5, account: 'a:2', accountNumber: '12345678911' });
    show({ missing: 5, banks: [bank()] });
    const rows = [savings, row({ account: 'a:1', accountNumber: '12345678903', counterpartyAccountNumber: '12345678911' })];
    answer(200, {
      filled: [{ id: 'eb-1', fields: ['account', 'accountNumber', 'counterpartyAccountNumber'] }], uncertain: 3, cards: 2,
      banks: [
        { bank: 'Bank A', status: 'ok', from: '2026-01-02', older: 4, retryAt: null },
        { bank: null, status: 'rateLimited', from: null, older: 0, retryAt: '2026-06-02T10:00:00.000Z' },
      ],
      olderRows: { missing: 4, banks: [bank({ state: 'tooOld' }), bank({ state: 'waiting' })] }, dailyTransactions: rows, rev: 8, prevRev: 7,
    });
    await run();
    expect(ctx.applyBankSync).toHaveBeenCalledWith(rows, 8, 7);
    const text = host.textContent;
    for (const line of [
      b.filled.replace('{n}', '1'), b.transfers.replace('{n}', '1'), b.uncertain.replace('{n}', '3'), b.cards.replace('{n}', '2'),
      b.bankFrom.replace('{bank}', 'Bank A').replace('{date}', '02.01.2026'), b.bankOlder.replace('{n}', '4'),
      b.bankRateLimited.replace('{bank}', t.settings.bank.unknownBank), b.bankRetry.split('{when}')[0], b.undo,
    ]) expect(text).toContain(line);
    expect(text).not.toMatch(/[{}]/);
    // No bank can be asked again now.
    expect(host.querySelector('button')).toBeNull();
  });

  it('has no button while no bank can answer, and says why', () => {
    show({ missing: 2, banks: [bank({ state: 'tooOld', from: '2026-03-01', older: 2 })] });
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).toContain(b.bankTooOld.replace('{bank}', 'Bank A').replace('{date}', '01.03.2026'));
    show({ missing: 2, banks: [bank({ state: 'waiting', retryAt: '2026-06-02T10:00:00.000Z' })] });
    expect(host.querySelector('button')).toBeNull();
    expect(host.textContent).toContain(b.bankWaiting.replace('{bank}', 'Bank A').split('{when}')[0]);
    // One bank that can be asked is enough.
    show({ missing: 2, banks: [bank({ state: 'waiting', retryAt: '2026-06-02T10:00:00.000Z' }), bank({ id: 'b' })] });
    expect(host.querySelector('button')).not.toBeNull();
  });

  it('says that the consent expired, or that nothing changed', async () => {
    show({ missing: 1, banks: [bank()] });
    answer(409, { error: 'consent expired', needsRelink: true });
    await run();
    expect(host.textContent).toContain(t.settings.bank.needsRelink);
    answer(500, { error: 'boom' });
    await run();
    expect(host.textContent).toContain(b.error);
    expect(ctx.applyBankSync).not.toHaveBeenCalled();
  });
});
