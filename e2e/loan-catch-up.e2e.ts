import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, putBlob, getBlob, seedBlob } from './fixtures';

// Several catch-up prompts on one loan post together at the last answer
// (seed data is nb locale).

const monthsBack = (n: number) => {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() - n, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
};

async function openWithLateLoan(page: Page, request: APIRequestContext, months = 3) {
  const blob = seedBlob();
  const row = { type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: monthsBack(months) };
  blob.debts = [{ id: 'loan', name: 'Lån', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }];
  blob.savingsAllocations = [{ id: 'row', percent: 10, destinationKind: 'debt', debtId: 'loan' }];
  blob.fixedExpenses = [
    { id: 'P', name: 'Ekstra', amount: 1000, allocationId: 'row', ...row },
    { id: 'R2', name: 'Lite avdrag', amount: 600, ...row },
    { id: 'R1', name: 'Avdrag', amount: 900, ...row },
  ];
  blob.savings = [];
  await putBlob(request, blob);
  const { rev } = await getBlob(request);
  await page.goto('/');
  return rev;
}
const answer = async (page: Page, name: string, button: string, says: string) => {
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(`«${name}»`);
  await expect(dialog).toContainText(says);
  await dialog.getByRole('button', { name: button }).click();
};
const OPEN = 'Saldoen endres når du har svart på alle.';
const owed = async (request: APIRequestContext) => ((await getBlob(request)).blob.debts as { balance: number }[])[0].balance;

test('catch-up prompts on one loan post together, also after a reload in the middle', async ({ page, request }) => {
  await openWithLateLoan(page, request);
  await answer(page, 'Avdrag', 'Ta igjen alt', OPEN);
  await expect(page.getByRole('dialog')).toContainText('«Lite avdrag»');
  await page.reload();
  await answer(page, 'Avdrag', 'Bare denne måneden', OPEN);
  await answer(page, 'Lite avdrag', 'Ta igjen alt', OPEN);
  expect(await owed(request)).toBe(100_000);
  await answer(page, 'Ekstra', 'Ta igjen alt', 'til sammen, med alle betalingene på det.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Two months of 1 % interest and 1600 paid, then one with 2500 paid.
  await expect.poll(() => owed(request)).toBe(97_282);
});

test('a loan another client answered for while a prompt was open is not posted twice', async ({ page, request }) => {
  const before = await openWithLateLoan(page, request);
  // The tab saves this month's snapshots first, so the other client's write meets no save under way.
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  await answer(page, 'Avdrag', 'Ta igjen alt', OPEN);
  await answer(page, 'Lite avdrag', 'Ta igjen alt', OPEN);
  const { blob } = await getBlob(request);
  (blob.debts as { balance: number }[])[0].balance = 95_000;
  for (const e of blob.fixedExpenses as { lastPostedMonth: string }[]) e.lastPostedMonth = monthsBack(0);
  await putBlob(request, blob);
  // Back on the tab, the app loads the newer data and has nothing left to ask.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await owed(request)).toBe(95_000);
});

test('answers post when the last open question goes away', async ({ page, request }) => {
  const before = await openWithLateLoan(page, request);
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  await page.waitForLoadState('networkidle');
  await answer(page, 'Avdrag', 'Ta igjen alt', OPEN);
  await answer(page, 'Lite avdrag', 'Ta igjen alt', OPEN);
  await expect(page.getByRole('dialog')).toContainText('«Ekstra»');
  const { blob } = await getBlob(request);
  blob.fixedExpenses = (blob.fixedExpenses as { id: string }[]).filter((e) => e.id !== 'P');
  await putBlob(request, blob);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await answer(page, 'Lite avdrag', 'Ta igjen alt', 'til sammen, med alle betalingene på det.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Three months of 1 % interest and 1500 paid.
  await expect.poll(() => owed(request)).toBe(98_485);
});

test('a dialog that is open when a question comes up cannot save over the answer', async ({ page, request }) => {
  const before = await openWithLateLoan(page, request, 1);
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  await page.goto('/budget');
  await page.locator('[data-tour="fixed-expenses"] button').first().click();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.waitForLoadState('networkidle');
  const { blob } = await getBlob(request);
  for (const e of blob.fixedExpenses as { lastPostedMonth: string }[]) e.lastPostedMonth = monthsBack(3);
  await putBlob(request, blob);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('dialog')).toContainText('«Avdrag»');
  await expect(page.getByRole('dialog')).toHaveCount(1);
});
