/// <reference lib="dom" />
import { test, expect, putBlob, seedBlob } from './fixtures';

const ROUTES = ['/', '/budget', '/assets', '/bolig', '/salary', '/forecast', '/pension', '/companies', '/employer-cost', '/year', '/settings'];

test.beforeAll(async ({ request }) => {
  await putBlob(request, seedBlob());
});

// Between the phone and the PC layout the overview went out over the edge.
for (const width of [768, 820]) {
  test(`no page scrolls sideways at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    for (const route of ROUTES) {
      await page.goto(route);
      await expect(page.getByRole('main').getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      expect(await page.evaluate(() => document.documentElement.scrollWidth), route).toBeLessThanOrEqual(width);
    }
  });
}

test('the edit and delete buttons on a row show at keyboard focus and on hover', async ({ page }) => {
  await page.goto('/budget');
  const card = page.locator('[data-tour="fixed-expenses"]');
  const button = card.getByRole('button', { name: /^Slett —/ }).first();
  await expect(button).toHaveCSS('opacity', '0');
  // From the control before it, by keyboard, as a user does.
  await button.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(button).toBeFocused();
  await expect(button).toHaveCSS('opacity', '1');
  await button.blur();
  await expect(button).toHaveCSS('opacity', '0');
  await button.hover();
  await expect(button).toHaveCSS('opacity', '1');
});

test('the page says which language it is in, and the forecast sliders have names', async ({ page, request }) => {
  await page.goto('/forecast');
  await expect(page.locator('html')).toHaveAttribute('lang', 'nb');
  await expect(page.getByRole('slider', { name: 'Årlig lønnsøkning' })).toBeVisible();
  await expect(page.getByRole('slider', { name: 'Forventet inflasjon' })).toBeVisible();
  const blob = seedBlob();
  blob.lang = 'en';
  await putBlob(request, blob);
  await page.goto('/forecast');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await putBlob(request, seedBlob());
});

test('an amount above 1 million is not cut on a tile at 320 px', async ({ page, request }) => {
  const blob = seedBlob();
  for (const salary of blob.salaries as { grossAnnual: number }[]) salary.grossAnnual = 1_234_567;
  await putBlob(request, blob);
  await page.setViewportSize({ width: 320, height: 800 });
  for (const route of ['/salary', '/employer-cost', '/forecast']) {
    await page.goto(route);
    // The tiles shrink an amount to one line (FitText); one that still does not fit is clipped.
    const amounts = page.getByRole('main').locator('span.overflow-hidden.md\\:text-\\[24px\\] > span');
    await expect(amounts.filter({ hasText: /\d\s\d{3}\s\d{3}/ }).first()).toBeVisible();
    expect(await amounts.evaluateAll((els) => els
      .filter((e) => e.getBoundingClientRect().width > e.parentElement!.clientWidth + 0.5)
      .map((e) => e.textContent)), route).toEqual([]);
  }
  await putBlob(request, seedBlob());
});
