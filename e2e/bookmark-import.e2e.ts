import { test, expect, putBlob, quietBlob, seedBlob } from './fixtures';

// A bookmark clicked on another site sends this tab to the import window with
// an empty payload; the data comes later in a new tab (made-up figures).
const link = (payload: unknown) => btoa(unescape(encodeURIComponent(JSON.stringify(payload))));

test('Skatteetaten: the waiting window closes when the data opens in another tab', async ({ page, context, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/salary#skatteetaten-import=');
  const waiting = page.getByRole('dialog');
  await expect(waiting.getByRole('status')).toContainText('Venter på dataene');
  await expect(waiting.getByText('Headroom: Skatteetaten', { exact: true })).toBeVisible();
  expect(page.url()).not.toContain('#');

  const exp = {
    format: 'headroom-skatteetaten', version: 1, fetchedAt: '2026-12-17',
    months: [{ period: '2020-01', employer: 'FIRMA A AS', gross: 40000, cash: 40000, withheld: 10000, base: 40000, holidayPaid: 0 }],
    assessments: [], taxCard: null, prognosis: null,
  };
  const second = await context.newPage();
  await second.goto(`/salary#skatteetaten-import=${link({ v: 1, bv: 2, src: 'skatteetaten', exp })}`);
  await expect(second.getByRole('dialog').getByText('Steg 2 av 2', { exact: false })).toBeVisible();
  await expect(waiting).toHaveCount(0);
});

test('Nordnet: an import answers the gain question, which never covers the import', async ({ page, context, request }) => {
  const blob = seedBlob();
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  Object.assign(blob.assets as object, { gainReviewMonth: month, gainReviewAmount: 5000 });
  await putBlob(request, blob);
  await page.goto('/');
  const question = page.getByRole('dialog', { name: 'Oppdater aksjesparekontoen' });
  // The button opens the import in its place; closing that brings the question back.
  await question.getByRole('button', { name: 'Importer beholdning' }).click();
  const importing = page.getByRole('dialog', { name: 'Importer beholdning' });
  await expect(importing).toBeVisible();
  await expect(question).toHaveCount(0);
  // Back closes the import, and does not leave the page.
  await page.goBack();
  await expect(importing).toHaveCount(0);
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Importer beholdning' }).click();

  // The bookmark opens the figures in a new tab (made-up account).
  const second = await context.newPage();
  const acc = [{ id: '11112222', type: 'Aksjesparekonto', name: '', dep: 60000, cash: 0, pos: [{ n: 'Fond', i: 'NO0000000001', g: 'FND', c: 'NOK', q: 10, p: 10000, a: 6000, v: 100000, k: 60000, f: 0 }] }];
  await second.goto(`/assets#holdings-import=${link({ v: 1, bv: 3, src: 'nordnet', acc })}`);
  const review = second.getByRole('dialog', { name: 'Importer beholdning' });
  await expect(review.getByText('Steg 3 av 3', { exact: false })).toBeVisible();
  await expect(second.getByRole('dialog')).toHaveCount(1);
  await review.getByRole('button', { name: 'Oppdater', exact: true }).click();
  await expect(second.getByRole('dialog')).toHaveCount(0);
  const assets = (await quietBlob(request)).assets;
  expect(assets).toMatchObject({ portfolio: 100000, unrealizedGain: 40000 });
  expect(assets.gainReviewMonth).toBeUndefined();

  // The first tab gets the answer too.
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Nordnet: the waiting window opens on «Hent tallene»', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/assets#holdings-import=');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('status')).toContainText('Venter på dataene');
  await expect(dialog.getByText('Steg 2 av 3 · Hent tallene')).toBeVisible();
  await expect(dialog.getByText('Headroom: Nordnet', { exact: true })).toBeVisible();
});
