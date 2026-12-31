import type { Locator, Page } from '@playwright/test';
import { test, expect, putBlob, seedBlob } from './fixtures';

// With the keyboard only: a dialog that closes gives the focus back to the
// control that opened it, or to the one nearest to it when that is gone
// (seed data is nb locale).

const now = new Date();
const month = (n: number) => {
  const d = new Date(now.getFullYear(), now.getMonth() + n, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};

function blob() {
  const b = seedBlob();
  const stamp = { lastPostedMonth: month(0) };
  b.savingsAllocations = [{ id: 'al', percent: 0, mode: 'amount', amount: 1500, destinationKind: 'bufferAccount' }];
  b.savings = [
    { id: 's1', name: 'Fond', amount: 1000, destinationKind: 'portfolio', ...stamp },
    // Off the split, so the allocation dialog offers to sync it.
    { id: 's2', name: 'Buffer', amount: 700, mode: 'amount', destinationKind: 'bufferAccount', allocationId: 'al', ...stamp },
  ];
  // Payday was the 12th and the last payslip is a month old: the bell has a reminder.
  b.payday = 12;
  b.payslips = { [month(-1)]: { net: 40_000, gross: 60_000, tax: 20_000, base: 60_000 } };
  return b;
}

async function open(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState('networkidle');
}
const dialog = (page: Page) => page.getByRole('dialog');
async function press(page: Page, target: Locator, key = 'Enter') {
  await target.focus();
  await page.keyboard.press(key);
}
/** Open from `opener` with Enter, close with Escape: the focus is back. */
async function roundTrip(page: Page, opener: Locator) {
  await press(page, opener);
  await expect(dialog(page)).toBeVisible();
  await expect(opener).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
}

test.beforeEach(async ({ page, request }) => {
  await page.clock.setFixedTime(new Date(now.getFullYear(), now.getMonth(), 20, 12));
  await putBlob(request, blob());
});

test('the Budget dialogs give the focus back', async ({ page }) => {
  await open(page, '/budget');
  const main = page.getByRole('main');
  await roundTrip(page, main.getByRole('button', { name: 'Rediger — Trening' }).first()); // ExpenseDialog
  await roundTrip(page, main.getByRole('button', { name: 'Legg til — Faste Utgifter' }));
  await roundTrip(page, main.getByRole('button', { name: 'Rediger — Fond' }).first()); // SavingDialog
  await roundTrip(page, main.getByRole('button', { name: 'Legg til — Sparing' }));
  await roundTrip(page, main.getByRole('button', { name: 'Rediger — Månedsinntekt' })); // EditModal
  await roundTrip(page, main.getByRole('button', { name: 'Slett — Trening' })); // ConfirmModal
  await roundTrip(page, main.getByRole('button', { name: 'Importer lønnsslipp' })); // PayslipImportModal
});

test('a new expense or saving opens on its name, every other dialog on its first control or its safe button', async ({ page }) => {
  await open(page, '/budget');
  const main = page.getByRole('main');
  const field = (name: string) => dialog(page).getByRole('textbox', { name });
  // The phone, and the phone with its keyboard open.
  for (const size of [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 390, height: 480 }]) {
    await page.setViewportSize(size);
    for (const [opener, name, value] of [
      ['Rediger — Trening', 'Navn på utgift', 'Trening'], ['Legg til — Faste Utgifter', 'Navn på utgift', ''],
      ['Rediger — Fond', 'Navn på sparing', 'Fond'], ['Legg til — Sparing', 'Navn på sparing', ''],
    ]) {
      await press(page, main.getByRole('button', { name: opener }).first());
      await expect(field(name)).toHaveValue(value);
      // Not on an edit: a phone would open its keyboard for a change of amount.
      await expect(value ? dialog(page).getByRole('button', { name: 'Avbryt' }).first() : field(name)).toBeFocused();
      await expect(field(name)).toBeInViewport({ ratio: 1 });
      await expect(dialog(page).getByRole('button', { name: /^Lagre/ })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
    }
  }
  await press(page, main.getByRole('button', { name: 'Slett — Trening' }));
  await expect(dialog(page).getByRole('button', { name: 'Avbryt' })).toBeFocused();
  await page.keyboard.press('Escape');
  await press(page, main.getByRole('button', { name: /^Fordeling av sparemålet/ }));
  await expect(dialog(page).getByRole('button', { name: 'Lukk' })).toBeFocused();
});

test('a confirm over a dialog gives the focus back to the dialog, then to the page', async ({ page }) => {
  await open(page, '/budget');
  const opener = page.getByRole('main').getByRole('button', { name: /^Fordeling av sparemålet/ });
  await press(page, opener);
  const sync = dialog(page).getByRole('button', { name: /^Oppdater/ });
  await press(page, sync);
  await expect(dialog(page)).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(1);
  await expect(sync).toBeFocused();
  // Confirmed, the sync button is gone: the focus stays in the dialog under it.
  await page.keyboard.press('Enter');
  await press(page, dialog(page).last().getByRole('button', { name: 'Oppdater', exact: true }));
  await expect(dialog(page)).toHaveCount(1);
  await expect(sync).toHaveCount(0);
  expect(await dialog(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});

test('a confirm from a click that gives no focus, as in Safari, leaves the focus in the dialog under it', async ({ page }) => {
  await open(page, '/budget');
  const click = (target: Locator) => target.evaluate((el: HTMLElement) => {
    (document.activeElement as HTMLElement).blur();
    el.click();
  });
  await click(page.getByRole('main').getByRole('button', { name: /^Fordeling av sparemålet/ }));
  await click(dialog(page).getByRole('button', { name: /^Oppdater beløpene/ }));
  await expect(dialog(page)).toHaveCount(2);
  await click(dialog(page).last().getByRole('button', { name: 'Avbryt' }));
  await expect(dialog(page)).toHaveCount(1);
  await expect(dialog(page).getByRole('button', { name: 'Lukk' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await dialog(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
});

test('after a delete the focus goes to the next row, then to the nearest control', async ({ page }) => {
  await open(page, '/budget');
  const main = page.getByRole('main');
  const remove = async (name: string) => {
    await press(page, main.getByRole('button', { name: `Slett — ${name}` }));
    await expect(dialog(page)).toContainText('slette denne sparingen');
    await press(page, dialog(page).getByRole('button', { name: 'Slett' }));
    await expect(dialog(page)).toHaveCount(0);
  };
  await remove('Fond');
  await expect(main.getByRole('button', { name: 'Rediger — Buffer' }).first()).toBeFocused();
  await remove('Buffer');
  await expect(main.getByRole('button', { name: /^Fordeling av sparemålet/ })).toBeFocused();
});

test('dialogs from the header, the bell and Settings give the focus back', async ({ page }) => {
  await open(page, '/settings');
  const header = page.getByRole('banner');
  await roundTrip(page, header.getByRole('button', { name: 'Ordliste' })); // GlossaryModal
  await roundTrip(page, page.getByRole('main').getByRole('button', { name: 'Administrer historikk' })); // HistoryManagerModal

  // The bell's panel closes when its import dialog opens.
  const bell = header.getByRole('button', { name: /påminnelser venter/ });
  await press(page, bell);
  await press(page, dialog(page).getByRole('button', { name: 'Importer' }).first());
  await expect(dialog(page)).toHaveAttribute('aria-modal', 'true');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(bell).toBeFocused();
});

test('the setup guide and its confirm give the focus back', async ({ page }) => {
  await open(page, '/');
  const guide = page.getByRole('banner').getByRole('button', { name: 'Oppsettsguide' });
  await press(page, guide);
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  const ask = page.getByRole('alertdialog');
  await expect(ask).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  expect(await dialog(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await press(page, ask.getByRole('button', { name: 'Avslutt likevel' }));
  await expect(dialog(page)).toHaveCount(0);
  await expect(guide).toBeFocused();
});

test('a dialog from the phone\'s More sheet gives the focus back to More', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await open(page, '/');
  const more = page.getByRole('navigation').getByRole('button', { name: 'Mer' });
  await roundTrip(page, more);
  await press(page, more);
  await press(page, dialog(page).getByRole('button', { name: 'Ordliste' }));
  await expect(dialog(page).getByRole('heading', { name: 'Ordliste' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(more).toBeFocused();
});

test('a dialog a link opened, with no click, leaves the focus on the page', async ({ page }) => {
  await open(page, '/#reminder=payslip');
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('main').locator(':focus')).toBeVisible();
});
