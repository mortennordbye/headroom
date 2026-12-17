import { test, expect, putBlob, seedBlob } from './fixtures';

// A bookmark clicked on another site sends this tab to the import window with
// an empty payload, and the data comes later into the same tab (made-up figures).
const link = (payload: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(payload))));

test('Skatteetaten: the waiting window names the tab and takes the data when it comes', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/salary#skatteetaten-import=');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toContainText('Venter på dataene');
  await expect(dialog.getByText('Headroom: Skatteetaten', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.name)).toBe('headroom-skatteetaten');
  expect(page.url()).not.toContain('#');

  const exp = {
    format: 'headroom-skatteetaten', version: 1, fetchedAt: '2026-12-17',
    months: [{ period: '2020-01', employer: 'FIRMA A AS', gross: 40000, cash: 40000, withheld: 10000, base: 40000, holidayPaid: 0 }],
    assessments: [], taxCard: null, prognosis: null,
  };
  await page.evaluate((h) => { window.location.hash = h; }, `skatteetaten-import=${link({ v: 1, bv: 2, src: 'skatteetaten', exp })}`);
  await expect(dialog.getByText('Steg 2 av 2', { exact: false })).toBeVisible();
  await expect(dialog.getByRole('status')).toHaveCount(0);
});

test('Nordnet: the waiting window opens on «Hent tallene»', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/assets#holdings-import=');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toContainText('Venter på dataene');
  await expect(dialog.getByText('Steg 2 av 3 · Hent tallene')).toBeVisible();
  await expect(dialog.getByText('Headroom: Nordnet', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.name)).toBe('headroom-nordnet');
});
