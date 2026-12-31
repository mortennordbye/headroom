import { test, expect, putBlob, getBlob, seedBlob } from './fixtures';

// Several catch-up prompts on one loan come in one fixed order, also after a
// decline: instalments first, the largest first, then the plan's paydown (seed data is nb locale).

const monthsBack = (n: number) => {
  const d = new Date();
  const m = new Date(d.getFullYear(), d.getMonth() - n, 1);
  return `${m.getFullYear()}-${String(m.getMonth() + 1).padStart(2, '0')}`;
};

test('catch-up prompts on one loan keep their order after a decline', async ({ page, request }) => {
  const blob = seedBlob();
  const row = { type: 'fixed', destinationKind: 'debt', debtId: 'loan', lastPostedMonth: monthsBack(3) };
  blob.debts = [{ id: 'loan', name: 'Lån', type: 'consumer', balance: 100_000, rate: 12, minPayment: 2000 }];
  blob.savingsAllocations = [{ id: 'row', percent: 10, destinationKind: 'debt', debtId: 'loan' }];
  blob.fixedExpenses = [
    { id: 'P', name: 'Ekstra', amount: 1000, allocationId: 'row', ...row },
    { id: 'R2', name: 'Lite avdrag', amount: 600, ...row },
    { id: 'R1', name: 'Avdrag', amount: 900, ...row },
  ];
  blob.savings = [];
  await putBlob(request, blob);
  await page.goto('/');
  for (const [name, button] of [['Avdrag', 'Bare denne måneden'], ['Lite avdrag', 'Ta igjen alt'], ['Ekstra', 'Ta igjen alt']]) {
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(`«${name}»`);
    await dialog.getByRole('button', { name: button }).click();
  }
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Two months of 1 % interest and 1600 paid, then one with 2500 paid.
  await expect.poll(async () => ((await getBlob(request)).blob.debts as { balance: number }[])[0].balance).toBe(97_282);
});
