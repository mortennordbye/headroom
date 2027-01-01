/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import { test, expect, getBlob, putBlob, seedBlob, type Blob } from './fixtures';

// A user who skips the guide starts on example numbers. The app says so, and one
// form replaces them.

const EXAMPLES = [
  { id: '1', name: 'Huslån', amount: 12000, type: 'fixed' },
  { id: '2', name: 'Felleskostnader', amount: 3000, type: 'fixed' },
  { id: '3', name: 'Forsikring', amount: 400, type: 'insurance' },
  { id: '4', name: 'Strøm', amount: 1000, type: 'fixed' },
  { id: '5', name: 'Trening', amount: 500, type: 'subscription' },
  { id: '6', name: 'Mobil', amount: 400, type: 'subscription' },
  { id: '7', name: 'Mat', amount: 5000, type: 'variable' },
];

const newUser = (): Blob => ({
  ...seedBlob(), income: 55000, salaries: [], jobs: [], bonuses: [], overtime: [], monthlyIncomes: {}, payslips: {},
  dailyTransactions: [], savings: [], debts: [], savingsAllocations: [], balanceSnapshots: {}, fixedExpenses: EXAMPLES, touched: {},
});
const notice = (page: Page) => page.getByText(/(er eksempler|er et eksempel)\. Bytt/);

test.afterAll(async ({ request }) => { await putBlob(request, seedBlob()); });

test('the examples are named on both pages, and the form replaces them', async ({ page, request }) => {
  await putBlob(request, newUser());
  await page.goto('/');
  await expect(notice(page)).toHaveText('Inntekten og 7 faste utgifter er eksempler. Bytt dem ut, så viser Headroom dine tall.');
  await expect(page.getByText(/· eksempeltall$/)).toBeVisible();
  await expect(page.getByText(/markedsforutsetninger bruker fortsatt/)).toHaveCount(0);

  await page.goto('/budget');
  await expect(notice(page)).toBeVisible();
  await expect(page.getByText('auto fra lønn', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Eksempel', { exact: true })).toHaveCount(7);

  await page.getByRole('button', { name: 'Bruk mine tall' }).click();
  const dialog = page.getByRole('dialog', { name: 'Bruk mine tall' });
  // A bad amount is refused and nothing is saved.
  await dialog.getByLabel('Beløp per måned — Huslån').fill('abc');
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Huslån må være et positivt tall');

  await dialog.getByLabel('Utbetalt per måned').fill('40 000');
  await dialog.getByLabel('Beløp per måned — Huslån').fill('9 500,50');
  await dialog.getByLabel('Navn på utgift').first().fill('Husleie');
  await dialog.getByRole('button', { name: 'Slett — Trening' }).click();
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(notice(page)).toHaveCount(0);

  await expect.poll(async () => (await getBlob(request)).blob.income).toBe(40000);
  const { blob } = await getBlob(request);
  const saved = blob.fixedExpenses as typeof EXAMPLES;
  expect(saved.map(e => [e.id, e.name, e.amount])).toEqual(
    EXAMPLES.filter(e => e.id !== '5').map(e => (e.id === '1' ? ['1', 'Husleie', 9500.5] : [e.id, e.name, e.amount])));

  // What was saved is the user's, also where it equals the example.
  await page.reload();
  await expect(page.getByText('Husleie', { exact: true }).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByText('Eksempel', { exact: true })).toHaveCount(0);
});

test('Cancel keeps the examples, and "Fjern alle" removes them only at save', async ({ page, request }) => {
  await putBlob(request, newUser());
  await page.goto('/budget');
  const open = async () => {
    await page.getByRole('button', { name: 'Bruk mine tall' }).click();
    await page.getByRole('button', { name: 'Fjern alle', exact: true }).click();
  };
  await open();
  await page.getByRole('dialog').getByRole('button', { name: 'Avbryt' }).last().click();
  await expect(notice(page)).toBeVisible();
  await expect(page.getByText('Eksempel', { exact: true })).toHaveCount(7);
  await open();
  await page.getByRole('button', { name: 'Lagre', exact: true }).click();
  await expect(notice(page)).toHaveCount(0);
  await expect.poll(async () => ((await getBlob(request)).blob.fixedExpenses as object[]).length).toBe(0);
});

test('a user with their own numbers sees no message', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  for (const path of ['/', '/budget']) {
    await page.goto(path);
    await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(notice(page)).toHaveCount(0);
  }
});

test('the message does not show while the stored data is still loading', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/data', async (route) => { await held; await route.continue(); });
  await page.goto('/budget');
  // The start values are on screen: the example expenses, before the user's own.
  await expect(page.getByText('Trening', { exact: true }).first()).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByText('Eksempel', { exact: true })).toHaveCount(0);
  release();
  await page.waitForLoadState('networkidle');
  await expect(notice(page)).toHaveCount(0);
});
