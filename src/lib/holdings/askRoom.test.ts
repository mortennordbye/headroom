import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSETS } from '../appDefaults';
import type { Assets } from '../../context/FinanceContext';
import { depositsAfterTransfer, portfolioAccount, portfolioAccountFields } from './askRoom';
import { postToAssets } from '../automationPlan';
import type { AccountFlows } from './flows';
import { EMPTY_HOLDINGS, type HoldingsAccount, type HoldingsState } from './model';

const DAY = '2026-12-05';
const assets = (a: Partial<Assets> = {}): Assets => ({ ...DEFAULT_ASSETS, portfolio: 300_000, ...a });
const account = (id: string, type: string, value: number, extra: Partial<HoldingsAccount> = {}): HoldingsAccount =>
  ({ id, type, target: 'portfolio', holdings: [{ name: 'Fond', kind: 'fund', value, cost: value }], ...extra });
const state = (accounts: HoldingsAccount[], extra: Partial<HoldingsState> = {}): HoldingsState =>
  ({ ...EMPTY_HOLDINGS, provider: 'nordnet', importedAt: DAY, accounts, ...extra });
const flows = (deposited: number, asOf: string, extra: Partial<AccountFlows> = {}): AccountFlows => ({
  from: '2020-01-01', to: '2026-11-01', cancelled: [], asOf, fileFrom: '2020-01-01',
  rows: [{ d: '2020-01-01', k: 'in', a: deposited, key: 'k1' }], ...extra,
});

describe('portfolioAccount without an import', () => {
  it('not entered is unknown, never 0', () => {
    expect(portfolioAccount(assets(), EMPTY_HOLDINGS)).toEqual({
      type: null, typeSource: null, deposits: null, depositsSource: null, depositsAsOf: null, taxFreeRoom: null, importDecides: false,
    });
    expect(portfolioAccount(assets({ portfolioAccountType: 'aksjesparekonto' }), EMPTY_HOLDINGS))
      .toMatchObject({ type: 'aksjesparekonto', typeSource: 'manual', deposits: null, depositsSource: null, taxFreeRoom: null });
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
  const typedAsk = { portfolioAccountType: 'aksjesparekonto' as const, portfolioDeposits: 90_000 };

  it('the type and the deposits from the provider win over the typed-in values', () => {
    const s = state([account('1', 'Aksjesparekonto', 250_000, { netDeposits: 120_000.4 })]);
    for (const a of [typed, typedAsk, {}]) {
      expect(portfolioAccount(assets(a), s)).toEqual({
        type: 'aksjesparekonto', typeSource: 'import', deposits: 120_000, depositsSource: 'import', depositsAsOf: DAY, taxFreeRoom: 120_000, importDecides: true,
      });
    }
  });

  it('deposits from the imported transactions count; withdrawals beyond them leave 0', () => {
    const ask = [account('1', 'Aksjesparekonto', 250_000)];
    expect(portfolioAccount(assets(typedAsk), state(ask, { flows: { 1: flows(180_000, DAY) } }))).toMatchObject({ deposits: 180_000, depositsSource: 'import' });
    const out = flows(100_000, DAY);
    out.rows.push({ d: '2021-01-01', k: 'out', a: 130_000, key: 'k2' });
    expect(portfolioAccount(assets(), state(ask, { flows: { 1: out } }))).toMatchObject({ deposits: 0, taxFreeRoom: 0 });
  });

  it('transactions older than the holdings are dated, and a typed-in figure is used before them', () => {
    const s = state([account('1', 'Aksjesparekonto', 250_000)], { flows: { 1: flows(180_000, '2026-06-01') } });
    expect(portfolioAccount(assets(), s)).toMatchObject({ deposits: 180_000, depositsSource: 'import', depositsAsOf: '2026-06-01', importDecides: false });
    expect(portfolioAccount(assets(typedAsk), s)).toMatchObject({ deposits: 90_000, depositsSource: 'manual', depositsAsOf: null, importDecides: false });
  });

  it('deposits the import does not know are taken from the typed-in value, else unknown', () => {
    const s = state([account('1', 'Aksjesparekonto', 60_000)]);
    expect(portfolioAccount(assets(typedAsk), s)).toMatchObject({ typeSource: 'import', deposits: 90_000, depositsSource: 'manual', taxFreeRoom: 60_000 });
    expect(portfolioAccount(assets(), s)).toMatchObject({ typeSource: 'import', deposits: null, taxFreeRoom: null });
    // A gap before the first stored booking: the deposits are not complete.
    const gap = state(s.accounts, { flows: { 1: flows(180_000, DAY, { fileFrom: '2022-01-01' }) } });
    expect(portfolioAccount(assets(), gap).deposits).toBeNull();
  });

  it('an ordinary account from the import has no room, and pension accounts do not count', () => {
    const s = state([account('1', 'Investeringskonto', 250_000), { ...account('2', 'Aksjesparekonto', 5), target: 'pkb' }]);
    expect(portfolioAccount(assets(typedAsk), s)).toMatchObject({ type: 'ordinary', typeSource: 'import', deposits: null, taxFreeRoom: null, importDecides: true });
  });

  it('both kinds: the room covers the aksjesparekonto only', () => {
    const s = state([account('1', 'Aksjesparekonto', 50_000, { netDeposits: 80_000 }), account('2', 'Investeringskonto', 100_000)]);
    expect(portfolioAccount(assets(), s)).toMatchObject({ type: 'both', deposits: 80_000, taxFreeRoom: 50_000 });
  });

  it('a CSV without an account type leaves the type to the user', () => {
    const s = state([account('1', '', 250_000)]);
    expect(portfolioAccount(assets(), s)).toMatchObject({ type: null, typeSource: null, taxFreeRoom: null });
    expect(portfolioAccount(assets(typedAsk), s)).toMatchObject({ type: 'aksjesparekonto', typeSource: 'manual', deposits: 90_000, taxFreeRoom: 90_000 });
    // Next to a known aksjesparekonto its deposits may be missing from the sum.
    const mixed = state([account('1', '', 10), account('2', 'Aksjesparekonto', 250_000, { netDeposits: 100_000 })]);
    expect(portfolioAccount(assets(), mixed)).toMatchObject({ type: 'aksjesparekonto', deposits: null });
  });
});

describe('the stored fields', () => {
  it('an ordinary account keeps no deposits, and not entered is absent', () => {
    expect(portfolioAccountFields('aksjesparekonto', 5)).toEqual({ portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 5 });
    expect(portfolioAccountFields('ordinary', 5)).toEqual({ portfolioAccountType: 'ordinary' });
    expect(portfolioAccountFields(undefined, undefined)).toEqual({});
    expect(portfolioAccountFields('aksjesparekonto', NaN)).toEqual({ portfolioAccountType: 'aksjesparekonto' });
  });

  it('an automatic transfer into the portfolio is a deposit; nothing entered stays that way', () => {
    expect(depositsAfterTransfer(assets({ portfolioDeposits: 1000 }), 305_000)).toEqual({ portfolioDeposits: 6000 });
    expect(depositsAfterTransfer(assets(), 305_000)).toEqual({});
    const posting = { targetKind: 'portfolio', newBalance: 305_000 } as Parameters<typeof postToAssets>[1][number];
    expect(postToAssets(assets({ portfolioDeposits: 1000 }), [posting], '2026-12')).toMatchObject({ portfolio: 305_000, portfolioDeposits: 6000 });
    expect('portfolioDeposits' in postToAssets(assets(), [posting], '2026-12')).toBe(false);
  });
});
