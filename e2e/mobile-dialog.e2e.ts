import { test, expect, putBlob, seedBlob } from './fixtures';

// A phone with its keyboard open leaves a dialog some 480px. Its buttons stay in
// view there, so what they answer, and the field with the focus, must too
// (seed data is nb locale).

test.use({ viewport: { width: 390, height: 480 } });
test.beforeEach(async ({ request }) => { await putBlob(request, seedBlob()); });

const DIALOGS: [name: string, path: string, opener: string][] = [
  ['transaction', '/budget', 'Legg til for i dag'],
  ['fixed expense', '/budget', 'Legg til — Faste Utgifter'],
  ['saving', '/budget', 'Legg til — Sparing'],
  ['goal', '/', 'Nytt mål'],
  ['salary event', '/salary', 'Registrer hendelse'],
  ['job', '/salary', 'Ny jobb'],
  ['residence', '/bolig', 'Legg til bolig'],
  ['debt', '/assets', 'Legg til gjeld'],
];

for (const [name, path, opener] of DIALOGS) {
  test(`an empty ${name} says what is wrong in view, and no field hides behind the buttons`, async ({ page }) => {
    await page.goto(path);
    await page.getByRole('button', { name: opener }).first().click();
    const dialog = page.getByRole('dialog');
    const save = dialog.getByRole('button', { name: /^Lagre/ });
    await expect(save).toBeInViewport({ ratio: 1 });

    const fields = await dialog.locator('input:not([type=checkbox]):not([type=radio]):visible, select:visible').all();
    const footerTop = () => save.evaluate((el) => {
      let e: HTMLElement | null = el as HTMLElement;
      while (e && getComputedStyle(e).position !== 'sticky') e = e.parentElement;
      return e!.getBoundingClientRect().top;
    });
    const focusEach = async () => {
      for (const field of [...fields, ...fields.toReversed()]) {
        if (!(await field.isEnabled())) continue;
        await field.focus();
        const box = (await field.boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(await footerTop());
      }
    };
    await focusEach();

    for (const field of fields) if (await field.evaluate((e) => e.tagName === 'INPUT' && !(e as HTMLInputElement).disabled)) await field.fill('');
    await save.click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toBeInViewport({ ratio: 1 });
    // In the viewport is not enough: nothing may lie on top of it.
    expect(await alert.evaluate((e) => {
      const r = e.getBoundingClientRect();
      return document.elementFromPoint(r.x + 5, r.y + r.height / 2) === e;
    })).toBe(true);
    // The error text makes the footer taller.
    await focusEach();
  });
}
