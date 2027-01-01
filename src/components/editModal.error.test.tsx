// @vitest-environment happy-dom
// An error from the last save goes away when a field changes, and comes back
// when the same value fails again.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { translations } from '../i18n/translations';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ({ t: translations.nb, lang: 'nb' }) }));
const { default: EditModal } = await import('./EditModal');

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); document.body.innerHTML = ''; });

describe('EditModal error', () => {
  it('clears on a change and shows again on the next failed save', () => {
    act(() => root.render(
      <EditModal title="X" error="Feil" onSave={() => {}} onCancel={() => {}} fields={[{ key: 'a', label: 'A', type: 'text', value: '' }]} />,
    ));
    expect(document.body.textContent).toContain('Feil');
    const input = document.querySelector('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'b');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.body.textContent).not.toContain('Feil');
    act(() => { document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(document.body.textContent).toContain('Feil');
  });
});
