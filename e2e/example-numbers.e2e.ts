/// <reference lib="dom" />
import type { Page } from '@playwright/test';
import { test, expect, getBlob, putBlob, quietBlob, seedBlob, type Blob } from './fixtures';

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
  await expect(dialog.getByRole('alert')).toHaveText('Skriv beløpet for Huslån som et tall over 0.');
  await expect(dialog.getByLabel('Beløp per måned — Huslån')).toBeFocused();

  await dialog.getByLabel('Utbetalt per måned').fill('40 000');
  await dialog.getByLabel('Beløp per måned — Huslån').fill('9 500,50');
  await dialog.getByLabel('Navn på utgift — Huslån').fill('Husleie');
  await dialog.getByRole('button', { name: 'Slett — Trening' }).click();
  await expect(dialog.getByRole('button', { name: 'Slett — Mobil' })).toBeFocused();
  // The amount is plain while it is edited, and grouped again at blur.
  const food = dialog.getByLabel('Beløp per måned — Mat');
  await food.focus();
  await expect(food).toHaveValue('5000');
  await food.evaluate((el: HTMLInputElement) => el.setSelectionRange(el.value.length, el.value.length));
  await food.press('Backspace');
  await food.blur();
  await expect(food).toHaveValue('500');
  // Typing over a selected amount replaces it.
  await food.selectText();
  await page.keyboard.type('5000');
  await food.blur();
  await expect(food).toHaveValue(/^5\s000$/);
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

  // The income is the user's, not worked out from a salary, and can be corrected.
  await expect(page.getByText('din inntekt', { exact: true })).toBeVisible();
  await expect(page.getByText('auto fra lønn', { exact: true })).toHaveCount(0);
  await expect(page.getByText(/auto-beregnet/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Endre for alle måneder' }).click();
  await page.getByRole('dialog').getByLabel('Utbetalt per måned').fill('41000');
  await page.getByRole('dialog').getByRole('button', { name: 'Lagre', exact: true }).click();
  await expect.poll(async () => (await getBlob(request)).blob.income).toBe(41000);
});

test('Save keeps what another client changed while the form was open', async ({ page, request }) => {
  await putBlob(request, newUser());
  await page.goto('/budget');
  await page.getByRole('button', { name: 'Bruk mine tall' }).click();
  const blob = await quietBlob(request);
  await putBlob(request, { ...blob, fixedExpenses: EXAMPLES.map(e => (e.id === '7' ? { ...e, amount: 6200 } : e)) });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('[data-tour="fixed-expenses"]')).toContainText(/6\s200,00/);
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Beløp per måned — Huslån').fill('9000');
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect.poll(async () => ((await getBlob(request)).blob.fixedExpenses as typeof EXAMPLES).filter(e => ['1', '7'].includes(e.id)).map(e => e.amount)).toEqual([9000, 6200]);
});

test('Save leaves the example income an example when the months have their own', async ({ page, request }) => {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  await putBlob(request, { ...newUser(), monthlyIncomes: { [month]: 42000 } });
  await page.goto('/budget');
  await page.getByRole('button', { name: 'Bruk mine tall' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Beløp per måned — Huslån').fill('9000');
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect.poll(async () => ((await getBlob(request)).blob.fixedExpenses as typeof EXAMPLES).find(e => e.id === '1')?.amount).toBe(9000);
  expect(Object.keys((await quietBlob(request)).touched as object)).not.toContain('income');
  // The next month still says it, and the amount for every month can be set there.
  await page.getByRole('button', { name: 'Neste måned' }).first().click();
  await expect(page.getByText('eksempel', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Endre for alle måneder' })).toBeVisible();
});

test('an English decimal comma is refused, not read as thousands', async ({ page, request }) => {
  await putBlob(request, { ...newUser(), lang: 'en' });
  await page.goto('/budget');
  await page.getByRole('button', { name: 'Use my numbers' }).click();
  const dialog = page.getByRole('dialog');
  const first = dialog.getByRole('textbox', { name: /Huslån/ }).last();
  await first.fill('9500,50');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(first).toBeFocused();
  await expect(first).toHaveValue('9500,50');
});

test('a later month that still uses the example income says so', async ({ page, request }) => {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  await putBlob(request, { ...newUser(), fixedExpenses: [], monthlyIncomes: { [month]: 42000 } });
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText(/· eksempeltall$/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Neste måned' }).first().click();
  await expect(page.getByText(/· eksempeltall$/)).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('the + on a group adds an expense of that type', async ({ page, request }) => {
  await putBlob(request, newUser());
  await page.goto('/budget');
  await page.getByRole('button', { name: 'Bruk mine tall' }).click();
  const dialog = page.getByRole('dialog');
  // Every group keeps its +, also after all the examples are gone.
  await dialog.getByRole('button', { name: 'Fjern alle' }).click();
  // A row left empty is not saved.
  await dialog.getByRole('button', { name: 'Legg til — Variabel' }).click();
  await dialog.getByRole('button', { name: 'Legg til — Abonnement' }).click();
  await expect(dialog.getByLabel('Navn på utgift — Ny fast utgift').last()).toBeFocused();
  await page.keyboard.type('Strømming');
  // An amount is needed.
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Skriv beløpet for Strømming som et tall over 0.');
  await dialog.getByLabel('Beløp per måned — Strømming').fill('129');
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(async () => ((await getBlob(request)).blob.fixedExpenses as typeof EXAMPLES).map(e => [e.name, e.amount, e.type])).toEqual([['Strømming', 129, 'subscription']]);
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
