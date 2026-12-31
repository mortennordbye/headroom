// Invented bank histories that measure the transfer heuristics. A false pair hides
// real spending. A missed pair counts twice: the money out as spending and the
// money in as income. So neither is allowed here.
import { describe, expect, it } from 'vitest';
import { findInternalTransferIds } from './transfers';
import { suggestTransferRules } from './transferSuggestions';
import type { DailyTransaction } from '../context/FinanceContext';

type Row = Partial<DailyTransaction>;
const row = (id: string, o: Row): DailyTransaction => ({ id, date: '2026-05-10', description: 'x', amount: 1000, kind: 'expense', ...o });

// Pairs of one expense and one income with the same amount, on two accounts.
// `own`: both legs are one move between the user's accounts.
const PAIRS: [name: string, own: boolean, out: Row, inn: Row][] = [
  ['checking to savings', true, { description: 'Overføring sparekonto', amount: 3000 }, { description: 'Overføring fra brukskonto' }],
  ['savings to checking over a weekend', true, { description: 'Overføring', amount: 4500 }, { description: 'Overføring', date: '2026-05-13' }],
  ['own account in another bank', true, { description: 'Til: Ola Eksempel', amount: 7000 }, { description: 'Fra: Ola Eksempel', date: '2026-05-11' }],
  ['own name that looks like a shop', true, { description: 'Egon Fjeld', amount: 7000 }, { description: 'Egon Fjeld' }],
  ['own surname that is also a power word', true, { description: 'Kari Strøm', amount: 7000 }, { description: 'Overføring' }],
  ['a payment service in between', true, { description: 'Til: Trustly Norway AS', amount: 2500, counterpartyAccountNumber: '99998877777' }, { description: 'Top-up', accountNumber: '44445566666' }],
  ['a card bill', true, { description: 'Til: Eksempelbank Kort', amount: 8412.5 }, { description: 'Innbetaling', accountType: 'CARD', date: '2026-05-12' }],
  // A chain's own credit card: the bill names the chain.
  ...['Coop Mastercard', 'Avtalegiro Coop Mastercard', 'Komplett Bank ASA', 'eFaktura Circle K Mastercard', 'Shell Mastercard',
    'Elkjøp kredittkort', 'Til: Komplett Bank ASA', 'IKEA Family finansiering']
    .map((description): [string, boolean, Row, Row] =>
      [`a card bill, ${description}`, true, { description, amount: 8412.5 }, { description: 'Innbetaling', accountType: 'CARD', date: '2026-05-12' }]),
  // An own transfer with a memo that names what the money is for.
  ...['Overføring parkering', 'Overføring helse', 'Sparing tannlege', 'Til: Restaurant og kafe konto', 'Overføring til kino og mat']
    .map((description): [string, boolean, Row, Row] => [`a memo, ${description}`, true, { description }, { description: 'Innskudd' }]),
  ['own name that looks like a shop, in a longer text', true, { description: 'Egon Bolt' }, { description: 'Overføring fra Egon Bolt' }],
  ['a payment reference', true, { description: 'Nordnet Bank KID: 1234567', amount: 2000 }, { description: 'Innskudd' }],
  ['a text that says nothing', true, { description: 'Nettbank 4711', amount: 1200 }, { description: 'Innskudd' }],
  ['a savings account with a shop word', true, { description: 'Overføring til sport konto', amount: 900 }, { description: 'Fra brukskonto' }],
  ['groceries and a friend who pays the same sum', false, { description: 'KIWI 512 GRUNERLOKKA', amount: 500 }, { description: 'Vipps fra Kari Solbakken' }],
  ['a dinner and the refund from a friend', false, { description: 'PEPPES PIZZA MOSS', amount: 800 }, { description: 'Fra: Per Moen', date: '2026-05-11' }],
  ['a hotel and the refund from the employer', false, { description: 'SCANDIC HELL', amount: 1890 }, { description: 'Fra: Eksempel AS', date: '2026-05-12' }],
  ['an unknown shop with a merchant code', false, { description: 'Fjordperlen AS', mcc: '5812', amount: 600 }, { description: 'Vipps fra Kari Solbakken' }],
  ['a company payment and a friend', false, { description: 'Til: Elkjøp Norge AS Betalt: 10.05.26' }, { description: 'Vipps fra Kari Solbakken' }],
  ['a shop with the paying account in the text', false, { description: 'Fra konto: 1234 REMA 1000' }, { description: 'Vipps fra Kari Solbakken' }],
  ['a purchase and a refund on the card', false, { description: 'ELKJOP LADE' }, { description: 'ELKJOP RETUR', accountType: 'CARD' }],
  ['a purchase and a refund on the card, same text', false, { description: 'ELKJOP LADE' }, { description: 'ELKJOP LADE', accountType: 'CARD' }],
  ['a loan instalment', false, { description: 'Terminbeløp', amount: 9000 }, { description: 'Innbetaling', accountType: 'LOAN' }],
];

const MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06'];
const monthly = (description: string, amount: number, n = 6, o: Row = {}): Row[] =>
  MONTHS.slice(0, n).map((m) => ({ date: `${m}-15`, description, amount, ...o }));

// Payments out with no other leg. `own`: worth a proposal that the destination
// is the user's own account.
const HISTORIES: [name: string, own: boolean, rows: Row[]][] = [
  ['savings by account number', true, monthly('Til: 5555.66.12349 Betalt: 15.01.26', 3000)],
  ['small savings by account number', true, monthly('Til: 5555.66.12349', 300)],
  ['a savings account by name', true, monthly('Til: Sparekonto', 1500)],
  ['own name in another bank', true, monthly('Til: Ola Eksempel', 5000, 4)],
  ['a fund broker', true, monthly('Til: Eksempelmegleren ASA', 2000)],
  ['a card bill', true, monthly('Til: Eksempelbank Kort', 8412.5)],
  ['one large move to a number', true, monthly('Til: 5555.66.12349', 20000, 1)],
  ['a bank named after a chain or an insurer', true, monthly('Til: OBOS-banken', 3000)],
  ['an insurer\'s bank', true, monthly('Til: Gjensidige Bank', 3000)],
  ['a buffer with a memo', true, monthly('Til: Buffer lege og tannlege', 1000)],
  ['a number with a memo', true, monthly('Til: 5555.66.12349 Hytte renovasjon', 3000)],
  ['a chain with a company ending', false, monthly('Til: Elkjøp Norge AS', 3000)],
  ['a gym with a company ending', false, monthly('Til: SATS Norway AS', 600)],
  ['rent to a number', false, monthly('Til: 5555.66.12349 Husleie', 12000)],
  ['rent that says so', false, monthly('Til: Per Moen Husleie', 12000)],
  ['rent the user labelled', false, monthly('Til: Per Moen', 12000, 6, { category: 'housing', categorySource: 'auto' })],
  ['housing association', false, monthly('Til: Solbakken Borettslag', 4200)],
  ['a power bill', false, monthly('Til: Tibber Norge AS', 1400)],
  ['a power bill with its account number', false, monthly('Til: Tibber konto 1234.56.78903', 1400)],
  ['a savings account with its number', true, monthly('Til: Sparekonto 1234.56.78903', 1500)],
  ['a dentist', false, monthly('Til: Tannlege Moe', 4000, 1)],
  ['a student loan', false, monthly('Til: Lånekassen', 2500)],
  ['a mortgage by number', false, monthly('Til: 5555.66.12349 Terminbeløp', 14000)],
  ['a shared account with a partner', false, monthly('Til: Felleskonto', 9000)],
  ['a friend, once', false, monthly('Til: Kari Solbakken', 800, 1)],
  ['the same sum to different people', false, ['Kari Solbakken', 'Per Moen', 'Lise Aas', 'Odd Vik'].map((n) => ({ description: `Til: ${n}`, amount: 1000 }))],
  ['groceries with a number in the text', false, monthly('REMA 1000 STORO 5555 66 12349', 900)],
];

describe('transfer heuristics on invented histories', () => {
  it.each(PAIRS)('two legs: %s (own: %s)', (_name, own, out, inn) => {
    const txs = [
      row('out', { account: 'A', ...out }),
      row('in', { account: 'B', kind: 'income', amount: out.amount ?? 1000, ...inn }),
    ];
    expect(findInternalTransferIds(txs).size).toBe(own ? 2 : 0);
  });

  it.each(HISTORIES)('one leg: %s (own: %s)', (_name, own, rows) => {
    const txs = rows.map((r, i) => row(`t${i}`, r));
    expect(suggestTransferRules(txs, []).length).toBe(own ? 1 : 0);
  });

  it('nets the real move although a purchase of the same amount is near it', () => {
    const ids = findInternalTransferIds([
      row('shop', { account: 'C', description: 'IKEA FURUSET' }),
      row('out', { account: 'A', description: 'Overføring sparekonto' }),
      row('in', { account: 'B', description: 'Overføring', kind: 'income' }),
    ]);
    expect([...ids].sort()).toEqual(['in', 'out']);
  });
});
