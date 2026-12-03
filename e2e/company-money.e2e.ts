import { test, expect, putBlob, seedBlob } from './fixtures';

// The company model's money views (Avansert): the guess guide's Edit links,
// the money flow with owners, and the pay block's shareable view.

/** The seeded blob in Avansert, with a made-up company model patch. */
async function advanced(request: Parameters<typeof putBlob>[0], patch: Record<string, unknown> = {}) {
  const blob = seedBlob();
  blob.companyModel = { ...(blob.companyModel as Record<string, unknown> | undefined), mode: 'advanced', ...patch };
  await putBlob(request, blob);
}

test('a guess-guide Edit link opens its block and focuses the input', async ({ page, request }) => {
  await advanced(request);
  await page.goto('/employer-cost');
  await page.getByText('Gjetteguide', { exact: true }).click();
  await expect(page.getByTestId('guess-guide')).toBeVisible();

  await page.getByRole('button', { name: 'Endre Sykefravær' }).click();
  await expect(page.getByRole('textbox', { name: 'Sykefravær' })).toBeFocused();

  await page.getByRole('button', { name: 'Endre Bonuspott' }).click();
  await expect(page.getByRole('textbox', { name: 'Bonuspott' })).toBeFocused();
});

test('the money flow and the owners follow the model, and the costs add up', async ({ page, request }) => {
  await advanced(request, {
    resale: { cost: 2_000_000, markupPct: 10 },
    payoutPct: 30,
    owners: [
      { name: 'Eier Holding AS', pct: 90, kind: 'company', holdings: [{ name: 'Søster AS', pct: 100 }] },
      { name: 'Kari', pct: 10, kind: 'person' },
    ],
    // Made-up filed accounts with the figures below the operating result.
    accounts: {
      orgnr: '999900003', name: 'Eksempel Konsulent AS', year: 2025, type: 'SELSKAP', currency: 'NOK',
      revenue: 80_000_000, operatingResult: 9_000_000, netFinance: -700_000, resultBeforeTax: 8_300_000, annualResult: 6_500_000, equity: 10_000_000,
      employees: 52, formCode: 'AS', naceCode: '62.020', hasParent: true, inGroup: true, fetchedAt: '2026-11-01T10:00:00.000Z',
    },
  });
  await page.goto('/employer-cost');

  await page.getByText('Pengestrømmen gjennom selskapet', { exact: true }).click();
  await expect(page.getByTestId('money-flow')).toBeVisible();
  await expect(page.getByTestId('money-flow').getByText(/^Eier Holding AS · /)).toBeVisible();

  await page.getByText('Hvor kostnadene går, og hva som er igjen', { exact: true }).click();
  await expect(page.getByTestId('costs-list').getByText('Underleverandører', { exact: true })).toBeVisible();
  await expect(page.getByTestId('left-list').getByText('Utbytte til eiere', { exact: true })).toBeVisible();

  await page.getByText('Selskapet og eierne', { exact: true }).click();
  await expect(page.getByTestId('owner-tree')).toBeVisible();
  await expect(page.getByTestId('owners-walk')).toContainText('Blir i selskapet');
  // The filed figures sit beside the model; tax is the result before tax less the årsresultat.
  await expect(page.getByTestId('owners-walk')).toContainText('Regnskap 2025');
  await expect(page.getByTestId('owners-walk')).toContainText(/− 1\s800\s000\s*kr/);
});

test('the shareable pay view hides the model\'s estimates', async ({ page, request }) => {
  await advanced(request, { salaryTarget: { gross: 1_000_000, monthsOnAssignment: 6, market: [{ label: 'Fagforening', value: 1_050_000 }] } });
  await page.goto('/employer-cost');
  await page.getByText('Lønnen din ved siden av det du henter inn', { exact: true }).click();

  await expect(page.getByTestId('pay-inputs')).toBeVisible();
  await expect(page.getByTestId('pay-change')).toBeVisible();
  await expect(page.getByTestId('pay-mark-target')).toBeVisible();
  await expect(page.getByTestId('pay-mark-extra-0')).toBeVisible();
  await expect(page.getByTestId('pay-mark-fair')).toHaveCount(1);

  await page.getByRole('radio', { name: 'Delbar visning' }).click();
  await expect(page.getByTestId('pay-share')).toBeVisible();
  await expect(page.getByTestId('pay-inputs')).toHaveCount(0);
  await expect(page.getByTestId('pay-mark-fair')).toHaveCount(0);
  await expect(page.getByTestId('pay-mark-ceiling')).toHaveCount(0);
  await expect(page.getByTestId('pay-mark-target')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Skriv ut' })).toBeVisible();
});
