import { describe, it, expect } from 'vitest';
import { findInternalTransferIds, findInternalTransfers, formatAccountNumber, normalizeAccountNumber, parseAccountNumber } from './transfers';
import type { DailyTransaction } from '../context/FinanceContext';

const tx = (o: Partial<DailyTransaction>): DailyTransaction => ({
  id: Math.random().toString(36).slice(2), date: '2026-07-05', description: 'x', amount: 100, kind: 'expense', ...o,
});

describe('findInternalTransferIds', () => {
  it('matches an opposite-kind equal-amount pair across two accounts within the window', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'B', kind: 'income', amount: 5000, date: '2026-07-06' });
    const ids = findInternalTransferIds([out, inn]);
    expect(ids.has('e1')).toBe(true);
    expect(ids.has('i1')).toBe(true);
  });

  it('ignores a pair on the same account (not a transfer between two accounts)', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'A', kind: 'income', amount: 5000, date: '2026-07-05' });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('matches the same amount in one other currency, booked at two rates', () => {
    const fx = { originalAmount: 100, originalCurrency: 'EUR' };
    const out = tx({ id: 'e1', account: 'A', amount: 1050, ...fx });
    expect(findInternalTransferIds([out, tx({ id: 'i1', account: 'B', kind: 'income', amount: 1062.5, date: '2026-07-06', ...fx })]).size).toBe(2);
    expect(findInternalTransferIds([out, tx({ id: 'i1', account: 'B', kind: 'income', amount: 700, ...fx, originalCurrency: 'USD' })]).size).toBe(0);
  });

  it('ignores amounts that differ', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000 });
    const inn = tx({ id: 'i1', account: 'B', kind: 'income', amount: 5001 });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('ignores pairs outside the date window', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-01' });
    const inn = tx({ id: 'i1', account: 'B', kind: 'income', amount: 5000, date: '2026-07-10' });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('skips ambiguous matches (two equal-amount incomes for one expense)', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const i1 = tx({ id: 'i1', account: 'B', kind: 'income', amount: 5000, date: '2026-07-05' });
    const i2 = tx({ id: 'i2', account: 'C', kind: 'income', amount: 5000, date: '2026-07-06' });
    expect(findInternalTransferIds([out, i1, i2]).size).toBe(0);
  });

  it('requires both legs to come from a connected account (manual rows never match)', () => {
    const out = tx({ id: 'e1', kind: 'expense', amount: 5000, date: '2026-07-05' }); // no account
    const inn = tx({ id: 'i1', account: 'B', kind: 'income', amount: 5000, date: '2026-07-05' });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('matches two independent transfers without cross-claiming income legs', () => {
    const rows = [
      tx({ id: 'e1', account: 'A', kind: 'expense', amount: 1000, date: '2026-07-05' }),
      tx({ id: 'i1', account: 'B', kind: 'income', amount: 1000, date: '2026-07-05' }),
      tx({ id: 'e2', account: 'A', kind: 'expense', amount: 2000, date: '2026-07-08' }),
      tx({ id: 'i2', account: 'B', kind: 'income', amount: 2000, date: '2026-07-08' }),
    ];
    const ids = findInternalTransferIds(rows);
    expect([...ids].sort()).toEqual(['e1', 'e2', 'i1', 'i2']);
  });
});

// Fictitious account numbers (not real accounts).
const OWN_A = '11112233333';
const OWN_B = '44445566666';

describe('parseAccountNumber', () => {
  it('accepts the usual spellings of a valid number and returns its 11 digits', () => {
    for (const raw of ['12345678903', '1234.56.78903', '1234 56 78903', ' 1234-56-78903 ', 'NO71 1234 5678 903', 'no7112345678903']) {
      expect(parseAccountNumber(raw), raw).toBe('12345678903');
    }
  });

  it('accepts a foreign IBAN that passes the mod-97 check, as one string', () => {
    expect(parseAccountNumber('SE45 5000 0000 0583 9825 7466')).toBe('SE4550000000058398257466');
    expect(parseAccountNumber('de89 3704 0044 0532 0130 00')).toBe('DE89370400440532013000');
  });

  it('rejects a wrong control digit, wrong IBAN check digits, a wrong length and anything else', () => {
    for (const raw of [
      '12345678901', '1234567890', '123456789030', 'abcd.ef.ghijk', '', undefined,
      'NO93 1234 5678 903', // IBAN check digits wrong
      'NO28 1234 5678 901', // IBAN check digits right, but the BBAN fails MOD11
      'SE46 5000 0000 0583 9825 7466', 'DE89370400440532013001',
    ]) {
      expect(parseAccountNumber(raw), String(raw)).toBeNull();
    }
  });

  it('formats 11 digits the Norwegian way and an IBAN in groups of four', () => {
    expect(formatAccountNumber('12345678903')).toBe('1234.56.78903');
    expect(formatAccountNumber('SE4550000000058398257466')).toBe('SE45 5000 0000 0583 9825 7466');
  });

  it('formats a non-string from an imported blob as empty, without throwing', () => {
    expect(formatAccountNumber(12345678903 as unknown as string)).toBe('');
    expect(formatAccountNumber(null as unknown as string)).toBe('');
  });

  it('rejects the all-zero number, which passes MOD11', () => {
    for (const raw of ['00000000000', '0000.00.00000', 'NO1300000000000']) expect(parseAccountNumber(raw), raw).toBeNull();
  });
});

describe('normalizeAccountNumber', () => {
  it('reduces a Norwegian IBAN to its 11-digit BBAN', () => {
    expect(normalizeAccountNumber('NO12 4444 5566 666')).toBe(OWN_B);
    expect(normalizeAccountNumber('no1244445566666')).toBe(OWN_B);
  });

  it('strips formatting from a BBAN and keeps foreign IBANs whole', () => {
    expect(normalizeAccountNumber('4444.55.66666')).toBe(OWN_B);
    expect(normalizeAccountNumber('SE45 5000 0000 0583 9825 7466')).toBe('SE4550000000058398257466');
  });

  it('returns empty for missing input', () => {
    expect(normalizeAccountNumber(undefined)).toBe('');
    expect(normalizeAccountNumber('  ')).toBe('');
  });
});

describe('findInternalTransferIds own-account matching', () => {
  it('marks a payment to one of the own accounts even when the amounts differ', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000 });
    const inn = tx({ id: 'i1', account: 'B', accountNumber: `NO12${OWN_B}`, counterpartyAccountNumber: `NO99${OWN_A}`, kind: 'income', amount: 4990 });
    expect([...findInternalTransferIds([out, inn])].sort()).toEqual(['e1', 'i1']);
  });

  it('resolves a pair the amount matcher finds ambiguous', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000 });
    const i1 = tx({ id: 'i1', account: 'B', accountNumber: OWN_B, counterpartyAccountNumber: OWN_A, kind: 'income', amount: 5000 });
    const i2 = tx({ id: 'i2', account: 'C', kind: 'income', amount: 5000, description: 'Refund' });
    expect([...findInternalTransferIds([out, i1, i2])].sort()).toEqual(['e1', 'i1']);
  });

  it('marks the leg whose counterparty is own even when the other leg is outside the window', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-01' });
    const other = tx({ id: 'x1', account: 'B', accountNumber: OWN_B, kind: 'expense', amount: 300, date: '2026-07-01' });
    expect([...findInternalTransferIds([out, other])]).toEqual(['e1']);
  });

  it('leaves payments to accounts that are not the user\'s alone', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: '99998877777', kind: 'expense', amount: 5000 });
    expect(findInternalTransferIds([out]).size).toBe(0);
  });

  it('ignores a counterparty equal to the row\'s own account', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_A, kind: 'expense', amount: 5000 });
    expect(findInternalTransferIds([out]).size).toBe(0);
  });

  it('ignores manual rows (no connected account) even with a matching number', () => {
    const own = tx({ id: 'x1', account: 'B', accountNumber: OWN_B, kind: 'expense', amount: 1 });
    const manual = tx({ id: 'm1', counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000 });
    expect(findInternalTransferIds([own, manual]).size).toBe(0);
  });

  it('nets the partner leg that carries no counterparty number (debit side known)', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'B', accountNumber: OWN_B, kind: 'income', amount: 5000, date: '2026-07-06' });
    // An equal income on a third account would make the amount matcher give up;
    // the number names B, so the B leg is still found.
    const other = tx({ id: 'i2', account: 'C', accountNumber: '77778899999', kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, inn, other])].sort()).toEqual(['e1', 'i1']);
  });

  it('nets the partner leg that carries no counterparty number (credit side known)', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const other = tx({ id: 'e2', account: 'C', accountNumber: '77778899999', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'B', accountNumber: OWN_B, counterpartyAccountNumber: `NO12${OWN_A}`, kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, other, inn])].sort()).toEqual(['e1', 'i1']);
  });

  it('does not take a payment from someone else as the partner leg', () => {
    // A → B is synced on A only; B shows an equal gift from a third party.
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const own = tx({ id: 'x1', account: 'B', accountNumber: OWN_B, kind: 'expense', amount: 1, date: '2026-07-01' });
    const gift = tx({ id: 'g1', account: 'B', accountNumber: OWN_B, counterpartyAccountNumber: '99998877777', kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, own, gift])]).toEqual(['e1']);
  });

  it('never starts a match from a row without its own account number (loan account)', () => {
    // Checking pays a linked loan account. The loan account's rows carry no
    // accountNumber; its incoming instalment names the checking account.
    const pay = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const loanIn = tx({ id: 'l1', account: 'L', counterpartyAccountNumber: OWN_A, kind: 'income', amount: 5000, date: '2026-07-05' });
    // A third-account income keeps the amount matcher out of it (ambiguous).
    const other = tx({ id: 'i2', account: 'C', kind: 'income', amount: 5000, date: '2026-07-05' });
    expect(findInternalTransferIds([pay, loanIn, other]).size).toBe(0);
  });

  it('leaves the partner alone when two rows on the named account could be it', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const i1 = tx({ id: 'i1', account: 'B', accountNumber: OWN_B, kind: 'income', amount: 5000, date: '2026-07-05' });
    const i2 = tx({ id: 'i2', account: 'B', accountNumber: OWN_B, kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, i1, i2])]).toEqual(['e1']);
  });
});

describe('findInternalTransferIds with loan and card accounts', () => {
  it('does not net a checking-to-loan payment by equal amount', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'L', accountType: 'LOAN', kind: 'income', amount: 5000, date: '2026-07-05' });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('nets a checking-to-card payment by equal amount', () => {
    const out = tx({ id: 'e1', account: 'A', accountType: 'CACC', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const inn = tx({ id: 'i1', account: 'C', accountType: 'CARD', kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, inn])].sort()).toEqual(['e1', 'i1']);
  });

  it('does not net a checking-to-loan payment by account number', () => {
    // A loan row stamped with its number before the type was known: the number
    // never joins the own set, so the payment naming it stays spending.
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000 });
    const inn = tx({ id: 'i1', account: 'L', accountNumber: OWN_B, accountType: 'LOAN', kind: 'income', amount: 5000 });
    expect(findInternalTransferIds([out, inn]).size).toBe(0);
  });

  it('nets a checking-to-card payment by account number, whatever the amounts', () => {
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000 });
    const inn = tx({ id: 'i1', account: 'C', accountNumber: OWN_B, counterpartyAccountNumber: OWN_A, accountType: 'CARD', kind: 'income', amount: 4999 });
    expect([...findInternalTransferIds([out, inn])].sort()).toEqual(['e1', 'i1']);
  });

  // The bill is paid to the card issuer's collection account, so the payment out
  // names that account, while the row on the card names the paying account.
  const billOut = { account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: '99998877777', kind: 'expense', amount: 5000, date: '2026-07-05' } as const;
  const billIn = { account: 'C', accountNumber: OWN_B, counterpartyAccountNumber: OWN_A, accountType: 'CARD', kind: 'income', amount: 5000, date: '2026-07-06' } as const;

  it('nets a card bill paid through the issuer\'s collection account', () => {
    const { ids, partner } = findInternalTransfers([tx({ id: 'e1', ...billOut }), tx({ id: 'i1', ...billIn })]);
    expect([...ids].sort()).toEqual(['e1', 'i1']);
    expect(partner.get('e1')).toBe('i1');
  });

  it('leaves the payments alone when two of them could be the card bill', () => {
    const gift = tx({ id: 'e2', ...billOut, counterpartyAccountNumber: '99998866666' });
    expect([...findInternalTransferIds([tx({ id: 'e1', ...billOut }), gift, tx({ id: 'i1', ...billIn })])]).toEqual(['i1']);
  });

  it('never takes a payment into a loan account as the card bill', () => {
    const loanNumber = '99998877777';
    const loanRow = tx({ id: 'l1', account: 'L', accountNumber: loanNumber, accountType: 'LOAN', kind: 'income', amount: 10, date: '2026-06-01' });
    const loanPayment = tx({ id: 'e1', ...billOut, counterpartyAccountNumber: loanNumber });
    expect([...findInternalTransferIds([loanRow, loanPayment, tx({ id: 'i1', ...billIn })])]).toEqual(['i1']);
  });

  it('takes the payment that names the card over one to another account', () => {
    const gift = tx({ id: 'e1', ...billOut });
    const direct = tx({ id: 'e2', ...billOut, counterpartyAccountNumber: OWN_B });
    expect([...findInternalTransferIds([gift, direct, tx({ id: 'i1', ...billIn })])].sort()).toEqual(['e2', 'i1']);
  });

  it('treats an untyped row as on a loan account when another row of that account is typed', () => {
    const out = tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' });
    const legacy = tx({ id: 'i1', account: 'L', kind: 'income', amount: 5000, date: '2026-07-05' });
    const later = tx({ id: 'i2', account: 'L', accountType: 'LOAN', kind: 'income', amount: 5000, date: '2026-08-05' });
    expect(findInternalTransferIds([out, legacy, later]).size).toBe(0);
  });

  it('takes a card row synced before numbers were stamped as the partner leg, by its account', () => {
    // The card's old row has no number; a newer row of the same card carries it.
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const old = tx({ id: 'i1', account: 'C', accountType: 'CARD', kind: 'income', amount: 5000, date: '2026-07-06' });
    const newer = tx({ id: 'c2', account: 'C', accountNumber: OWN_B, accountType: 'CARD', kind: 'expense', amount: 300, date: '2026-08-01' });
    expect([...findInternalTransferIds([out, old, newer])].sort()).toEqual(['e1', 'i1']);
  });

  it('nets a loan payout into checking (money out of the loan account)', () => {
    const payout = tx({ id: 'l1', account: 'L', accountType: 'LOAN', kind: 'expense', amount: 50000, date: '2026-07-05' });
    const deposit = tx({ id: 'i1', account: 'A', accountType: 'CACC', kind: 'income', amount: 50000, date: '2026-07-05' });
    expect([...findInternalTransferIds([payout, deposit])].sort()).toEqual(['i1', 'l1']);
  });

  it('leaves both moves alone when a loan payment and a savings move share amount and day', () => {
    // Same day: 5000 to the loan and 5000 to savings. Either expense could be
    // either income, so nothing is guessed and the savings move is not paired
    // with the loan payment.
    const rows = [
      tx({ id: 'e1', account: 'A', accountType: 'CACC', kind: 'expense', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'e2', account: 'A', accountType: 'CACC', kind: 'expense', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'l1', account: 'L', accountType: 'LOAN', kind: 'income', amount: 5000, date: '2026-07-05' }),
      tx({ id: 's1', account: 'S', accountType: 'SVGS', kind: 'income', amount: 5000, date: '2026-07-05' }),
    ];
    expect(findInternalTransferIds(rows).size).toBe(0);
  });

  it('does not pair an income that two expenses on other accounts could match', () => {
    const rows = [
      tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'e2', account: 'B', kind: 'expense', amount: 5000, date: '2026-07-06' }),
      tx({ id: 'i1', account: 'C', kind: 'income', amount: 5000, date: '2026-07-05' }),
    ];
    expect(findInternalTransferIds(rows).size).toBe(0);
  });

  it('finds an unnumbered partner leg on any account key that carries the number', () => {
    // A re-link gave the card account a new row key; the old row sits on the
    // first key, and both keys carry the same number on newer rows.
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const k1 = tx({ id: 'c1', account: 'C1', accountNumber: OWN_B, kind: 'expense', amount: 10, date: '2026-08-01' });
    const k2 = tx({ id: 'c2', account: 'C2', accountNumber: OWN_B, kind: 'expense', amount: 20, date: '2026-08-02' });
    const old = tx({ id: 'i1', account: 'C2', kind: 'income', amount: 5000, date: '2026-07-06' });
    expect([...findInternalTransferIds([out, k1, k2, old])].sort()).toEqual(['e1', 'i1']);
  });

  it('pairs two same-amount moves a few days apart, one after the other', () => {
    // e2 could take either income, but e1 can only be i1, so i1 goes to e1 and
    // e2 then pairs with i2.
    const rows = [
      tx({ id: 'e1', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-01' }),
      tx({ id: 'i1', account: 'S', kind: 'income', amount: 5000, date: '2026-07-02' }),
      tx({ id: 'e2', account: 'A', kind: 'expense', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'i2', account: 'S', kind: 'income', amount: 5000, date: '2026-07-05' }),
    ];
    expect([...findInternalTransferIds(rows)].sort()).toEqual(['e1', 'e2', 'i1', 'i2']);
  });

  it('keeps a loan number out of the own set even on rows of another account key', () => {
    // An old row of the loan account under an earlier key still carries the
    // number; a row under the current key carries the LOAN type and the number.
    const out = tx({ id: 'e1', account: 'A', accountNumber: OWN_A, counterpartyAccountNumber: OWN_B, kind: 'expense', amount: 5000, date: '2026-07-05' });
    const typed = tx({ id: 'l1', account: 'L2', accountNumber: OWN_B, accountType: 'LOAN', kind: 'income', amount: 10, date: '2026-08-01' });
    const oldKey = tx({ id: 'l0', account: 'L1', accountNumber: OWN_B, kind: 'expense', amount: 10, date: '2026-06-01' });
    expect(findInternalTransferIds([out, typed, oldKey]).size).toBe(0);
  });

  it('still nets moves between other accounts when a loan account is present', () => {
    const rows = [
      tx({ id: 'e1', account: 'A', accountType: 'CACC', kind: 'expense', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'i1', account: 'S', accountType: 'SVGS', kind: 'income', amount: 5000, date: '2026-07-05' }),
      tx({ id: 'e2', account: 'A', accountType: 'CACC', kind: 'expense', amount: 3000, date: '2026-07-10' }),
      tx({ id: 'i2', account: 'L', accountType: 'LOAN', kind: 'income', amount: 3000, date: '2026-07-10' }),
    ];
    expect([...findInternalTransferIds(rows)].sort()).toEqual(['e1', 'i1']);
  });
});
