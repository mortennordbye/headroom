import { test, expect, putBlob, seedBlob } from './fixtures';

// A touch screen has no hover, so a button that waits for it is never seen.
test('the delete button on a fixed expense shows without hover', async ({ page, request }) => {
  await putBlob(request, seedBlob());
  await page.goto('/budget');
  const button = page.locator('[data-tour="fixed-expenses"]').getByRole('button', { name: /^Slett —/ }).first();
  await expect(button).toHaveCSS('opacity', '1');
});
