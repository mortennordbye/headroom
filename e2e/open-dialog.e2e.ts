import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, putBlob, getBlob, seedBlob } from './fixtures';

// A dialog left open while the figures under it move: the turn of a month in the
// same tab, or another client. Saving it must not write the old figures back
// (seed data is nb locale).

const month = (n: number) => {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() + n, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
};
const day = (n: number, date: number) => new Date(new Date().getFullYear(), new Date().getMonth() + n, date, 12);
const look = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
type Row = Record<string, unknown>;
const stored = async (request: APIRequestContext) => {
  const { blob } = await getBlob(request);
  return { debt: (blob.debts as Row[])[0].balance, expense: (blob.fixedExpenses as Row[])[0] };
};

/** One payment of 3000 on a loan of 100 000 at 12 %, posted this month. */
async function openLoan(page: Page, request: APIRequestContext, path: string) {
  const blob = seedBlob();
  blob.debts = [{ id: 'loan', name: 'Billån', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }];
  blob.savings = [];
  blob.savingsAllocations = [];
  blob.fixedExpenses = [{ id: 'R', name: 'Avdrag', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: month(0) }];
  await putBlob(request, blob);
  const { rev } = await getBlob(request);
  await page.goto(path);
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(rev);
  await page.waitForLoadState('networkidle');
}

const editRate = async (page: Page) => {
  await page.getByRole('button', { name: 'Rediger — Billån' }).last().click();
  await page.getByLabel('Rente (% p.a.):').fill('11');
};
const editName = async (page: Page) => {
  await page.getByRole('button', { name: 'Rediger — Avdrag' }).first().click();
  await page.getByRole('dialog').getByRole('textbox').first().fill('Avdrag bil');
};
const save = async (page: Page) => {
  await page.getByRole('dialog').getByRole('button', { name: 'Lagre' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
};

for (const [name, path, edit, owes] of [
  ['debt', '/assets', editRate, 97_917],
  ['expense', '/budget', editName, 98_000],
] as const) {
  test(`the ${name} dialog open over the turn of a month posts the month once, after the save`, async ({ page, request }) => {
    await page.clock.setFixedTime(day(1, 0));
    await openLoan(page, request, path);
    await edit(page);
    await page.clock.setFixedTime(day(1, 2));
    const asked = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'HEAD');
    await look(page);
    await asked;
    await page.waitForTimeout(800); // longer than the save delay: nothing may post under the dialog
    expect((await stored(request)).debt).toBe(100_000);
    await save(page);
    await expect.poll(async () => (await stored(request)).debt).toBe(owes);
    expect((await stored(request)).expense.lastPostedMonth).toBe(month(1));
    await look(page);
    await page.waitForTimeout(800);
    expect((await stored(request)).debt).toBe(owes);
  });

  test(`the ${name} dialog saves on what another client posted while it was open`, async ({ page, request }) => {
    await page.clock.setFixedTime(day(1, 0));
    await openLoan(page, request, path);
    await edit(page);
    await page.clock.setFixedTime(day(1, 2));
    const { blob } = await getBlob(request);
    (blob.debts as Row[])[0].balance = 98_000;
    (blob.fixedExpenses as Row[])[0].lastPostedMonth = month(1);
    await putBlob(request, blob);
    const pulled = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'GET');
    await look(page);
    await pulled;
    const { rev } = await getBlob(request);
    await save(page);
    await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(rev);
    await page.waitForTimeout(800);
    const now = await stored(request);
    expect(now.debt).toBe(98_000);
    expect(now.expense.lastPostedMonth).toBe(month(1));
  });
}

test('a balance dialog saved untouched keeps what another client wrote', async ({ page, request }) => {
  test.setTimeout(90_000); // ten dialogs, each on a page of its own
  const seed = seedBlob();
  seed.savings = [{ id: 'sv', name: 'Månedssparing', amount: 2000, mode: 'amount', destinationKind: 'portfolio', lastPostedMonth: month(0), postedAmount: 2000 }];
  seed.fixedExpenses = [];
  const account = ((seed.assets as Row).savingsAccounts as Row[])[0];
  Object.assign(seed.assets as Row, { portfolioAccountType: 'aksjesparekonto', portfolioDeposits: 50_000, portfolioDepositsAsOf: `${month(-1)}-01` });
  await putBlob(request, seed);

  const assets = (b: Row) => b.assets as Row;
  const cases: { path: string; row: string | RegExp; at: (b: Row) => [Row, string]; value: unknown; mode?: string }[] = [
    { path: '/assets', row: 'Investeringsportefølje', at: (b) => [assets(b), 'portfolio'], value: 111_111 },
    { path: '/assets', row: /^Innskudd igjen på kontoen/, at: (b) => [assets(b), 'portfolioDeposits'], value: 77_777 },
    { path: '/assets', row: 'Bufferkonto', at: (b) => [assets(b), 'bufferAccount'], value: 22_222 },
    { path: '/assets', row: 'BSU-konto', at: (b) => [assets(b), 'bsu'], value: 133_333 },
    { path: '/assets', row: account.name as string, at: (b) => [(assets(b).savingsAccounts as Row[])[0], 'balance'], value: 44_444 },
    { path: '/assets', row: 'OTP-saldo', at: (b) => [b.pension as Row, 'otpBalance'], value: 155_555 },
    { path: '/bolig', row: 'Restgjeld', at: (b) => [assets(b), 'houseDebt'], value: 1_666_666 },
    { path: '/bolig', row: 'Saldo per', at: (b) => [b.homeowner as Row, 'currentMortgageBalanceAsOf'], value: month(-1), mode: 'transitioning' },
    { path: '/bolig', row: 'Gjenværende år', at: (b) => [b.homeowner as Row, 'nedbetalingstid'], value: 17 },
    { path: '/budget', row: 'Månedssparing', at: (b) => [(b.savings as Row[])[0], 'postedAmount'], value: 1234 },
  ];
  for (const { path, row, at, value, mode = 'homeowner' } of cases) {
    await test.step(`${path} ${String(row)}`, async () => {
      const { blob: start } = await getBlob(request);
      if (start.housingMode !== mode) await putBlob(request, { ...start, housingMode: mode });
      await page.goto(path);
      await page.waitForLoadState('networkidle');
      await page.waitForTimeout(700);
      const label = page.getByRole('main').getByText(row, { exact: true });
      // A button, or the label of a row that is clickable as a whole; it can also head a card.
      await label.and(page.locator('button *, button, .cursor-pointer *')).first().click();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      const { blob } = await getBlob(request);
      const [target, key] = at(blob);
      expect(target[key]).not.toBe(value);
      target[key] = value;
      await putBlob(request, blob);
      const pulled = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'GET');
      await look(page);
      await pulled;
      await page.waitForTimeout(100);
      await save(page);
      await page.waitForTimeout(900);
      const [after] = at((await getBlob(request)).blob);
      expect(after[key]).toBe(value);
    });
  }
});

test('the dialogs of a serial loan and of past rates save on what another client wrote', async ({ page, request }) => {
  const blob = seedBlob();
  blob.debts = [{ id: 'loan', name: 'Billån', type: 'consumer', balance: 100_000, rate: 12, minPayment: 3000, loanType: 'serial' }];
  blob.fixedExpenses = [{ id: 'R', name: 'Avdrag', amount: 3000, type: 'fixed', destinationKind: 'debt', debtId: 'loan', followsLoan: true, lastPostedMonth: month(0) }];
  blob.savings = [];
  blob.savingsAllocations = [];
  blob.housingMode = 'homeowner';
  blob.homeowner = { ...(blob.homeowner as Row), rente: 5, rateHistory: undefined };
  await putBlob(request, blob);
  const start = (await getBlob(request)).rev;
  await page.goto('/budget');
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(start);
  await page.waitForLoadState('networkidle');
  const other = async (write: (b: Row) => void) => {
    const now = (await getBlob(request)).blob;
    write(now);
    await putBlob(request, now);
    const pulled = page.waitForResponse((r) => r.url().endsWith('/api/data') && r.request().method() === 'GET');
    await look(page);
    await pulled;
  };

  // The followed amount falls while the expense is open for a new name.
  await editName(page);
  await other((b) => {
    Object.assign((b.debts as Row[])[0], { balance: 98_000, minPayment: 2980 });
    (b.fixedExpenses as Row[])[0].amount = 2980;
  });
  await save(page);
  await expect.poll(async () => (await stored(request)).expense.name).toBe('Avdrag bil');
  expect((await stored(request)).expense.amount).toBe(2980);

  // A past rate added here keeps the one another client added meanwhile.
  await page.goto('/bolig');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Legg til tidligere rente' }).click();
  await page.getByRole('dialog').getByLabel('Rente').first().fill('4');
  await page.getByRole('dialog').getByLabel('Siste måned med denne renten').fill('2024-05');
  await other((b) => { (b.homeowner as Row).rateHistory = [{ ratePct: 6, until: '2025-02' }]; });
  await save(page);
  await expect.poll(async () => ((await getBlob(request)).blob.homeowner as Row).rateHistory)
    .toEqual([{ ratePct: 4, until: '2024-05' }, { ratePct: 6, until: '2025-02' }]);
});
