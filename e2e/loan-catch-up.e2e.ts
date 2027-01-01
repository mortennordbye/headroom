import type { APIRequestContext, Page } from '@playwright/test';
import { test, expect, putBlob, getBlob, seedBlob } from './fixtures';

// Several catch-up prompts on one loan post together at the last answer
// (seed data is nb locale).

const monthsBack = (n: number) => {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() - n, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
};

async function openWithLateLoan(page: Page, request: APIRequestContext, months = 3, change?: (blob: ReturnType<typeof seedBlob>) => void) {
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
  change?.(blob);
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

test('a payment that follows a serial loan posts its falling amount with the other answers', async ({ page, request }) => {
  await openWithLateLoan(page, request, 3, (blob) => {
    Object.assign((blob.debts as object[])[0], { loanType: 'serial', minPayment: 3000 });
    blob.fixedExpenses = (blob.fixedExpenses as { id: string }[]).filter((e) => e.id !== 'R2')
      .map((e) => (e.id === 'R1' ? { ...e, amount: 3000, followsLoan: true } : e));
  });
  await answer(page, 'Avdrag', 'Ta igjen alt', OPEN);
  expect(await owed(request)).toBe(100_000);
  await answer(page, 'Ekstra', 'Ta igjen alt', 'til sammen, med alle betalingene på det.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // 2000 of principal and 1000 extra in each month; the last payment has 1 % of 94 000 in it.
  await expect.poll(() => owed(request)).toBe(91_000);
  const { blob } = await getBlob(request);
  expect((blob.fixedExpenses as { id: string }[]).find((e) => e.id === 'R1')).toMatchObject({ amount: 2_940, lastPostedMonth: monthsBack(0) });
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

test('a debt dialog open when a question comes up saves on what the answer posted', async ({ page, request }) => {
  const before = await openWithLateLoan(page, request, 0);
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  await page.goto('/assets');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Rediger — Lån' }).last().click();
  await page.getByLabel('Navn:').fill('Billån');
  const { blob } = await getBlob(request);
  blob.fixedExpenses = (blob.fixedExpenses as { id: string }[]).filter((e) => e.id === 'R1').map((e) => ({ ...e, amount: 3000, lastPostedMonth: monthsBack(2) }));
  await putBlob(request, blob);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const question = page.getByRole('dialog', { name: 'Ta igjen automatiseringer' });
  // The dialog under the question does not take the focus back when the app renders.
  await expect(question.getByText('Ta igjen 2 måneder')).toBeFocused();
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); });
  await page.waitForTimeout(700);
  await expect(question.getByText('Ta igjen 2 måneder')).toBeFocused();
  await question.getByRole('button', { name: 'Ta igjen alt' }).click();
  await expect(question).toHaveCount(0);
  // The draft is still there.
  await expect(page.getByLabel('Navn:')).toHaveValue('Billån');
  await page.getByRole('dialog').getByRole('button', { name: 'Lagre' }).click();
  await expect.poll(async () => ((await getBlob(request)).blob.debts as { name: string }[])[0].name).toBe('Billån');
  expect(await owed(request)).toBe(95_980);
});

test('only the buttons answer a question: Escape, Back, a click outside and typing do not', async ({ page, request }) => {
  const before = await openWithLateLoan(page, request);
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  await page.goto('/budget');
  const { rev } = await getBlob(request);
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('«Avdrag»');
  const text = dialog.getByText('Ta igjen 3 måneder');
  await expect(text).toBeFocused();
  for (const key of ['Space', 'Enter', 'Escape']) await page.keyboard.press(key);
  await page.mouse.click(5, 5);
  await expect(text).toBeFocused();
  for (let i = 0; i < 3; i++) {
    await page.evaluate(() => history.back());
    await page.waitForTimeout(150);
  }
  expect(new URL(page.url()).pathname).toBe('/budget');
  await expect(dialog).toContainText('«Avdrag»');
  // Tab stays in the dialog, both ways, and each new question starts on its text.
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Ta igjen alt' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Bare denne måneden' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(dialog).toContainText('«Lite avdrag»');
  await expect(text).toBeFocused();
  await page.waitForTimeout(700);
  expect((await getBlob(request)).rev).toBe(rev);
  expect(await owed(request)).toBe(100_000);
});
