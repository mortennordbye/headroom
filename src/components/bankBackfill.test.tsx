// @vitest-environment happy-dom
// The bank card's «Fyll inn fra banken»: when it is offered, and what it says after.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { DailyTransaction } from '../context/FinanceContext';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const b = t.settings.bank.backfill;
const row = (over: Partial<DailyTransaction>): DailyTransaction => ({ id: 'eb-1', date: '2026-02-01', description: 'x', amount: 100, kind: 'expense', ...over });
const ctx = { t, dailyTransactions: [] as DailyTransaction[], transferRules: [], applyBankSync: vi.fn() };
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));
const { BankBackfill } = await import('./BankBackfill');

let host: HTMLDivElement;
let root: Root;
const connections = [{ accounts: [{ key: 'a:1', iban: '12345678903' }] }];
const show = (rows: DailyTransaction[]) => { ctx.dailyTransactions = rows; act(() => root.render(<BankBackfill connections={connections} disabled={false} />)); };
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
    show([row({ account: 'a:1', accountNumber: '12345678903' }), row({ id: 'manual' })]);
    expect(host.textContent).toBe('');
  });

  it('applies the rows and says how many were filled in, are transfers, and are uncertain', async () => {
    const savings = row({ id: 'eb-s', kind: 'income', amount: 5, account: 'a:2', accountNumber: '12345678911' });
    show([savings, row({})]);
    const rows = [savings, row({ account: 'a:1', accountNumber: '12345678903', counterpartyAccountNumber: '12345678911' })];
    answer(200, {
      filled: [{ id: 'eb-1', fields: ['account', 'accountNumber', 'counterpartyAccountNumber'] }], uncertain: 3,
      banks: [{ bank: 'Bank A', status: 'ok', from: '2026-01-02' }, { bank: null, status: 'rateLimited', from: null }],
      dailyTransactions: rows, rev: 8, prevRev: 7,
    });
    await run();
    expect(ctx.applyBankSync).toHaveBeenCalledWith(rows, 8, 7);
    const text = host.textContent;
    for (const line of [
      b.filled.replace('{n}', '1'), b.transfers.replace('{n}', '1'), b.uncertain.replace('{n}', '3'),
      b.bankFrom.replace('{bank}', 'Bank A').replace('{date}', '02.01.2026'), b.bankRateLimited.replace('{bank}', t.settings.bank.unknownBank), b.undo,
    ]) expect(text).toContain(line);
  });

  it('says that the consent expired, or that nothing changed', async () => {
    show([row({})]);
    answer(409, { error: 'consent expired', needsRelink: true });
    await run();
    expect(host.textContent).toContain(t.settings.bank.needsRelink);
    answer(500, { error: 'boom' });
    await run();
    expect(host.textContent).toContain(b.error);
    expect(ctx.applyBankSync).not.toHaveBeenCalled();
  });
});
