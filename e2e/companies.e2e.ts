import { test, expect, getBlob, putBlob, seedBlob } from './fixtures';

// Formue → Selskaper: add a company, fetch it from Brønnøysund (stubbed at the
// app route, made-up company), make it an ENK and check what is saved.
test('companies: add, fetch, ENK and save', async ({ page, request }) => {
  const blob = seedBlob();
  delete blob.companies;
  await putBlob(request, blob);

  const asked: string[] = [];
  await page.route('**/api/brreg/*', (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ json: {
      available: true, orgnr: '999888771', stale: false, fetchedAt: '2026-11-01T10:00:00.000Z',
      entity: { name: 'Eksempel Holding AS', formCode: 'AS', naceCode: '64.200', employees: null, hasParent: false, inGroup: false },
      accounts: { year: 2025, type: 'SELSKAP', currency: 'NOK', revenue: 0, operatingResult: -20_000, annualResult: 150_000, equity: 900_000 },
    } });
  });

  await page.goto('/companies');
  await expect(page.getByText('Ingen selskaper ennå.')).toBeVisible();

  await page.getByRole('button', { name: 'Selskap', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Navn' })).toHaveValue('Nytt selskap');

  await page.getByRole('textbox', { name: 'Org.nr.' }).fill('999 888 771');
  await page.getByRole('button', { name: 'Hent' }).click();
  expect(asked).toEqual(['/api/brreg/999888771']);
  await expect(page.getByRole('textbox', { name: 'Navn' })).toHaveValue('Eksempel Holding AS');
  await expect(page.getByText('Brønnøysund · 2025').first()).toBeVisible();

  // Owned 100 % by the user, valued at egenkapital: the first tile shows it.
  await expect(page.getByText(/^900\s000,00\skr$/).first()).toBeVisible();

  // Passing through a register figure without a change keeps its source.
  const equity = page.getByLabel('Egenkapital');
  await equity.focus();
  await equity.blur();
  await expect(page.getByText('Brønnøysund · 2025')).toHaveCount(2);

  // A share outside (0, 100] is refused and the line stays.
  const share = page.getByRole('textbox', { name: 'Eierandel for Deg' });
  await share.fill('150');
  await share.press('Enter');
  await expect(share).toHaveValue('100');
  await expect(page.getByText('Ingen eiere ennå.')).toHaveCount(0);

  await page.getByRole('radio', { name: 'ENK' }).click();
  const taxValue = page.getByLabel('Formuesverdi 1.1.');
  await taxValue.fill('50000');
  await taxValue.blur();
  await expect(page.getByText(/^ENK 50\s000\skr$/)).toBeVisible();

  // The list shows the same company.
  await page.getByRole('radio', { name: 'Liste' }).click();
  await expect(page.getByRole('button', { name: /Eksempel Holding AS/ })).toBeVisible();

  await expect.poll(async () => {
    const { blob: saved } = await getBlob(request);
    return saved.companies;
  }).toMatchObject({
    companies: [{ name: 'Eksempel Holding AS', orgnr: '999888771', form: 'ENK', equity: 900_000, annualResult: 150_000, accountsYear: 2025, taxValue: 50_000 }],
    others: [],
    links: [{ owner: 'me', pct: 100 }],
  });
});

// Formue → Selskaper → Utbytte: plan a dividend from the user's own AS and see
// it taxed as a personal dividend after the shielding deduction.
test('companies: plan a dividend', async ({ page, request }) => {
  const blob = seedBlob();
  blob.companies = {
    companies: [{ id: 'co-a', name: 'Eksempel AS', form: 'AS', role: 'other', equity: 500_000 }],
    others: [],
    links: [{ owner: 'me', company: 'co-a', pct: 100 }],
  };
  await putBlob(request, blob);

  await page.goto('/companies');
  await page.getByRole('tab', { name: 'Utbytte' }).click();
  const amount = page.getByLabel('Utbytte fra hele selskapet');
  await amount.fill('100000');
  await amount.blur();
  const month = page.getByLabel('Utbetales');
  await month.fill('2030-06');
  await month.blur();
  const shielding = page.getByLabel('Ditt skjermingsfradrag');
  await shielding.fill('10000');
  await shielding.blur();
  await page.getByRole('radio', { name: '2030' }).click();

  await expect(page.getByText(/^Utbytteskatt 37,84 % etter skjermingsfradrag$/)).toBeVisible();
  // (100 000 − 10 000) × 37,84 % = 34 056
  await expect(page.getByText(/^skatt 34\s056,00\skr$/)).toBeVisible();

  await expect.poll(async () => {
    const { blob: saved } = await getBlob(request);
    return saved.companies;
  }).toMatchObject({ companies: [{ dividend: 100_000, dividendMonth: '2030-06', shielding: 10_000 }] });
});

// Formue → Selskaper → Planer: copy today into a plan, change the plan and
// compare; today and net worth stay as they were.
test('companies: plan a structure', async ({ page, request }) => {
  const blob = seedBlob();
  blob.companies = {
    companies: [{ id: 'co-a', name: 'Eksempel AS', form: 'AS', role: 'other', equity: 500_000 }],
    others: [],
    links: [{ owner: 'me', company: 'co-a', pct: 100 }],
  };
  await putBlob(request, blob);

  await page.goto('/companies');
  await page.getByRole('tab', { name: 'Planer' }).click();
  await expect(page.getByText(/^Ingen planer ennå\./)).toBeVisible();
  await page.getByRole('button', { name: 'Ny plan fra nå' }).click();
  await expect(page.getByRole('textbox', { name: 'Navn på planen' })).toHaveValue('Plan 1');

  const cost = page.getByLabel('Årlig kostnad');
  await cost.fill('25000');
  await cost.blur();
  await expect(page.getByRole('row', { name: /Årlige kostnader/ })).toContainText(/\+25\s000\skr/);

  // The plan's own dividend: in the plan only, not in today's structure.
  const amount = page.getByLabel('Utbytte fra hele selskapet');
  await amount.fill('100000');
  await amount.blur();
  const month = page.getByLabel('Utbetales');
  await month.fill('2030-06');
  await month.blur();
  await page.getByRole('radiogroup', { name: 'År i planen' }).getByRole('radio', { name: '2030' }).click();
  await expect(page.getByRole('row', { name: /Utbytte til deg etter skatt, 2030/ })).toContainText(/\+62\s160\skr/);

  await expect.poll(async () => {
    const { blob: saved } = await getBlob(request);
    return saved.companies;
  }).toMatchObject({
    companies: [{ id: 'co-a', name: 'Eksempel AS' }],
    plans: [{ name: 'Plan 1', companies: [{ id: 'co-a', yearlyCost: 25_000, dividend: 100_000, dividendMonth: '2030-06' }] }],
  });
  const { blob: saved } = await getBlob(request);
  expect(saved).toMatchObject({ assets: { companies: { value: 500_000 } } });
  expect(JSON.stringify(saved).match(/"yearlyCost"/g)).toHaveLength(1);
  expect(JSON.stringify(saved).match(/"dividendMonth"/g)).toHaveLength(1);
});

// Formue → Selskaper → Planer: income from hours on an operating AS in a plan.
// The fields are in the plan's hours card only, beside the result; the card
// and the table show the figures.
test('companies: income from hours in a plan', async ({ page, request }) => {
  const blob = seedBlob();
  blob.companies = {
    companies: [{ id: 'co-a', name: 'Eksempel AS', form: 'AS', role: 'operating', equity: 100_000 }],
    others: [],
    links: [{ owner: 'me', company: 'co-a', pct: 100 }],
  };
  await putBlob(request, blob);

  await page.goto('/companies');
  // Not in today's structure.
  await expect(page.getByRole('textbox', { name: 'Navn' })).toHaveValue('Eksempel AS');
  await expect(page.getByLabel('Timepris')).toHaveCount(0);

  await page.getByRole('tab', { name: 'Planer' }).click();
  await page.getByRole('button', { name: 'Ny plan fra nå' }).click();
  await expect(page.getByText('Eksempel AS · inntekt fra timer')).toBeVisible();
  await expect(page.getByText(/^Fyll inn timepris og uker/)).toBeVisible();
  await page.getByLabel('Timepris').fill('1000');
  await page.getByLabel('Uker i oppdrag').fill('40');
  const salary = page.getByLabel('Lønn til deg');
  await salary.fill('600000');
  await salary.blur();

  // 40 weeks × 37,5 hours × 1 000 kr = 1 500 000 kr.
  await expect(page.getByRole('row', { name: /Omsetning fra timer/ })).toContainText(/\+1\s500\s000\skr/);
  await expect(page.getByText(/^Lønn og kostnader krever [\d,]+ uker\. Du har [\d,]+ uker å gå på\.$/)).toBeVisible();
  await page.getByText('Vis utregningen').click();
  await expect(page.getByText(/^Timer i oppdrag \(40 uker × 37,5 t\)$/)).toBeVisible();

  await expect.poll(async () => {
    const { blob: saved } = await getBlob(request);
    return saved.companies;
  }).toMatchObject({ plans: [{ companies: [{ id: 'co-a', hours: { rate: 1000, weeks: 40, salary: 600_000 } }] }] });
  const { blob: saved } = await getBlob(request);
  const today = (saved as unknown as { companies: { companies: object[] } }).companies.companies[0];
  expect(today).toMatchObject({ id: 'co-a' });
  expect(today).not.toHaveProperty('hours');
});
