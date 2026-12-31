import { describe, it, expect } from 'vitest';
import { matchesTransferRule, matchesTransferAccount, excludedTransferIds, type TransferRule } from './transferRules';
import type { DailyTransaction } from '../context/FinanceContext';
import { isSpend } from './spend';

const rules: TransferRule[] = [
  { id: '1', match: 'Til:98765432101' },
  { id: '2', match: 'MORROW BANK' },
  { id: '3', match: '5555.66' },
];

describe('matchesTransferRule', () => {
  it('matches a rule as a case-insensitive substring of merchant+description', () => {
    expect(matchesTransferRule({ description: 'Til:98765432101' }, rules)).toBe(true);
    expect(matchesTransferRule({ description: 'til: morrow bank asa betalt' }, rules)).toBe(true);
    expect(matchesTransferRule({ description: 'Til: 5555.66.77777 Betalt: 10.07.26' }, rules)).toBe(true);
    expect(matchesTransferRule({ merchant: 'MORROW BANK ASA', description: '' }, rules)).toBe(true);
  });

  it('returns false when nothing matches', () => {
    expect(matchesTransferRule({ description: 'REMA 1000 SENTRUM' }, rules)).toBe(false);
    expect(matchesTransferRule({ merchant: 'Trustly Norway AS', description: '' }, rules)).toBe(false);
  });

  it('ignores blank matches and empty rule sets', () => {
    expect(matchesTransferRule({ description: 'anything' }, [{ id: 'a', match: '   ' }])).toBe(false);
    expect(matchesTransferRule({ description: 'anything' }, [])).toBe(false);
  });
});

describe('matchesTransferAccount', () => {
  const own: TransferRule[] = [{ id: 'o', match: '1234.56.78903' }, { id: 't', match: 'Trustly' }];

  it('matches a rule that is an account number against the other account, dots or not', () => {
    expect(matchesTransferAccount({ counterpartyAccountNumber: '12345678903' }, own)).toBe(true);
    expect(matchesTransferAccount({ counterpartyAccountNumber: '1234.56.78903' }, [{ id: 'x', match: '12345678903' }])).toBe(true);
  });

  it('matches the same account written as a Norwegian IBAN on either side', () => {
    expect(matchesTransferAccount({ counterpartyAccountNumber: 'NO1212345678903' }, own)).toBe(true);
    expect(matchesTransferAccount({ counterpartyAccountNumber: '12345678903' }, [{ id: 'i', match: 'NO12 1234 5678 903' }])).toBe(true);
  });

  it('needs a whole 11-digit number on both sides', () => {
    expect(matchesTransferAccount({ counterpartyAccountNumber: '11112222333' }, own)).toBe(false);
    expect(matchesTransferAccount({ counterpartyAccountNumber: undefined }, own)).toBe(false);
    expect(matchesTransferAccount({ counterpartyAccountNumber: '12345678903' }, [{ id: 'p', match: '1234.56' }])).toBe(false);
  });
});

describe('excludedTransferIds', () => {
  const txs: DailyTransaction[] = [
    { id: 'a', date: '2026-06-01', description: 'REMA 1000', amount: 500, kind: 'expense' },
    { id: 'b', date: '2026-06-02', description: 'Til: MORROW BANK ASA', amount: 9000, kind: 'expense' },
    // An auto-detected pair: equal amount, opposite kind, different accounts, same day.
    { id: 'c', date: '2026-06-03', description: 'Overføring', amount: 3000, kind: 'expense', account: 'acc1' },
    { id: 'd', date: '2026-06-03', description: 'Innskudd', amount: 3000, kind: 'income', account: 'acc2' },
  ];

  it('combines rule matches with auto-detected transfer pairs', () => {
    const ids = excludedTransferIds(txs, [{ id: 'r', match: 'MORROW BANK' }]);
    expect(ids.has('b')).toBe(true); // rule-matched one-legged transfer
    expect(ids.has('c')).toBe(true); // auto-detected pair leg
    expect(ids.has('d')).toBe(true); // auto-detected pair leg
    expect(ids.has('a')).toBe(false); // ordinary spend stays
  });

  it('treats money in from an own account named by number as a transfer, not income', () => {
    const rows: DailyTransaction[] = [
      { id: 'in', date: '2026-12-01', description: 'Fra: Account Holder', amount: 8000, kind: 'income', counterpartyAccountNumber: '12345678903' },
      { id: 'pay', date: '2026-12-08', description: 'Fra: Example Employer AS', amount: 50000, kind: 'income', counterpartyAccountNumber: '11112222333' },
    ];
    const ids = excludedTransferIds(rows, [{ id: 'o', match: '1234.56.78903' }]);
    expect(ids.has('in')).toBe(true);
    expect(ids.has('pay')).toBe(false);
    // A text rule still only catches money out.
    expect(excludedTransferIds(rows, [{ id: 't', match: 'Account Holder' }]).has('in')).toBe(false);
  });

  it('returns only auto-detected pairs when there are no rules', () => {
    const ids = excludedTransferIds(txs, []);
    expect(ids.has('c')).toBe(true);
    expect(ids.has('d')).toBe(true);
    expect(ids.has('b')).toBe(false); // no rule → the one-legged move counts as spend
  });

  describe("segment 'notTransfer'", () => {
    const pair = (over: Record<string, Partial<DailyTransaction>> = {}): DailyTransaction[] => [
      { id: 'out', date: '2026-06-03', description: 'Overføring', amount: 3000, kind: 'expense', account: 'acc1', ...over.out },
      { id: 'in', date: '2026-06-03', description: 'Innskudd', amount: 3000, kind: 'income', account: 'acc2', ...over.in },
      { id: 'food', date: '2026-06-04', description: 'REMA 1000', amount: 500, kind: 'expense' },
    ];
    const spend = (txs: DailyTransaction[], ids: Set<string>) =>
      txs.filter((tx) => !ids.has(tx.id) && isSpend(tx)).reduce((sum, tx) => sum + tx.amount, 0);

    it('takes a matched leg out of the transfer set and back into spending', () => {
      const before = pair();
      expect(spend(before, excludedTransferIds(before, []))).toBe(500);
      const after = pair({ out: { segment: 'notTransfer' } });
      const ids = excludedTransferIds(after, []);
      expect(ids.has('out')).toBe(false);
      expect(spend(after, ids)).toBe(3500);
    });

    it('un-pairs the other leg too', () => {
      expect(excludedTransferIds(pair({ out: { segment: 'notTransfer' } }), []).has('in')).toBe(false);
      expect(excludedTransferIds(pair({ in: { segment: 'notTransfer' } }), []).size).toBe(0);
    });

    it('keeps the other leg a transfer when the user marked it so', () => {
      const ids = excludedTransferIds(pair({ out: { segment: 'notTransfer' }, in: { segment: 'transfer' } }), []);
      expect([...ids]).toEqual(['in']);
    });

    it('un-pairs a pair matched by account number', () => {
      const txs = pair({
        out: { accountNumber: '1111.22.33333', counterpartyAccountNumber: '4444.55.66666' },
        in: { accountNumber: '4444.55.66666' },
      });
      expect(excludedTransferIds(txs, []).size).toBe(2);
      expect(excludedTransferIds(txs.map((tx) => (tx.id === 'in' ? { ...tx, segment: 'notTransfer' as const } : tx)), []).size).toBe(0);
    });

    it('keeps the other leg a transfer when a transfer rule matches it', () => {
      const ids = excludedTransferIds(pair({ in: { segment: 'notTransfer' }, out: { description: 'Til: MORROW BANK' } }), [{ id: 'r', match: 'MORROW BANK' }]);
      expect([...ids]).toEqual(['out']);
    });

    it('takes only the marked row out when its legs were ambiguous', () => {
      // Matched by account number, but two equal deposits on the other account:
      // no partner was paired, so the deposits stay as they were.
      const txs: DailyTransaction[] = [
        { id: 'out', date: '2026-06-03', description: 'Overføring', amount: 3000, kind: 'expense', account: 'acc1', accountNumber: '1111.22.33333', counterpartyAccountNumber: '4444.55.66666', segment: 'notTransfer' },
        { id: 'in1', date: '2026-06-03', description: 'Innskudd', amount: 3000, kind: 'income', account: 'acc2', accountNumber: '4444.55.66666' },
        { id: 'in2', date: '2026-06-04', description: 'Innskudd', amount: 3000, kind: 'income', account: 'acc2', accountNumber: '4444.55.66666' },
      ];
      expect(excludedTransferIds(txs, []).size).toBe(0);
      expect(excludedTransferIds(txs.map((tx) => ({ ...tx, segment: undefined })), [])).toEqual(new Set(['out']));
    });

    it('lets a real pair match when a marked row would have made it ambiguous', () => {
      const txs: DailyTransaction[] = [
        { id: 'e', date: '2026-06-03', description: 'Kjøp', amount: 3000, kind: 'expense', account: 'acc1', segment: 'notTransfer' },
        { id: 'e2', date: '2026-06-03', description: 'Overføring', amount: 3000, kind: 'expense', account: 'acc3' },
        { id: 'i', date: '2026-06-03', description: 'Innskudd', amount: 3000, kind: 'income', account: 'acc2' },
      ];
      expect(excludedTransferIds(txs, [])).toEqual(new Set(['e2', 'i']));
    });

    it('beats a transfer rule', () => {
      const txs = [{ id: 'b', date: '2026-06-02', description: 'Til: MORROW BANK ASA', amount: 9000, kind: 'expense' as const, segment: 'notTransfer' as const }];
      expect(excludedTransferIds(txs, [{ id: 'r', match: 'MORROW BANK' }]).size).toBe(0);
    });
  });
});
