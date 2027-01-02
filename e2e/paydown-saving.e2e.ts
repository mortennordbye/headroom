import type { Locator, Page } from '@playwright/test';
import { test, expect, putBlob, seedBlob, type Blob } from './fixtures';

// A loan paydown the savings allocation set up is saving, not a fixed cost. With
// one active, every saving/spending split must still add up to the month's
// income, through the real FinanceContext (seed data is nb locale).

const INCOME = 55_000;
const PAYDOWN = 3_000;
const TARGET_PCT = 20;

/** "21 100,00 kr" / "-1 234 kr" with whatever spaces the locale formatter uses. */
function kr(text: string): number {
  const m = text.replace(/[\s\u00a0\u202f]/g, '').match(/-?\d+(?:,\d+)?/);
  return m ? Math.round(Number(m[0].replace(',', '.'))) : NaN;
}

function withPlanPaydown() {
  const blob = seedBlob();
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  blob.monthlyIncomes = { ...(blob.monthlyIncomes as Record<string, number>), [month]: INCOME };
  blob.savingsTargetPercent = TARGET_PCT;
  blob.savingsAllocations = [
    { id: 'm', percent: 0, mode: 'amount', amount: PAYDOWN, destinationKind: 'mortgage' },
    { id: 'r', percent: 0, mode: 'rest', destinationKind: 'bsu' },
  ];
  blob.fixedExpenses = [
    ...(blob.fixedExpenses as object[]),
    { id: 'pm', name: 'Ekstra nedbetaling', amount: PAYDOWN, type: 'fixed', destinationKind: 'mortgage', lastPostedMonth: month, allocationId: 'm' },
  ];
  // Only the plan's own rest transfer, so nothing hand-made overfills the target.
  blob.savings = [{ ...(blob.savings as object[])[0], mode: 'rest', allocationId: 'r' }];
  return blob;
}

function addPurchaseToday(blob: Blob, amount: number) {
  const now = new Date();
  const date = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  (blob.dailyTransactions as object[]).push({ id: 'e2e-buy', date, description: 'Butikk', amount, category: 'other', kind: 'expense' });
}

/** The value next to a label, read from the element that holds both. */
async function valueBeside(page: Page, scope: string, label: string): Promise<number> {
  const text = await page.locator(scope).filter({ has: page.getByText(label, { exact: true }) }).last().innerText();
  return kr(text.slice(text.indexOf(label) + label.length));
}

/** A Budget stat card's value (StatCard: the title span, then the value). */
async function statCard(page: Page, title: string): Promise<number> {
  const card = page.getByRole('main')
    .locator(`xpath=.//span[normalize-space()="${title}"]/parent::div[contains(@class, "rounded-[8px]")]`);
  const text = await card.first().innerText();
  return kr(text.slice(text.indexOf(title) + title.length));
}

/** The "left to spend" card, on either page. */
const leftCard = (page: Page) => page.getByRole('main').getByText('Igjen å bruke', { exact: true }).first()
  .locator('xpath=ancestor::div[contains(@class, "rounded-[8px]")][1]');
/** One of the card's figures, by the label over it. */
const figureIn = async (card: Locator, label: string) =>
  kr((await card.getByText(label, { exact: true }).locator('xpath=following-sibling::div').innerText()).replace('−', '-'));

test('Budget and Dashboard splits add up to income with a plan paydown active', async ({ page, request }) => {
  const blob = withPlanPaydown();
  // Without a purchase this month the card says "Kan bruke", so the 1st would fail.
  addPurchaseToday(blob, 250);
  await putBlob(request, blob);
  // Every listed fixed expense, the paydown row included.
  const listTotal = (blob.fixedExpenses as { amount: number }[]).reduce((sum, e) => sum + e.amount, 0);

  await page.goto('/budget');
  const plan = '[data-tour="budget-plan"]';
  await expect(page.locator(plan)).toBeVisible();
  // The paydown's row is listed once the stored blob has loaded.
  await expect(page.getByText('Ekstra nedbetaling', { exact: true }).first()).toBeVisible();
  const canSpend = await valueBeside(page, `${plan} [role="presentation"]`, 'Kan bruke');
  const saving = await valueBeside(page, `${plan} [role="presentation"]`, 'Sparing');
  const pieFixed = await valueBeside(page, `${plan} [role="button"][aria-pressed]`, 'Faste Utgifter');
  const pieSaving = await valueBeside(page, `${plan} [role="button"][aria-pressed]`, 'Sparing');
  const pieSpend = await valueBeside(page, `${plan} [role="button"][aria-pressed]`, 'Kan bruke');
  const statFixed = await statCard(page, 'Faste Utgifter');
  const statLeft = await figureIn(leftCard(page), 'Igjen nå');
  expect(await figureIn(leftCard(page), 'Startet med')).toBe(canSpend);

  // The paydown is in the saving, not in the fixed costs: the card is the list
  // total less the paydown, a line under the list says so, and the saving is
  // the target share of income less the other fixed costs.
  expect(statFixed).toBe(listTotal - PAYDOWN);
  await expect(page.getByText('Ekstra nedbetaling fra sparefordelingen, regnet som sparing', { exact: true })).toBeVisible();
  expect(saving).toBe(Math.round((INCOME - (listTotal - PAYDOWN)) * TARGET_PCT / 100));
  expect(saving).toBe(pieSaving);
  expect(saving).toBeGreaterThanOrEqual(PAYDOWN);
  expect(pieFixed).toBe(statFixed);
  expect(pieSpend).toBe(canSpend);
  expect(statFixed + saving + canSpend).toBe(INCOME);
  expect(pieFixed + pieSaving + pieSpend).toBe(INCOME);

  await page.goto('/');
  // The Budget Health composition legend (LegendItem: dot + name, then value).
  const legend = async (label: string) => {
    const item = page.getByRole('main')
      .locator(`xpath=.//span[normalize-space()="${label}"]/parent::div[contains(@class, "mb-1")]/parent::div`);
    const text = await item.first().innerText();
    return kr(text.slice(text.indexOf(label) + label.length));
  };
  // Wait for the loaded blob, not the first render's defaults.
  await expect.poll(() => legend('Faste Utgifter')).toBe(statFixed);
  const dashFixed = await legend('Faste Utgifter');
  const dashSaving = await legend('Sparing');
  const spent = await legend('Brukt denne måneden');
  const remaining = await legend('Igjen å bruke');
  expect(dashFixed).toBe(statFixed);
  expect(dashFixed + dashSaving + spent + remaining).toBe(INCOME);
  // One figure for what is left: the plan less the spend, the same on both pages.
  expect(remaining).toBe(canSpend - spent);
  expect(statLeft).toBe(remaining);
});

test('a purchase lowers "Igjen å bruke" by its amount on both pages, and overspending makes it negative', async ({ page, request }) => {
  // The label is "Kan bruke" until the stored purchases have loaded, so waiting for it waits for the data.
  const figure = async (path: string) => {
    await page.goto(path);
    await expect(leftCard(page)).toBeVisible();
    return figureIn(leftCard(page), 'Igjen nå');
  };
  const spend = async (amount: number) => {
    const blob = withPlanPaydown();
    addPurchaseToday(blob, amount);
    await putBlob(request, blob);
    const budget = await figure('/budget');
    expect(await figure('/')).toBe(budget);
    return budget;
  };
  const before = await spend(100);
  expect(await spend(200)).toBe(before - 100);
  expect(await spend(200_000)).toBe(before - 199_900);
});

test('fixed costs and saving above the income: the card and the bar both say so', async ({ page, request }) => {
  const blob = withPlanPaydown();
  blob.savingsAllocations = [];
  blob.fixedExpenses = [{ id: 'f', name: 'Huslån', amount: 66_100, type: 'fixed' }];
  blob.savings = [{ id: 's', name: 'Buffer', amount: 6_200, mode: 'amount', destinationKind: 'bufferAccount' }];
  // No purchases: the seed has some in the current month from its second day.
  blob.dailyTransactions = [];
  await putBlob(request, blob);
  await page.goto('/');
  const reason = page.getByText(/^Faste utgifter og sparing er 17\s300\skr mer enn inntekten$/);
  await expect(reason).toHaveCount(2);
  // The bar shows the parts next to each other, not the fixed costs alone.
  const parts = page.getByLabel('Budsjettsammensetning', { exact: true }).locator('div');
  expect(await parts.count()).toBeGreaterThan(1);
  await page.goto('/budget');
  await expect(reason).toHaveCount(1);

  // With purchases: both pages start below zero and take the purchases off from there.
  addPurchaseToday(blob, 9_000);
  await putBlob(request, blob);
  for (const path of ['/budget', '/']) {
    await page.goto(path);
    await expect(leftCard(page).getByText(/^Startet i minus: faste utgifter og sparing er 17\s300\skr mer enn inntekten$/)).toBeVisible();
    expect(await figureIn(leftCard(page), 'Startet med')).toBe(-17_300);
    expect(await figureIn(leftCard(page), 'Igjen nå')).toBe(-26_300);
  }
});
