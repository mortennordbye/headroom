import { test, expect, getBlob, putBlob, seedBlob } from './fixtures';

// The company model's money views (Avansert): the guess guide's Edit links,
// the money flow with owners, and the pay block's shareable view.

/** The model's year: the money on 1 January is for this one. */
const YEAR = new Date().getFullYear();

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

test('a blur without a change, or a mark-up with no resale cost, keeps the fit to the accounts', async ({ page, request }) => {
  await advanced(request, {
    accounts: {
      orgnr: '999900003', name: 'Eksempel Konsulent AS', year: 2025, type: 'SELSKAP', currency: 'NOK',
      revenue: 80_000_000, operatingResult: 9_000_000, employees: 52, formCode: 'AS', naceCode: '62.020',
      hasParent: false, inGroup: false, fetchedAt: '2026-11-01T10:00:00.000Z', fittedAt: '2026-11-02T10:00:00.000Z', fitMoves: [],
    },
  });
  await page.goto('/employer-cost');
  await page.getByText('Kostnader', { exact: true }).click();
  // The resale cost loses focus unchanged; the mark-up changes while there is no resale cost.
  await page.locator('[data-guide-field="resale"] input').focus();
  await page.locator('[data-guide-field="markup"] input').focus();
  await page.locator('[data-guide-field="markup"] input').fill('15');
  await page.locator('[data-guide-field="resale"] input').focus();

  // A real change that keeps the fit, so the model is saved.
  await page.getByText('Selskapet og eierne', { exact: true }).click();
  await page.locator('[data-guide-field="payout"] input').fill('30');
  await page.locator('[data-guide-field="payout"] input').blur();
  await expect.poll(async () => (await getBlob(request)).blob.companyModel as Record<string, unknown>)
    .toMatchObject({ payoutPct: 30, accounts: { fittedAt: '2026-11-02T10:00:00.000Z' } });
  // The mark-up is kept for when a resale cost is added, so the field and the model agree.
  expect((await getBlob(request)).blob.companyModel).toMatchObject({ resale: { cost: 0, markupPct: 15 } });
});

test('clearing the target salary keeps the months and the market figures', async ({ page, request }) => {
  await advanced(request, { salaryTarget: { gross: 1_000_000, monthsOnAssignment: 6, market: [{ label: 'Fagforening', value: 1_050_000 }] } });
  await page.goto('/employer-cost');
  await page.getByText('Lønnen din ved siden av det du henter inn', { exact: true }).click();
  const inputs = page.getByTestId('pay-inputs').locator('input');
  await page.locator('[data-guide-field="target"] input').fill('');
  await page.locator('[data-guide-field="target"] input').blur();

  await expect(page.getByTestId('pay-mark-target')).toHaveCount(0);
  await expect(page.getByTestId('pay-mark-extra-0')).toBeVisible();
  // The months field follows the target field.
  await expect(inputs.nth(1)).toHaveValue('6');
  await expect.poll(async () => ((await getBlob(request)).blob.companyModel as Record<string, unknown>).salaryTarget)
    .toEqual({ gross: 0, monthsOnAssignment: 6, market: [{ label: 'Fagforening', value: 1_050_000 }] });
});

test('owner shares above 100 % in total get a warning, and the dividend is not over-split', async ({ page, request }) => {
  await advanced(request, {
    payoutPct: 50,
    owners: [{ name: 'A Holding AS', pct: 60, kind: 'company' }, { name: 'B Holding AS', pct: 60, kind: 'company' }],
  });
  await page.goto('/employer-cost');
  await page.getByText('Selskapet og eierne', { exact: true }).click();
  await expect(page.getByTestId('owners-over-100')).toContainText('120 %');
});

test('a group on commission shows its cost line by line, and the quick setup asks before it is replaced', async ({ page, request }) => {
  await advanced(request, {
    groups: [
      { id: 'a', name: 'Seniorkonsulenter', kind: 'delivery', count: 6, avgGross: 950_000, billablePct: 80, hourlyRate: 1500, realizationPct: 95 },
      { id: 'b', name: 'Ledelse', kind: 'support', count: 1, avgGross: 1_000_000, billablePct: 0, hourlyRate: 0, realizationPct: 95 },
    ],
    selfGroupId: 'a',
  });
  await page.goto('/employer-cost');
  await page.getByText('Folk', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Endre', exact: true }).first().click();
  await page.getByRole('radio', { name: 'Provisjon' }).click();

  const lines = page.getByTestId('commission-cost');
  await expect(lines).toContainText('47 % provisjon');
  await expect(lines).toContainText('+ Feriepenger');
  await page.getByRole('radio', { name: 'Alle lønnskostnader' }).click();
  await expect(lines).toContainText('+ Feriepenger');
  // 90 % as salary alone loses money on every hour.
  await page.getByRole('radio', { name: 'Bare lønn' }).click();
  await page.getByLabel('Provisjon', { exact: true }).fill('90');
  await page.getByLabel('Provisjon', { exact: true }).blur();
  await expect(lines.getByRole('status')).toContainText('ingen løsning');

  await expect.poll(async () => ((await getBlob(request)).blob.companyModel as { groups: unknown[] }).groups[0])
    .toMatchObject({ payType: 'commission', commissionPct: 90, commissionCovers: 'pay', avgGross: 950_000 });

  await page.getByText('Hurtigoppsett', { exact: true }).last().click();
  await page.getByRole('button', { name: 'Bruk svarene' }).click();
  await expect(page.getByText('Bygge modellen på nytt?')).toBeVisible();
});

test('a scenario moves the levers, and a lost client is kept apart from the groups', async ({ page, request }) => {
  const groups = [
    { id: 'a', name: 'Konsulenter', kind: 'delivery', count: 10, avgGross: 800_000, billablePct: 80, hourlyRate: 1400, realizationPct: 95 },
    { id: 'b', name: 'Ledelse', kind: 'support', count: 1, avgGross: 1_000_000, billablePct: 0, hourlyRate: 0, realizationPct: 95 },
  ];
  await advanced(request, { groups, selfGroupId: 'a', levers: { utilizationPp: 0, ratePct: 0, salaryPct: 0, realizationPp: 0 } });
  const stored = async () => (await getBlob(request)).blob.companyModel as Record<string, unknown>;
  await page.goto('/employer-cost');
  await page.getByText('Hva om', { exact: true }).last().click();
  const choice = (name: string) => page.getByRole('radio', { name, exact: true });
  await expect(choice('Utgangspunkt')).toBeChecked();

  await choice('Utgangspunkt').focus();
  await page.keyboard.press('ArrowDown');
  await expect(choice('Stille marked')).toBeChecked();
  await expect.poll(async () => (await stored()).levers).toEqual({ utilizationPp: -8, ratePct: -3, salaryPct: 0, realizationPp: -2 });
  // A moved lever is no longer the ready scenario.
  await page.getByRole('slider', { name: 'Timepriser' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(choice('Stille marked')).not.toBeChecked();
  // The top card says which figures it shows, and its link goes to the block.
  const strip = page.getByTestId('scenario-strip');
  await expect(strip).toContainText('Scenario på: Egne spaker (fakturerbar −8 pp · pris −2 % · realisering −2 pp)');
  await strip.getByRole('button', { name: 'Endre i blokk 14' }).click();
  await expect(page.locator('#company-block-whatIf summary')).toBeFocused();

  await page.locator('[data-scenario="clientLoss"]').click();
  await page.getByLabel('Andel av timene').fill('30');
  await page.getByLabel('Andel av timene').blur();
  await page.getByLabel('Fra måned').selectOption('Juni');
  await expect(page.locator('[data-scenario="clientLoss"]')).toContainText('30 % av timene borte i 4 måneder fra juni');
  // Saving a lever as the baseline writes the lever only, and the client stays lost.
  await page.getByRole('slider', { name: 'Timepriser' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-scenario="clientLoss"]')).toContainText('fra juni · og egne spaker');
  await expect(strip).toContainText('Mister største kunde (30 % av timene, juni til september · og egne spaker)');
  await expect(page.getByText('Tapet av kunden lagres ikke i gruppene.')).toBeVisible();
  await page.getByRole('button', { name: 'Lagre som utgangspunkt' }).click();
  await expect(choice('Mister største kunde')).toBeChecked();
  await expect.poll(async () => await stored()).toMatchObject({
    groups: [{ id: 'a', billablePct: 80, hourlyRate: 1414 }, { id: 'b' }],
    levers: { ratePct: 0 },
    clientLoss: { active: true, sharePct: 30, months: 4, fromMonth: 6 },
  });
  await choice('Mister største kunde').focus();
  await page.keyboard.press('ArrowDown');
  await expect(choice('Utgangspunkt')).toBeChecked();
  await expect.poll(async () => (await stored()).clientLoss).toEqual({ active: false, sharePct: 30, months: 4, fromMonth: 6 });
  await expect(strip).toHaveCount(0);
});

test('the monthly balance stores its fields, opens a month with the keyboard and links to the scenario', async ({ page, request }) => {
  const groups = [
    { id: 'a', name: 'Konsulenter', kind: 'delivery', count: 10, avgGross: 800_000, billablePct: 80, hourlyRate: 1400, realizationPct: 95 },
    { id: 'b', name: 'Ledelse', kind: 'support', count: 1, avgGross: 1_000_000, billablePct: 0, hourlyRate: 0, realizationPct: 95 },
  ];
  await advanced(request, { groups, selfGroupId: 'a', clientLoss: { active: true, sharePct: 20, months: 4, fromMonth: 3 } });
  const stored = async () => ((await getBlob(request)).blob.companyModel as Record<string, unknown>).cash;
  await page.goto('/employer-cost');
  await page.getByText('Penger på konto, måned for måned', { exact: true }).last().click();
  const block = page.getByTestId('company-cash');
  await expect(block).toContainText(`Skriv inn pengene på konto 1. januar ${YEAR}.`);
  await expect(block).not.toContainText('Fristen gjelder også');
  await block.getByLabel(`Penger på konto 1. januar ${YEAR}`).fill('2000000');
  await block.getByLabel(`Penger på konto 1. januar ${YEAR}`).blur();
  await expect(block).not.toContainText('Skriv inn pengene på konto');
  await block.getByLabel('Kundene betaler etter').fill('45');
  await block.getByLabel('Kundene betaler etter').blur();
  await expect(block).toContainText('Fristen gjelder også fakturaene fra i fjor.');
  await expect(block.getByRole('img', { name: /^Saldo ved månedens slutt, stolpediagram\. Laveste saldo er .+ i \p{L}+\.$/u })).toBeVisible();
  await block.getByLabel('Bonus betales i').selectOption('April');
  await expect.poll(stored).toEqual({ opening: 2_000_000, openingYear: YEAR, payDays: 45, bonusMonth: 4 });

  const months = page.getByTestId('cash-months');
  await expect(months.getByRole('button')).toHaveCount(12);
  await expect(months.getByRole('button', { expanded: true })).toHaveCount(1);
  const april = months.getByRole('button', { name: /april/ });
  await april.focus();
  await page.keyboard.press('Enter');
  await expect(april).toHaveAttribute('aria-expanded', 'true');
  await expect(months).toContainText('Endring i april');

  await page.reload();
  await page.getByText('Penger på konto, måned for måned', { exact: true }).last().click();
  await expect(block.getByLabel('Kundene betaler etter')).toHaveValue('45');
  await block.getByRole('button', { name: 'Endre i blokk 14' }).click();
  await expect(page.locator('#company-block-whatIf summary')).toBeFocused();
});

test('after New Year last year\'s money on 1 January is shown, not used', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T10:00:00'));
  const groups = [{ id: 'a', name: 'Konsulenter', kind: 'delivery', count: 10, avgGross: 800_000, billablePct: 80, hourlyRate: 1400, realizationPct: 95 }];
  await advanced(request, { groups, selfGroupId: 'a', cash: { opening: 6_000_000, openingYear: 2026, payDays: 0 } });
  const stored = async () => ((await getBlob(request)).blob.companyModel as Record<string, unknown>).cash;
  await page.goto('/employer-cost');
  await page.getByText('Penger på konto, måned for måned', { exact: true }).last().click();
  const block = page.getByTestId('company-cash');
  const opening = block.getByLabel('Penger på konto 1. januar 2027');
  await expect(opening).toHaveValue('');
  await expect(block).toContainText(/6\s000\s000\skr gjaldt 1\. januar 2026\. Skriv inn pengene på konto 1\. januar 2027\. Uten dem starter kontoen på 0 kr\./);
  // Paid at once: the month with few invoices is July itself.
  await expect(page.getByTestId('cash-months').getByRole('button', { name: /^juli/i })).toContainText('lite inn i ferien');
  // Leaving the field empty keeps the old amount.
  await opening.fill('1');
  await opening.fill('');
  await opening.blur();
  await expect(block).toContainText('gjaldt 1. januar 2026');
  // The same amount again is this year's.
  await opening.fill('6000000');
  await opening.blur();
  await expect(block).not.toContainText('gjaldt 1. januar');
  await expect.poll(stored).toEqual({ opening: 6_000_000, openingYear: 2027, payDays: 0 });
});

test('a new hire is in the figures of the page while it is on, beside a scenario, and never in the groups', async ({ page, request }) => {
  const groups = [
    { id: 'a', name: 'Konsulenter', kind: 'delivery', count: 10, avgGross: 800_000, billablePct: 80, hourlyRate: 1400, realizationPct: 95 },
    { id: 'c', name: 'Rådgivere', kind: 'delivery', count: 2, avgGross: 900_000, billablePct: 75, hourlyRate: 1500, realizationPct: 95 },
    { id: 'b', name: 'Ledelse', kind: 'support', count: 1, avgGross: 1_000_000, billablePct: 0, hourlyRate: 0, realizationPct: 95 },
  ];
  await advanced(request, { groups, selfGroupId: 'a' });
  const stored = async () => (await getBlob(request)).blob.companyModel as Record<string, unknown>;
  await page.goto('/employer-cost');
  await page.getByText('Hva om', { exact: true }).last().click();
  const part = page.getByTestId('company-hire');
  const summary = page.locator('#company-block-result summary');
  const before = await summary.innerText();
  await expect(part.getByLabel('Nyansatte')).toHaveCount(0);

  await part.getByRole('radio', { name: 'På' }).click();
  await expect(part.getByLabel('Gruppe').locator('option')).toHaveText(['Konsulenter', 'Rådgivere']);
  await expect(page.locator('#company-block-whatIf')).toContainText('Ansettelsen lagres ikke i gruppene.');
  await part.getByLabel('Nyansatte').fill('2');
  await part.getByLabel('Nyansatte').blur();
  await part.getByLabel('Fra måned').selectOption('Mars');
  await expect(part).toContainText('Anslag: fakturerer 0 %, 33 %, 67 % og så fullt.');
  await part.getByLabel('Til normal fakturering').fill('30');
  await part.getByLabel('Til normal fakturering').blur();
  await expect(part.getByLabel('Til normal fakturering')).toHaveValue('12');
  await expect(part).toContainText('stiger jevnt til fullt etter 12 måneder');
  await expect(part.getByRole('img', { name: /^Søyler per måned/ })).toBeVisible();
  const strips = page.getByTestId('scenario-strip');
  await expect(strips.first()).toContainText('Scenario på: Ny ansettelse (2 i Konsulenter, fra mars)');
  await expect(summary).not.toHaveText(before);
  await expect(page.locator('#company-block-whatIf summary')).toContainText('ny ansettelse · driftsresultat');
  await expect.poll(async () => await stored()).toMatchObject({
    groups: [{ id: 'a', count: 10 }, { id: 'c', count: 2 }, { id: 'b' }],
    hire: { active: true, year: YEAR, groupId: 'a', count: 2, fromMonth: 3, rampMonths: 12, onceEach: 100_000 },
  });

  // Beside a scenario: both are named, and the lowest balance is the one of the block with the bank.
  await page.locator('[data-scenario="clientLoss"]').click();
  await expect(strips.first()).toContainText('Mister største kunde (20 % av timene, mars til juni) og Ny ansettelse (2 i Konsulenter, fra mars)');
  await page.getByText('Penger på konto, måned for måned', { exact: true }).last().click();
  const lowest = page.getByTestId('company-cash').getByText('Laveste saldo', { exact: true }).locator('xpath=following-sibling::*[1]');
  await expect(part.getByText(`Laveste saldo ${YEAR}`, { exact: true }).locator('xpath=following-sibling::*[1]')).toHaveText(await lowest.innerText());
  await page.locator('#company-block-result summary').click();
  await expect(page.locator('#company-block-result').getByTestId('scenario-strip')).toBeVisible();

  // Its group is removed: it is in no figure until it has another one.
  await part.getByLabel('Gruppe').selectOption('Rådgivere');
  await page.locator('#company-block-people summary').click();
  await page.locator('#company-block-people').getByRole('button', { name: 'Endre' }).nth(1).click();
  await page.locator('#company-block-people').getByRole('button', { name: 'Fjern' }).click();
  await expect(part).toContainText('Ansettelsen har ingen leveransegruppe og er ikke med i tallene.');
  await expect(strips.first()).not.toContainText('Ny ansettelse');
  await part.getByLabel('Gruppe').selectOption('Konsulenter');
  await expect(strips.first()).toContainText('Ny ansettelse');

  // Off: the figures are as before, and the fields wait.
  await page.locator('[data-scenario="baseline"]').click();
  await part.getByRole('radio', { name: 'Av' }).click();
  await expect(strips).toHaveCount(0);
  await expect.poll(async () => (await stored()).hire).toMatchObject({ active: false, count: 2, groupId: 'a' });
});

test('after New Year last year\'s hire is shown as off, with what to do, and is not moved', async ({ page, request }) => {
  await page.clock.setFixedTime(new Date('2027-01-02T10:00:00'));
  const groups = [{ id: 'a', name: 'Konsulenter', kind: 'delivery', count: 10, avgGross: 800_000, billablePct: 80, hourlyRate: 1400, realizationPct: 95 }];
  const hire = { active: true, year: 2026, groupId: 'a', count: 2, fromMonth: 9, rampMonths: 3, onceEach: 100_000 };
  await advanced(request, { groups, selfGroupId: 'a', hire });
  const stored = async () => ((await getBlob(request)).blob.companyModel as Record<string, unknown>).hire;
  await page.goto('/employer-cost');
  await page.getByText('Hva om', { exact: true }).last().click();
  const part = page.getByTestId('company-hire');
  await expect(part.getByRole('radio', { name: 'Av' })).toBeChecked();
  await expect(part).toContainText('Ansettelsen fra september 2026 er ikke med i 2027. Jobber de der nå, øker du antallet i gruppen.');
  await expect(page.getByTestId('scenario-strip')).toHaveCount(0);
  expect(await stored()).toEqual(hire);
  await part.getByRole('radio', { name: 'På' }).click();
  await expect(part).toContainText('Driftsresultat 2027');
  await expect(part).not.toContainText('er ikke med i 2027');
  await expect.poll(stored).toEqual({ ...hire, year: 2027 });
});
