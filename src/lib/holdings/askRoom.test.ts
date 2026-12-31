import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSETS } from '../appDefaults';
import type { Assets } from '../../context/FinanceContext';
import { taxFreeRoomNotes, depositsAfterImport, depositsAfterTransfer, portfolioAccount, portfolioAccountFields } from './askRoom';
import { postToAssets } from '../automationPlan';
import type { AccountFlows } from './flows';
import { EMPTY_HOLDINGS, nextHoldingsAfterImport, sanitizeHoldings, sumHoldings, type HoldingsAccount, type HoldingsState } from './model';

const DAY = '2026-12-05';
const assets = (a: Partial<Assets> = {}): Assets => ({ ...DEFAULT_ASSETS, portfolio: 300_000, ...a });
const account = (id: string, type: string, value: number, extra: Partial<HoldingsAccount> = {}): HoldingsAccount =>
  ({ id, type, target: 'portfolio', holdings: [{ name: 'Fond', kind: 'fund', value, cost: value }], ...(extra.netDeposits === undefined ? {} : { netDepositsAt: DAY }), ...extra });
const state = (accounts: HoldingsAccount[], extra: Partial<HoldingsState> = {}): HoldingsState =>
  ({ ...EMPTY_HOLDINGS, provider: 'nordnet', importedAt: DAY, accounts, ...extra });
/** The account as the app reads it right after the import: the portfolio is the imported total. */
const read = (a: Partial<Assets>, s: HoldingsState) =>
  portfolioAccount(assets({ portfolio: s.accounts.filter(x => x.target === 'portfolio').reduce((n, x) => n + sumHoldings(x.holdings).value, 0), ...a }), s);
const flows = (deposited: number, asOf: string, extra: Partial<AccountFlows> = {}): AccountFlows => ({
  from: '2020-01-01', to: '2026-11-01', cancelled: [], asOf, fileFrom: '2020-01-01',
  rows: [{ d: '2020-01-01', k: 'in', a: deposited, key: 'k1' }], ...(asOf < '2026-11-01' ? { to: asOf } : {}), ...extra,
});

describe('portfolioAccount without an import', () => {
  it('not entered is unknown, never 0', () => {
    expect(portfolioAccount(assets(), EMPTY_HOLDINGS)).toEqual({
      type: null, typeSource: null, deposits: null, depositsSource: null, depositsAsOf: null, taxFreeRoom: null, taxFreeRoomIsMax: false, roomUnknown: null, changedSinceImport: false, importDecides: false,
    });
    expect(portfolioAccount(assets({ portfolioAccountType: 'aksjesparekonto' }), EMPTY_HOLDINGS))
      .toMatchObject({ type: 'aksjesparekonto', typeSource: 'manual', deposits: null, depositsSource: null, taxFreeRoom: null, roomUnknown: 'deposits' });
  });

  it('the room is the deposits left, at most the value of the account', () => {
    const a = { portfolioAccountType: 'aksjesparekonto' as const, portfolioDeposits: 200_000 };
    expect(portfolioAccount(assets(a), EMPTY_HOLDINGS)).toMatchObject({ deposits: 200_000, depositsSource: 'manual', taxFreeRoom: 200_000 });
    expect(portfolioAccount(assets({ ...a, portfolio: 150_000 }), EMPTY_HOLDINGS)).toMatchObject({ deposits: 200_000, taxFreeRoom: 150_000 });
    expect(portfolioAccount(assets({ ...a, portfolioDeposits: 0 }), EMPTY_HOLDINGS)).toMatchObject({ deposits: 0, taxFreeRoom: 0 });
  });

  it('an ordinary account has no room, and bad values read as unknown', () => {
    expect(portfolioAccount(assets({ portfolioAccountType: 'ordinary', portfolioDeposits: 5 }), EMPTY_HOLDINGS))
      .toMatchObject({ type: 'ordinary', deposits: null, taxFreeRoom: null });
    expect(portfolioAccount(assets({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: NaN }), EMPTY_HOLDINGS).taxFreeRoom).toBeNull();
    expect(portfolioAccount(assets({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 5, portfolio: NaN }), EMPTY_HOLDINGS).taxFreeRoom).toBeNull();
    expect(portfolioAccount(assets({ portfolioAccountType: 'x' as never }), EMPTY_HOLDINGS).type).toBeNull();
  });
});

describe('portfolioAccount with an import', () => {
  const typed = { portfolioAccountType: 'ordinary' as const };
  const typedAsk = { portfolioAccountType: 'aksjesparekonto' as const, portfolioDeposits: 90_000, portfolioDepositsAsOf: '2026-11-01' };

  it('the type and the deposits from the provider win over the typed-in values', () => {
    const s = state([account('1', 'Aksjesparekonto', 250_000, { netDeposits: 120_000.4 })]);
    for (const a of [typed, typedAsk, { ...typedAsk, portfolioDepositsAsOf: undefined }, {}]) {
      expect(read(a, s)).toEqual({
        type: 'aksjesparekonto', typeSource: 'import', deposits: 120_000, depositsSource: 'import', depositsAsOf: DAY,
        taxFreeRoom: 120_000, taxFreeRoomIsMax: false, roomUnknown: null, changedSinceImport: false, importDecides: true,
      });
    }
  });

  it('deposits from the imported transactions count; withdrawals beyond them leave 0', () => {
    const ask = [account('1', 'Aksjesparekonto', 250_000)];
    expect(read(typedAsk, state(ask, { flows: { 1: flows(180_000, DAY) } }))).toMatchObject({ deposits: 180_000, depositsSource: 'import' });
    const out = flows(100_000, DAY);
    out.rows.push({ d: '2021-01-01', k: 'out', a: 130_000, key: 'k2' });
    expect(read({}, state(ask, { flows: { 1: out } }))).toMatchObject({ deposits: 0, taxFreeRoom: 0 });
  });

  it('the newer of the typed-in figure and the imported transactions is used', () => {
    // Transactions from 1 June, then a holdings-only CSV on 5 December.
    const s = state([account('1', 'Aksjesparekonto', 500_000)], { flows: { 1: flows(100_000, '2026-06-01') } });
    const older = { ...typedAsk, portfolioDeposits: 400_000, portfolioDepositsAsOf: '2026-05-01' };
    expect(read(older, s)).toMatchObject({ deposits: 100_000, depositsSource: 'import', depositsAsOf: '2026-06-01', taxFreeRoom: 100_000, importDecides: false });
    expect(read({ ...older, portfolioDepositsAsOf: undefined }, s)).toMatchObject({ deposits: 100_000, depositsSource: 'import' });
    expect(read(typedAsk, s)).toMatchObject({ deposits: 90_000, depositsSource: 'manual', depositsAsOf: '2026-11-01', importDecides: false });
  });

  it('deposits the import does not know are taken from the typed-in value, else unknown', () => {
    const s = state([account('1', 'Aksjesparekonto', 60_000)]);
    expect(read(typedAsk, s)).toMatchObject({ typeSource: 'import', deposits: 90_000, depositsSource: 'manual', taxFreeRoom: 60_000 });
    expect(read({}, s)).toMatchObject({ typeSource: 'import', deposits: null, taxFreeRoom: null, roomUnknown: 'deposits' });
    // A gap before the first stored booking: the deposits are not complete.
    const gap = state(s.accounts, { flows: { 1: flows(180_000, DAY, { fileFrom: '2022-01-01' }) } });
    expect(read({}, gap).deposits).toBeNull();
  });

  it('an ordinary account from the import has no room, and pension accounts do not count', () => {
    const s = state([account('1', 'Investeringskonto', 250_000), { ...account('2', 'Aksjesparekonto', 5), target: 'pkb' }]);
    expect(read(typedAsk, s)).toMatchObject({ type: 'ordinary', typeSource: 'import', deposits: null, taxFreeRoom: null, roomUnknown: null, importDecides: true });
  });

  it('several aksjesparekontoer: the room is worked out per account and added up', () => {
    const a = account('1', 'Aksjesparekonto', 100_000, { netDeposits: 200_000 });
    const b = account('2', 'Aksjesparekonto', 200_000, { netDeposits: 100_000 });
    expect(read({}, state([a, b]))).toMatchObject({ deposits: 300_000, taxFreeRoom: 200_000, roomUnknown: null });
    // One account's deposits are not known: a typed-in total does not say which account they are on.
    const part = state([a, account('2', 'Aksjesparekonto', 200_000)]);
    expect(read({}, part)).toMatchObject({ deposits: null, taxFreeRoom: null, roomUnknown: 'severalAsks' });
    expect(read(typedAsk, part)).toMatchObject({ deposits: 90_000, depositsSource: 'manual', taxFreeRoom: null, roomUnknown: 'severalAsks' });
  });

  it('a portfolio set lower after the import caps the room and lets the user type a newer figure', () => {
    const s = state([account('1', 'Aksjesparekonto', 250_000, { netDeposits: 200_000 })]);
    expect(read({ portfolio: 50_000 }, s)).toMatchObject({
      deposits: 200_000, depositsSource: 'import', depositsAsOf: DAY, taxFreeRoom: 50_000, taxFreeRoomIsMax: true, changedSinceImport: true, importDecides: false,
    });
    for (const day of [DAY, '2026-12-08']) {
      expect(read({ ...typedAsk, portfolio: 50_000, portfolioDeposits: 10_000, portfolioDepositsAsOf: day }, s))
        .toMatchObject({ deposits: 10_000, depositsSource: 'manual', depositsAsOf: day, taxFreeRoom: 10_000, taxFreeRoomIsMax: false, importDecides: false });
    }
    // Older than the import, so the import still knows better.
    expect(read({ ...typedAsk, portfolio: 50_000 }, s)).toMatchObject({ deposits: 200_000, depositsSource: 'import' });
    expect(read({ portfolio: NaN }, s).taxFreeRoom).toBeNull();
    const two = state([account('1', 'Aksjesparekonto', 100_000, { netDeposits: 80_000 }), account('2', 'Aksjesparekonto', 100_000, { netDeposits: 80_000 })]);
    expect(read({ portfolio: 50_000 }, two).taxFreeRoom).toBe(50_000);
  });

  it('the portfolio is compared with the figure the import wrote', () => {
    const s = state([account('1', 'Aksjesparekonto', 250_000.6, { netDeposits: 200_000 })], { applied: { portfolio: 250_001 } });
    expect(read({ portfolio: 250_001 }, s)).toMatchObject({ changedSinceImport: false, importDecides: true });
  });

  it('both kinds: the room covers the aksjesparekonto only, and is unknown once its own value is', () => {
    const s = state([account('1', 'Aksjesparekonto', 50_000, { netDeposits: 80_000 }), account('2', 'Investeringskonto', 100_000)]);
    expect(read({}, s)).toMatchObject({ type: 'both', deposits: 80_000, taxFreeRoom: 50_000 });
    for (const portfolio of [120_000, 160_000]) {
      expect(read({ portfolio }, s)).toMatchObject({ type: 'both', deposits: 80_000, taxFreeRoom: null, roomUnknown: 'askValue', importDecides: false });
    }
  });

  it('a CSV without an account type leaves the type to the user', () => {
    const s = state([account('1', '', 250_000)]);
    expect(read({}, s)).toMatchObject({ type: null, typeSource: null, taxFreeRoom: null, roomUnknown: null });
    expect(read(typedAsk, s)).toMatchObject({ type: 'aksjesparekonto', typeSource: 'manual', deposits: 90_000, taxFreeRoom: 90_000 });
    expect(read(typedAsk, state([...s.accounts, account('2', 'Investeringskonto', 5)]))).toMatchObject({ type: 'both', typeSource: 'manual', taxFreeRoom: 90_000 });
    expect(read(typedAsk, state([...s.accounts, account('2', '', 5)]))).toMatchObject({ type: 'aksjesparekonto', taxFreeRoom: null, roomUnknown: 'accountType' });
    // Next to a known aksjesparekonto it may be one too, so the known deposits are not all.
    const mixed = state([account('1', '', 10), account('2', 'Aksjesparekonto', 250_000, { netDeposits: 100_000 })]);
    expect(read({}, mixed)).toMatchObject({ type: 'aksjesparekonto', deposits: null, roomUnknown: 'accountType' });
  });
});

describe('deposits from an import carry their own day', () => {
  const START = '2026-06-01';
  const DEC = '2026-12-01';
  const ask = () => { const { netDepositsAt: _at, ...a } = account('1', 'Aksjesparekonto', 250_000, { netDeposits: 200_000 }); return a; };
  const june = () => nextHoldingsAfterImport(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [ask()] }, START);
  const typed = (deposits: number, day = '2026-09-01') => ({ portfolioAccountType: 'aksjesparekonto' as const, portfolioDeposits: deposits, portfolioDepositsAsOf: day });
  const tx = (to: string, id = '1') => ({
    provider: 'nordnet', accounts: [],
    transactions: [{ id, read: 2, ignored: 0, flows: { from: '2020-01-01', to, cancelled: [], rows: [
      { d: '2020-01-01', k: 'in' as const, a: 200_000, key: 'k1' }, { d: to, k: 'out' as const, a: 150_000, key: 'k2' },
    ] } }],
  });

  it('the import stamps the day, and it survives a save and a load', () => {
    expect(june().accounts[0].netDepositsAt).toBe(START);
    expect(sanitizeHoldings(JSON.parse(JSON.stringify(june()))).accounts[0].netDepositsAt).toBe(START);
    for (const bad of ['2026-02-31', 5, null]) {
      expect('netDepositsAt' in sanitizeHoldings({ accounts: [{ ...ask(), netDepositsAt: bad }] }).accounts[0], String(bad)).toBe(false);
    }
    expect('netDepositsAt' in sanitizeHoldings({ accounts: [{ ...ask(), netDeposits: undefined, netDepositsAt: START }] }).accounts[0]).toBe(false);
  });

  it('a pension-only import does not make old deposits new', () => {
    const s = nextHoldingsAfterImport(june(), { provider: 'nordnet', accounts: [{ ...account('9', 'Pensjonskapitalbevis', 5), target: 'pkb' }] }, DEC);
    expect(portfolioAccount(assets({ portfolio: 50_000, ...typed(0) }), s)).toMatchObject({ deposits: 0, depositsSource: 'manual', taxFreeRoom: 0, taxFreeRoomIsMax: false, importDecides: false });
    expect(portfolioAccount(assets({ portfolio: 50_000 }), s)).toMatchObject({ depositsAsOf: START, taxFreeRoom: 50_000, taxFreeRoomIsMax: true, importDecides: false });
  });

  it('an import of a plain account only leaves the figure open to edit', () => {
    const s = nextHoldingsAfterImport(june(), { provider: 'nordnet', accounts: [account('2', 'Investeringskonto', 10_000)] }, DEC);
    expect(portfolioAccount(assets({ portfolio: 260_000, ...typed(0) }), s)).toMatchObject({ type: 'both', deposits: 0, depositsSource: 'manual', taxFreeRoom: 0, importDecides: false });
    expect(portfolioAccount(assets({ portfolio: 260_000 }), s)).toMatchObject({ depositsAsOf: START, importDecides: false });
  });

  it('newer transactions are used before the older figure from the provider', () => {
    const s = nextHoldingsAfterImport(june(), tx('2026-11-20'), DEC);
    expect(portfolioAccount(assets({ portfolio: 100_000 }), s)).toMatchObject({ deposits: 50_000, depositsSource: 'import', depositsAsOf: '2026-11-20', taxFreeRoom: 50_000, importDecides: false });
    // An old file imported late knows less than the provider did in June.
    expect(portfolioAccount(assets({ portfolio: 250_000 }), nextHoldingsAfterImport(june(), tx('2026-05-01'), DEC))).toMatchObject({ deposits: 200_000, depositsAsOf: START });
  });

  it('transactions for another account leave the figure open to edit', () => {
    expect(portfolioAccount(assets({ portfolio: 250_000 }), june()).importDecides).toBe(true);
    expect(portfolioAccount(assets({ portfolio: 250_000 }), nextHoldingsAfterImport(june(), tx('2026-11-20', '7'), DEC)).importDecides).toBe(false);
  });

  it('a file whose last booking is older than the typed-in day does not beat the typed-in figure', () => {
    const s = nextHoldingsAfterImport(june(), tx('2026-07-15'), DEC);
    expect(portfolioAccount(assets({ portfolio: 250_000, ...typed(30_000) }), s)).toMatchObject({ deposits: 30_000, depositsSource: 'manual' });
    expect(portfolioAccount(assets({ portfolio: 250_000, ...typed(30_000, '2026-07-01') }), s)).toMatchObject({ deposits: 50_000, depositsSource: 'import' });
    // The booking is of the typed-in day, and the file came later: it knows that day too.
    expect(portfolioAccount(assets({ portfolio: 250_000, ...typed(30_000, '2026-07-15') }), s)).toMatchObject({ deposits: 50_000, depositsSource: 'import' });
    // Nor when both happen on one day.
    const a = assets(typed(30_000, DEC));
    expect(depositsAfterImport(a, s, DEC)).toBe(a);
  });

  it('deposits stored without a day never beat a typed-in figure, and are used without a date when there is none', () => {
    const s = { ...june(), accounts: [ask()] };
    for (const t of [typed(0), { ...typed(0), portfolioDepositsAsOf: undefined }]) {
      expect(portfolioAccount(assets({ portfolio: 250_000, ...t }), s)).toMatchObject({ deposits: 0, depositsSource: 'manual' });
    }
    expect(portfolioAccount(assets({ portfolio: 250_000 }), s)).toMatchObject({ deposits: 200_000, depositsSource: 'import', depositsAsOf: null, taxFreeRoom: 200_000, importDecides: false });
  });

  it('the room is an upper limit only while the portfolio is below the import and no newer figure is typed in', () => {
    const at = (portfolio: number, t = {}) => portfolioAccount(assets({ portfolio, ...t }), june());
    expect(at(249_999).taxFreeRoomIsMax).toBe(true);
    expect(at(250_000).taxFreeRoomIsMax).toBe(false);
    expect(at(260_000)).toMatchObject({ changedSinceImport: true, taxFreeRoomIsMax: false });
    expect(at(0)).toMatchObject({ taxFreeRoom: 0, taxFreeRoomIsMax: false });
    expect(at(50_000, typed(40_000))).toMatchObject({ taxFreeRoom: 40_000, taxFreeRoomIsMax: false });
    // A holdings-only file after the figure was typed in: a later drop may be a withdrawal too.
    const csv = nextHoldingsAfterImport(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [account('1', 'Aksjesparekonto', 250_000)] }, START);
    expect(portfolioAccount(assets({ portfolio: 50_000, ...typed(200_000, '2026-05-01') }), csv)).toMatchObject({ depositsSource: 'manual', taxFreeRoom: 50_000, taxFreeRoomIsMax: true });
  });
});

describe('taxFreeRoomNotes', () => {
  const ask = (netDepositsAt?: string) => state([account('1', 'Aksjesparekonto', 250_000, { netDeposits: 200_000, netDepositsAt })]);
  const notes = (a: Partial<Assets>, s: HoldingsState) => taxFreeRoomNotes(read(a, s));
  const typed = { portfolioAccountType: 'aksjesparekonto' as const, portfolioDeposits: 200_000, portfolioDepositsAsOf: '2026-12-08' };

  it('always says up to when withdrawals are counted, typed-in figures too', () => {
    expect(notes({}, ask(DAY))).toEqual(['asOf', 'rule']);
    expect(notes({ ...typed, portfolio: 50_000 }, ask(DAY))).toEqual(['manual', 'asOf', 'rule']);
    expect(notes({}, ask())).toEqual(['noDay', 'rule']);
    expect(notes({ ...typed, portfolioDepositsAsOf: undefined, portfolio: 50_000 }, EMPTY_HOLDINGS)).toEqual(['manual', 'rule']);
  });

  it('asks about withdrawals first when the portfolio changed, up or down, after imported deposits', () => {
    for (const portfolio of [50_000, 260_000]) expect(notes({ portfolio }, ask(DAY))).toEqual(['changed', 'asOf', 'rule']);
    // A typed-in figure older than the drop: the rule gives way, so the note stays short.
    const csv = state([account('1', 'Aksjesparekonto', 250_000)]);
    expect(notes({ ...typed, portfolioDepositsAsOf: '2026-05-01', portfolio: 50_000 }, csv)).toEqual(['changed', 'manual', 'asOf']);
  });
});

describe('the stored fields', () => {
  it('an ordinary account keeps no deposits, and not entered is absent', () => {
    expect(portfolioAccountFields('aksjesparekonto', 5, DAY)).toEqual({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 5, portfolioDepositsAsOf: DAY });
    expect(portfolioAccountFields('aksjesparekonto', 5, '2026-02-31')).toEqual({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 5 });
    expect(portfolioAccountFields('ordinary', 5, DAY)).toEqual({ portfolioAccountType: 'ordinary' });
    expect(portfolioAccountFields(undefined, undefined, DAY)).toEqual({});
    expect(portfolioAccountFields('aksjesparekonto', NaN, DAY)).toEqual({ portfolioAccountType: 'aksjesparekonto' });
  });

  it('an automatic transfer into the portfolio is a deposit; nothing entered stays that way', () => {
    expect(depositsAfterTransfer(assets({ portfolioDeposits: 1000 }), 305_000, EMPTY_HOLDINGS)).toEqual({ portfolioDeposits: 6000 });
    expect(depositsAfterTransfer(assets(), 305_000, EMPTY_HOLDINGS)).toEqual({});
    const posting = { targetKind: 'portfolio', newBalance: 305_000 } as Parameters<typeof postToAssets>[1][number];
    expect(postToAssets(assets({ portfolioDeposits: 1000 }), [posting], '2026-12', EMPTY_HOLDINGS)).toMatchObject({ portfolio: 305_000, portfolioDeposits: 6000 });
    expect('portfolioDeposits' in postToAssets(assets(), [posting], '2026-12', EMPTY_HOLDINGS)).toBe(false);
  });

  it('with an ordinary account beside the aksjesparekonto a transfer may be to either, so the deposits stay', () => {
    const both = state([account('1', 'Aksjesparekonto', 200_000), account('2', 'Investeringskonto', 100_000)]);
    const posting = { targetKind: 'portfolio', newBalance: 305_000 } as Parameters<typeof postToAssets>[1][number];
    expect(postToAssets(assets({ portfolioDeposits: 1000 }), [posting], '2026-12', both)).toMatchObject({ portfolio: 305_000, portfolioDeposits: 1000 });
  });

  it('an import later the same day that knows the deposits replaces the typed-in figure', () => {
    const a = assets({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 400_000, portfolioDepositsAsOf: DAY });
    const knows = state([account('1', 'Aksjesparekonto', 300_000, { netDeposits: 100_000 })]);
    const { portfolioDeposits: _d, portfolioDepositsAsOf: _o, ...rest } = a;
    expect(depositsAfterImport(a, knows, DAY)).toEqual(rest);
    // A transfer next month must not bring the replaced figure back.
    const posting = { targetKind: 'portfolio', newBalance: 305_000 } as Parameters<typeof postToAssets>[1][number];
    expect(portfolioAccount(postToAssets(depositsAfterImport(a, knows, DAY), [posting], '2027-01', knows), knows)).toMatchObject({ deposits: 100_000, depositsSource: 'import' });
    expect(depositsAfterImport(a, state([account('1', 'Aksjesparekonto', 300_000)]), DAY)).toBe(a);
    // Older, or without a day: the import knows better for good.
    expect(depositsAfterImport({ ...a, portfolioDepositsAsOf: '2026-12-04' }, knows, DAY)).toEqual(rest);
    expect(depositsAfterImport({ ...a, portfolioDepositsAsOf: undefined }, knows, DAY)).toEqual(rest);
    const later = { ...a, portfolioDepositsAsOf: '2026-12-06' };
    expect(depositsAfterImport(later, knows, DAY)).toBe(later);
    // Typed over the import the same day: another import months later does not take it away.
    expect(depositsAfterImport(a, knows, '2027-02-01')).toBe(a);
  });

  it('a file without deposits after an import that knew them does not bring an older typed-in figure back', () => {
    const typed = assets({ portfolio: 500_000, portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 400_000, portfolioDepositsAsOf: '2026-05-01' });
    const { netDepositsAt: _at, ...ask } = account('1', 'Aksjesparekonto', 500_000, { netDeposits: 100_000 });
    const june = nextHoldingsAfterImport(EMPTY_HOLDINGS, { provider: 'nordnet', accounts: [ask] }, '2026-06-01');
    const afterJune = depositsAfterImport(typed, june, '2026-06-01');
    const july = nextHoldingsAfterImport(june, { provider: 'nordnet', accounts: [account('1', 'Aksjesparekonto', 500_000)] }, '2026-07-01');
    expect(portfolioAccount(depositsAfterImport(afterJune, july, '2026-07-01'), july)).toMatchObject({ deposits: null, taxFreeRoom: null, roomUnknown: 'deposits', importDecides: false });
  });
});
