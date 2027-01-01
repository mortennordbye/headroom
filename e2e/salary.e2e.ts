import { test, expect, putBlob, seedBlob } from './fixtures';

// A salary registered ahead is the next one; "Nå" is the one in effect today.
test('a job shows the salary in effect today, and the next one with its month', async ({ page, request }) => {
  const blob = seedBlob();
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth() + 2, 1);
  const month = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, '0')}`;
  (blob.salaries as object[]).push({ id: 'e2e-next', jobId: 'job-2', effectiveDate: month, grossAnnual: 871_000, changeType: 'raise' });
  await putBlob(request, blob);
  await page.goto('/salary');
  const nextLine = page.getByRole('main').getByText(new RegExp(`^871\\s000\\skr fra ${month}$`));
  await expect(nextLine).toBeVisible();
  await expect(nextLine.locator('xpath=..')).toHaveText(new RegExp(`^Nå760\\s000\\skr871\\s000\\skr fra ${month}$`));
});
