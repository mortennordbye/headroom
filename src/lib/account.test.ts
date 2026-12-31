import { describe, it, expect } from 'vitest';
import { accountGroupLabel, accountGroupKey, connectedAccountNamed, savingsAccountNumbers } from './account';
import type { DailyTransaction, Saving } from '../context/FinanceContext';

function tx(overrides: Partial<DailyTransaction>): DailyTransaction {
  return { id: '1', date: '2026-01-01', description: 'x', amount: -100, ...overrides };
}

describe('accountGroupLabel', () => {
  it('prefers the custom label, then the account name, then the bank', () => {
    expect(accountGroupLabel(tx({ account: 'acc1', accountName: 'Brukskonto', bank: 'DNB' }), { acc1: 'My Account' }))
      .toBe('My Account');
    expect(accountGroupLabel(tx({ account: 'acc1', accountName: 'Brukskonto', bank: 'DNB' }), {}))
      .toBe('Brukskonto');
    expect(accountGroupLabel(tx({ account: 'acc1', bank: 'DNB' }), {}))
      .toBe('DNB');
  });

  it('returns null for manual rows with no connected account', () => {
    expect(accountGroupLabel(tx({}), { acc1: 'My Account' })).toBeNull();
  });
});

describe('accountGroupKey', () => {
  it('groups by custom label when set, else by the account id', () => {
    expect(accountGroupKey(tx({ account: 'acc1' }), { acc1: 'Shared Label' })).toBe('Shared Label');
    expect(accountGroupKey(tx({ account: 'acc1' }), {})).toBe('acc1');
    expect(accountGroupKey(tx({ account: 'acc2' }), { acc1: 'Shared Label' })).toBe('acc2');
  });

  it('returns null for manual rows with no connected account', () => {
    expect(accountGroupKey(tx({}), {})).toBeNull();
  });
});

describe('connectedAccountNamed', () => {
  // Fictitious numbers with a valid MOD11 control digit.
  const rows = [
    tx({ id: 'a', account: 'k1', accountName: 'Sparekonto', accountNumber: '1234.56.78903' }),
    tx({ id: 'b', account: 'k1', accountName: 'Sparekonto', accountNumber: '12345678903' }),
    tx({ id: 'c', account: 'k2', accountName: 'Brukskonto', accountNumber: '97100512347' }),
    tx({ id: 'd', account: 'k3', accountName: 'Feil', accountNumber: '12345678901' }),
  ];

  it('finds the account by its name, case and spacing ignored', () => {
    expect(connectedAccountNamed(rows, {}, ' sparekonto ')).toEqual({ label: 'Sparekonto', accountNumber: '12345678903' });
    expect(connectedAccountNamed(rows, { k2: 'Ferie konto' }, 'Ferie  Konto')).toEqual({ label: 'Ferie konto', accountNumber: '97100512347' });
  });

  it('gives null for no match, an invalid number, or a name on two accounts', () => {
    expect(connectedAccountNamed(rows, {}, 'Buffer')).toBeNull();
    expect(connectedAccountNamed(rows, {}, 'Feil')).toBeNull();
    expect(connectedAccountNamed(rows, {}, '')).toBeNull();
    expect(connectedAccountNamed(rows, { k1: 'Felles', k2: 'Felles' }, 'Felles')).toBeNull();
  });
});

describe('savingsAccountNumbers', () => {
  const saving = (id: string, over: Partial<Saving>): Saving => ({ id, name: id, amount: 1, destinationKind: 'bufferAccount', ...over });
  it('lists the accounts of the savings, then the connected savings accounts, each number once', () => {
    const accounts = [{ id: 'a1', name: 'Ferie', balance: 0 }, { id: 'a2', name: 'Hytte', balance: 0 }, { id: 'a3', name: 'Uten nummer', balance: 0 }];
    const savings = [
      saving('Buffer', { accountNumber: '12345678903' }), saving('Tur', { destinationKind: 'savingsAccount', savingsAccountId: 'a1', accountNumber: '12345678911' }),
      saving('Dobbel', { accountNumber: '12345678903' }), saving('Uten', {}),
    ];
    const rows = [tx({ account: 'k1', accountName: 'Hytte', accountNumber: '97100512347' }), tx({ account: 'k2', accountName: 'Ferie', accountNumber: '12345678911' })];
    expect(savingsAccountNumbers(savings, accounts, rows, {})).toEqual([
      { accountNumber: '12345678903', label: 'Buffer' }, { accountNumber: '12345678911', label: 'Ferie' }, { accountNumber: '97100512347', label: 'Hytte' },
    ]);
  });
});
