import type { Page } from '@playwright/test';
import { test, expect, getBlob, putBlob, quietBlob, seedBlob } from './fixtures';

// The "Nåværende lån" card on the Boliglån tab (seed data is a homeowner, nb locale).
function currentLoanCard(page: Page) {
  return page.getByRole('main').locator('div')
    .filter({ has: page.getByText('Nåværende lån', { exact: true }) })
    .filter({ has: page.getByText('Opprinnelig lånebeløp', { exact: true }) })
    .last();
}

// "3 200 000 kr" with whatever spaces the locale formatter uses.
const balance = (groups: string) => new RegExp(`Restgjeld\\s*${groups.split(' ').join('\\s')}\\skr`);

test('editing the mortgage balance persists across a reload', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/bolig');
  const card = currentLoanCard(page);
  await expect(card).toContainText(balance('3 200 000'));

  await card.getByText('Restgjeld', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Restgjeld' });
  await dialog.getByRole('spinbutton', { name: 'Restgjeld' }).fill('2950000');
  await dialog.getByRole('button', { name: 'Lagre' }).click();
  await expect(dialog).toBeHidden();
  await expect(card).toContainText(balance('2 950 000'));

  // The autosave lands in assets.houseDebt and nowhere else.
  await expect.poll(async () => (await getBlob(request)).blob.assets.houseDebt).toBe(2_950_000);
  const { blob } = await getBlob(request);
  expect(blob.homeowner).not.toHaveProperty('currentMortgageBalance');
  expect(blob.transition).not.toHaveProperty('currentMortgageBalance');

  await page.reload();
  await expect(currentLoanCard(page)).toContainText(balance('2 950 000'));
});

test('a legacy blob with drifted copies loads the homeowner copy and converges on assets.houseDebt', async ({ page, request }) => {
  // Homeowner mode: the old rules show the homeowner copy, not Assets or transition.
  const legacy = seedBlob();
  legacy.assets.houseDebt = 2_800_000;
  legacy.homeowner = { ...legacy.homeowner, currentMortgageBalance: 2_750_000 };
  legacy.transition = { ...legacy.transition, currentMortgageBalance: 2_700_000 };
  await putBlob(request, legacy);
  const before = (await getBlob(request)).rev;

  await page.goto('/bolig');
  await expect(currentLoanCard(page)).toContainText(balance('2 750 000'));

  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);
  const { blob } = await getBlob(request);
  expect(blob.assets.houseDebt).toBe(2_750_000);
  expect(blob.homeowner).not.toHaveProperty('currentMortgageBalance');
  expect(blob.transition).not.toHaveProperty('currentMortgageBalance');
});

test('a notified rate shows as upcoming until its month, then is the rate', async ({ page, request }) => {
  const upcoming = seedBlob();
  upcoming.homeowner = { ...upcoming.homeowner, rente: 4.11, notifiedRate: 6.37, notifiedRateFrom: '2099-01' };
  await putBlob(request, upcoming);
  const before = (await getBlob(request)).rev;
  await page.goto('/bolig');
  const card = currentLoanCard(page);
  await expect(card).toContainText('Varslet nominell rente');
  await expect(card).toContainText('4,11 %');
  await expect(card).toContainText('6,37 %');
  // Let the page's own load-time save land before writing behind it, or its
  // flush on reload goes out on the old rev and gets a (logged) 409.
  await expect.poll(async () => (await getBlob(request)).rev).toBeGreaterThan(before);

  const due = seedBlob();
  due.homeowner = { ...due.homeowner, rente: 4.11, notifiedRate: 6.37, notifiedRateFrom: '2020-01' };
  await putBlob(request, due);
  await page.reload();
  // The rate before the notice stays only as an earlier rate.
  await expect(card).toContainText(/Rente \(nominell p\.a\.\)\D*6,37\s%Rente til og med des\. 2019\s*4,11\s%/);
  await expect(card).not.toContainText('Varslet nominell rente');

  // This month's record keeps the slice as entered, so a month backfilled from
  // it before the notice keeps the old rate.
  const d = new Date();
  const nowKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  await expect.poll(async () => {
    const snaps = (await getBlob(request)).blob.balanceSnapshots as Record<string, { homeowner?: Record<string, unknown> }> | undefined;
    const h = snaps?.[nowKey]?.homeowner;
    return h && { rente: h.rente, notifiedRate: h.notifiedRate };
  }).toEqual({ rente: 4.11, notifiedRate: 6.37 });
});

test('completing a move shows the changes first, then writes it once into the history', async ({ page, request }) => {
  const start = seedBlob();
  start.housingMode = 'transitioning';
  start.residences = [{ id: 'res-now', address: 'Prøvegata 12', purchasePrice: 3_900_000, moveInDate: '2021-03', moveOutDate: null }];
  await putBlob(request, start);
  await page.goto('/bolig');
  await page.getByRole('button', { name: 'Fullfør flyttingen' }).click();

  const form = page.getByRole('dialog', { name: 'Fullfør flyttingen' });
  await form.getByLabel('Flyttet ut').fill('2026-01-31');
  await form.getByLabel('Salgssum').fill('4750000');
  await form.getByLabel('Adresse på den nye boligen').fill('Nyveien 7');
  await form.getByLabel('Overtok ny bolig').fill('2026-01-15');
  await form.getByLabel('Kjøpesum').fill('6200000');
  await form.getByLabel('Nytt boliglån').fill('4100000');
  await form.getByRole('button', { name: 'Se endringene' }).click();

  const confirm = page.getByRole('dialog', { name: 'Dette endres' });
  await expect(confirm).toContainText('Prøvegata 12');
  await expect(confirm).toContainText('Nyveien 7');
  await expect(confirm).toContainText('Nettoformue');
  expect((await getBlob(request)).blob.residences).toEqual(start.residences); // nothing saved yet
  await confirm.getByRole('button', { name: 'Lagre flyttingen' }).click();

  await expect.poll(async () => (await getBlob(request)).blob.housingMode).toBe('homeowner');
  const { blob } = await getBlob(request);
  expect(blob.residences).toMatchObject([
    { address: 'Nyveien 7', moveInDate: '2026-01-15', moveOutDate: null, purchasePrice: 6_200_000 },
    { id: 'res-now', moveOutDate: '2026-01-31', salePrice: 4_750_000, purchasePrice: 3_900_000 },
  ]);
  expect(blob.assets).toMatchObject({ houseValue: 6_200_000, houseDebt: 4_100_000 });
  await expect(page.getByRole('button', { name: 'Fullfør flyttingen' })).toBeHidden();
});

test('looking at another housing situation saves nothing until it is taken into use', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/bolig');
  await expect(currentLoanCard(page)).toBeVisible();
  const before = await quietBlob(request);
  expect(before.housingMode).toBe('homeowner');

  const moving = page.getByRole('radio', { name: 'Kjøpe & selge' });
  await moving.click();
  await expect(moving).toBeChecked();
  const use = page.getByRole('button', { name: 'Bruk som min situasjon' });
  await expect(use).toBeVisible();
  // Past the autosave delay (500 ms): a save would have landed by now.
  await page.waitForTimeout(1_500);
  expect((await quietBlob(request)).housingMode).toBe('homeowner');

  await use.click();
  await expect(use).toBeHidden();
  await expect(moving).toBeChecked();
  await expect.poll(async () => (await getBlob(request)).blob.housingMode).toBe('transitioning');
});
