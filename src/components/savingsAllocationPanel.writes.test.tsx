// @vitest-environment happy-dom
// The panel's two buttons write `savings` and `fixedExpenses`. These tests click
// them through the real FinanceProvider, check what is stored by hand-made
// figures, and give the same data to the MCP's versions of the buttons.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, useEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { FinanceProvider, useFinance, type ExportPayload, type FixedExpense, type Saving } from '../context/FinanceContext';
import type { SavingsAllocation } from '../lib/savingsAllocation';
import { fullFixture } from '../../mcp/fixture';
import { budgetIncomes, effectiveIncome } from '../../mcp/derive';
import { createPlanTransfers, syncPlanAmounts } from '../../mcp/mutations';
import { translations } from '../i18n/translations';
import { SavingsAllocationPanel } from './SavingsAllocationPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const t = translations.nb;
const sa = t.savingsAllocation;
const NOW = '2026-06';

// Set up by hand, so the plan never changes them: also where the plan pays the
// same loan (`instalment`).
const HAND_SAVING: Saving = { id: 'hand', name: 'Buffer', amount: 500, mode: 'amount', destinationKind: 'bufferAccount', lastPostedMonth: NOW };
const HAND_EXPENSES: FixedExpense[] = [
  { id: 'rent', name: 'Felleskostnader', amount: 6_000, type: 'fixed' },
  { id: 'instalment', name: 'Boliglån', amount: 14_000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: NOW },
];

// Income 60 000 less 20 000 spent is a base of 40 000, and 25 % of it is a target
// of 10 000. The kr rows take 3 000, so the % rows share 7 000.
const ACCOUNT: SavingsAllocation = { id: 'account', percent: 50, destinationKind: 'savingsAccount', savingsAccountId: 's1' };
const MORTGAGE: SavingsAllocation = { id: 'mortgage', percent: 0, mode: 'amount', amount: 2_000, destinationKind: 'mortgage' };
const DEBT: SavingsAllocation = { id: 'debt', percent: 20, mode: 'percent', destinationKind: 'debt', debtId: 'd1' };
const FUND: SavingsAllocation = { id: 'fund', percent: 0, mode: 'amount', amount: 1_000, destinationKind: 'portfolio' };
const REST: SavingsAllocation = { id: 'rest', percent: 0, mode: 'rest', destinationKind: 'bsu' };
const MIXED = [ACCOUNT, MORTGAGE, DEBT, FUND, REST];

let ctx: ReturnType<typeof useFinance>;
let blob: ExportPayload;
let host: HTMLDivElement;
let root: Root;

function Probe() {
  const c = useFinance();
  useEffect(() => { ctx = c; });
  return null;
}
const tree = () => <FinanceProvider><Probe /><SavingsAllocationPanel /></FinanceProvider>;

async function show(savingsAllocations: SavingsAllocation[], change: Partial<ExportPayload> = {}) {
  blob = {
    ...fullFixture(), lang: 'nb', monthlyIncomes: { [NOW]: 60_000 }, payslips: {}, dailyTransactions: [],
    savings: [HAND_SAVING], fixedExpenses: HAND_EXPENSES, savingsAllocations, ...change,
  };
  await act(async () => { root.render(tree()); await Promise.resolve(); });
  act(() => ctx.importAll(structuredClone(blob)));
}

const button = (label: string) => {
  const start = label.split('{count}')[0];
  return [...document.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(start));
};
const create = () => button(sa.create);
const sync = () => button(sa.syncAmounts);
const confirmSync = () => [...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent === sa.syncConfirmLabel) as HTMLElement;
const click = (el: HTMLElement | undefined) => act(() => el!.click());

const stored = () => ({ savings: ctx.savings, fixedExpenses: ctx.fixedExpenses });
const made = <T extends { allocationId?: string }>(rows: T[]) => rows.filter(r => r.allocationId);
/** As the blob is saved: JSON drops undefined and turns NaN into null. */
const saved = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const noIds = (s: ReturnType<typeof stored>) => saved({
  savings: s.savings.map(r => (r.allocationId ? { ...r, id: '' } : r)),
  fixedExpenses: s.fixedExpenses.map(r => (r.allocationId ? { ...r, id: '' } : r)),
});

/** What the MCP's version of a button stores for the data the app holds now. */
function viaMcp(run: typeof createPlanTransfers | typeof syncPlanAmounts) {
  const b = structuredClone({ ...blob, ...stored(), savingsAllocations: ctx.savingsAllocations });
  run(b, { monthKey: NOW, planIncome: budgetIncomes(b)[NOW], viewIncome: effectiveIncome(b, NOW) });
  return { savings: b.savings, fixedExpenses: b.fixedExpenses };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 5, 11, 12));
  // Never unstubbed: the provider retries its load on a timer, which can outlive the test.
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
  vi.useRealTimers();
});

describe('SavingsAllocationPanel: activating the plan', () => {
  it('puts each target in its own list once, after the rows that were there, as the MCP does', async () => {
    await show(MIXED);
    const mcp = viaMcp(createPlanTransfers);
    click(create());

    const { savings, fixedExpenses } = saved(stored());
    expect(savings).toEqual([
      HAND_SAVING,
      // 3 500 kr of the 36 600 kr the two paydowns leave.
      { id: expect.any(String), name: 'Sparekonto: Rainy day', amount: 3_500, mode: 'percent', percent: 9.5628, destinationKind: 'savingsAccount', savingsAccountId: 's1', lastPostedMonth: NOW, allocationId: 'account' },
      { id: expect.any(String), name: t.expenseDestination.portfolio, amount: 1_000, mode: 'amount', destinationKind: 'portfolio', lastPostedMonth: NOW, allocationId: 'fund' },
      { id: expect.any(String), name: t.expenseDestination.bsu, amount: 2_100, mode: 'rest', destinationKind: 'bsu', lastPostedMonth: NOW, allocationId: 'rest' },
    ]);
    expect(fixedExpenses).toEqual([
      ...HAND_EXPENSES,
      { id: expect.any(String), name: t.expenseDestination.mortgage, amount: 2_000, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: NOW, allocationId: 'mortgage' },
      { id: expect.any(String), name: `${t.expenseDestination.debt}: Student loan`, amount: 1_400, type: 'fixed', destinationKind: 'debt', debtId: 'd1', lastPostedMonth: NOW, allocationId: 'debt' },
    ]);
    const ids = [...savings, ...fixedExpenses].map(r => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(noIds(stored())).toEqual(noIds(mcp));
  });

  it('writes only the list its targets belong to', async () => {
    await show([ACCOUNT, FUND]);
    let before = stored();
    click(create());
    expect(made(ctx.savings)).toHaveLength(2);
    expect(ctx.fixedExpenses).toBe(before.fixedExpenses);

    await show([MORTGAGE, DEBT]);
    before = stored();
    click(create());
    expect(made(ctx.fixedExpenses)).toHaveLength(2);
    expect(ctx.savings).toBe(before.savings);
  });

  it('makes no duplicates on a double click, a render after it, or a later row', async () => {
    await show(MIXED);
    const first = create()!;
    // Both clicks land before the panel draws again.
    act(() => { first.click(); first.click(); });
    const rowsOf = () => [...made(ctx.savings), ...made(ctx.fixedExpenses)].map(r => r.allocationId);
    expect(rowsOf()).toEqual(['account', 'fund', 'rest', 'mortgage', 'debt']);

    const after = stored();
    act(() => root.render(tree()));
    expect(create()).toBeUndefined();
    expect(sync()).toBeUndefined();
    expect(ctx.savings).toBe(after.savings);
    expect(ctx.fixedExpenses).toBe(after.fixedExpenses);

    // Only the new row is activated; the running ones stay as they are.
    act(() => ctx.updateSavingsAllocation('rest', { destinationKind: 'bufferAccount' }));
    act(() => ctx.setSavings(ctx.savings.filter(s => s.id !== 'hand')));
    const running = stored();
    click(create());
    expect(ctx.savings.slice(0, -1)).toEqual(running.savings);
    expect(ctx.savings.at(-1)).toMatchObject({ allocationId: 'rest', destinationKind: 'bufferAccount', amount: 2_100 });
    expect(ctx.fixedExpenses).toBe(running.fixedExpenses);
  });

  it('makes no second saving for a row whose own saving is paused, and says it is paused', async () => {
    await show([FUND, MORTGAGE]);
    click(create());
    const pause = (paused?: boolean) => act(() => ctx.setSavings(ctx.savings.map(s => (s.allocationId === 'fund' ? { ...s, paused } : s))));
    const chip = () => [...host.querySelectorAll('span')].some(s => s.textContent === t.expenseDestination.pausedLabel);
    expect(chip()).toBe(false);

    pause(true);
    expect(create()).toBeUndefined();
    expect(() => viaMcp(createPlanTransfers)).toThrow(/already has a transfer/);
    expect(chip()).toBe(true);
    // The paused 1 000 is not counted as running: the buffer's 500 and the mortgage's 2 000 are.
    expect(host.textContent).toContain(sa.alreadyAutomated.replace('{amount}', ctx.formatCurrencyShort(2_500)));

    pause(undefined);
    expect(create()).toBeUndefined();
    expect(chip()).toBe(false);

    // Deleted: the row can be activated again, once.
    act(() => ctx.setSavings(ctx.savings.filter(s => s.allocationId !== 'fund')));
    click(create());
    expect(made(ctx.savings)).toMatchObject([{ allocationId: 'fund', amount: 1_000 }]);
  });

  it('skips rows with no amount and saves only real numbers', async () => {
    await show([
      { ...ACCOUNT, percent: 0 },
      { ...MORTGAGE, amount: undefined },
      { ...DEBT, percent: NaN },
      { ...FUND, amount: 0 },
      { id: 'bsu', percent: undefined as unknown as number, destinationKind: 'bsu' },
    ]);
    expect(create()).toBeUndefined();

    // One good row of each sort beside the empty ones.
    act(() => ctx.updateSavingsAllocation('account', { percent: 30 }));
    act(() => ctx.updateSavingsAllocation('mortgage', { amount: 1_500.4 }));
    const mcp = viaMcp(createPlanTransfers);
    click(create());
    const s = saved(stored());
    // 30 % of 8 500, and its share of the 38 500 the paydown leaves.
    expect(made(s.savings)).toMatchObject([{ allocationId: 'account', amount: 2_550, percent: 6.6234 }]);
    expect(made(s.fixedExpenses)).toMatchObject([{ allocationId: 'mortgage', amount: 1_500 }]);
    expect(noIds(stored())).toEqual(noIds(mcp));
  });

  it('offers nothing when the month has no money left to share', async () => {
    await show([ACCOUNT, DEBT, REST], { monthlyIncomes: { [NOW]: 15_000 } });
    expect(create()).toBeUndefined();
    expect(sync()).toBeUndefined();
  });
});

describe('SavingsAllocationPanel: syncing the amounts', () => {
  /** An activated plan, next to a hand-made saving with the same target as a row. */
  async function activated(rows: SavingsAllocation[]) {
    await show(rows);
    click(create());
    act(() => ctx.setSavings([...ctx.savings, { ...HAND_SAVING, id: 'hand-fund', destinationKind: 'portfolio' }]));
  }

  it('changes one field of the plan\'s own rows, only after the confirm, as the MCP does', async () => {
    await activated(MIXED);
    // The kr rows take 4 500, so the % rows share 5 500.
    act(() => ctx.updateSavingsAllocation('mortgage', { amount: 3_000 }));
    act(() => ctx.updateSavingsAllocation('fund', { amount: 1_500 }));
    const before = stored();
    const mcp = viaMcp(syncPlanAmounts);

    click(sync());
    expect(ctx.savings).toBe(before.savings);
    expect(ctx.fixedExpenses).toBe(before.fixedExpenses);
    click([...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent === t.cancel) as HTMLElement);
    expect(confirmSync()).toBeUndefined();
    expect(ctx.savings).toBe(before.savings);
    expect(ctx.fixedExpenses).toBe(before.fixedExpenses);

    click(sync());
    click(confirmSync());
    const want: Record<string, object> = {
      account: { percent: 7.6602 }, // 2 750 of 35 900; its stored kroner stay
      fund: { amount: 1_500 },
      mortgage: { amount: 3_000 },
      debt: { amount: 1_100 },
    };
    const patched = <T extends { allocationId?: string }>(rows: T[]) => rows.map(r => ({ ...r, ...want[r.allocationId ?? ''] }));
    expect(ctx.savings).toEqual(patched(before.savings));
    expect(ctx.fixedExpenses).toEqual(patched(before.fixedExpenses));
    expect(stored()).toEqual(mcp);
    expect(sync()).toBeUndefined();
    expect(confirmSync()).toBeUndefined();
  });

  it('writes only the list that has a change', async () => {
    await activated([FUND, MORTGAGE]);
    act(() => ctx.updateSavingsAllocation('fund', { amount: 1_200 }));
    let before = stored();
    click(sync());
    click(confirmSync());
    expect(made(ctx.savings)).toMatchObject([{ amount: 1_200 }]);
    expect(ctx.fixedExpenses).toBe(before.fixedExpenses);

    act(() => ctx.updateSavingsAllocation('mortgage', { amount: 2_500 }));
    before = stored();
    click(sync());
    click(confirmSync());
    expect(made(ctx.fixedExpenses)).toMatchObject([{ amount: 2_500 }]);
    expect(ctx.savings).toBe(before.savings);
  });

  it('saves a real number for a row set to nothing, and over a missing or broken figure', async () => {
    await activated([ACCOUNT, FUND, MORTGAGE, DEBT]);
    act(() => ctx.updateSavingsAllocation('mortgage', { amount: undefined }));
    act(() => ctx.updateSavingsAllocation('debt', { percent: NaN }));
    act(() => ctx.setSavings(ctx.savings.map(s => (
      s.allocationId === 'account' ? { ...s, percent: undefined } : s.allocationId === 'fund' ? { ...s, amount: NaN } : s))));
    click(sync());
    click(confirmSync());
    const s = saved(stored());
    // 50 % of 9 000, of the whole 40 000: nothing is paid down any more.
    expect(made(s.savings)).toMatchObject([{ allocationId: 'account', percent: 11.25 }, { allocationId: 'fund', amount: 1_000 }]);
    expect(made(s.fixedExpenses)).toMatchObject([{ allocationId: 'mortgage', amount: 0 }, { allocationId: 'debt', amount: 0 }]);
    expect(sync()).toBeUndefined();
  });

  it('is not offered while another month is viewed', async () => {
    await activated([FUND]);
    act(() => ctx.updateSavingsAllocation('fund', { amount: 1_200 }));
    expect(sync()).toBeDefined();
    act(() => ctx.setCurrentMonth(new Date(2026, 6, 1)));
    expect(sync()).toBeUndefined();
  });
});
