import { describe, it, expect } from 'vitest';
import type { DailyTransaction } from '../context/FinanceContext';
import { newTransferCount, numberlessAccounts, rowsMissingAccount } from './bankBackfill';

const row = (over: Partial<DailyTransaction>): DailyTransaction => ({ id: 'eb-1', date: '2026-02-01', description: 'x', amount: 100, kind: 'expense', ...over });

describe('rowsMissingAccount', () => {
  it('counts bank rows with no account, or with an account that has a number they miss', () => {
    const numberless = numberlessAccounts([{ accounts: [{ key: 'a:none', iban: null }, { key: 'a:1', iban: '12345678903' }] }, {}]);
    const rows = [
      row({ id: 'eb-1' }), row({ id: 'eb-2', account: 'a:1' }), row({ id: 'eb-3', account: 'gone:1' }),
      row({ id: 'eb-4', account: 'a:1', accountNumber: '12345678903' }), row({ id: 'eb-5', account: 'a:none' }),
      row({ id: 'eb-6', account: 'a:1', accountType: 'LOAN' }), row({ id: 'manual' }),
    ];
    expect(rowsMissingAccount(rows, numberless).map((t) => t.id)).toEqual(['eb-1', 'eb-2', 'eb-3']);
  });
});

describe('newTransferCount', () => {
  const own = { account: 'a:1', accountNumber: '12345678903' };
  const savings = row({ id: 'eb-s', kind: 'income', amount: 5, account: 'a:2', accountNumber: '12345678911' });
  it('counts only the rows that were not transfers before', () => {
    const after = [
      savings,
      row({ id: 'eb-new', ...own, counterpartyAccountNumber: '12345678911' }),
      row({ id: 'eb-marked', ...own, counterpartyAccountNumber: '12345678911', segment: 'transfer' }),
      row({ id: 'eb-shop', ...own }),
    ];
    const filled = after.slice(1).map((t) => ({ id: t.id, fields: ['accountNumber', 'counterpartyAccountNumber'] as ('accountNumber' | 'counterpartyAccountNumber')[] }));
    expect(newTransferCount({ dailyTransactions: after, filled }, [])).toBe(1);
    expect(newTransferCount({ dailyTransactions: after, filled: [] }, [])).toBe(0);
    expect(after[1].accountNumber).toBe('12345678903');
  });
});
