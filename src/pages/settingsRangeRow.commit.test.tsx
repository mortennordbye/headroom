// @vitest-environment happy-dom
// The number field next to a Settings slider: a blur that changed nothing must
// not save the value again, since a save marks the setting as the user's own
// and flips its "default" badge.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
const { RangeRow } = await import('./SettingsPage');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx = { lang: 'nb' as 'nb' | 'en' };
vi.mock('../context/FinanceContext', () => ({ useFinance: () => ctx }));

let host: HTMLDivElement;
let root: Root;
const onChange = vi.fn();
const field = () => host.querySelector('input[type="number"]') as HTMLInputElement;
const type = (value: string) => act(() => {
  field().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), value);
  field().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { field().focus(); field().blur(); });
const render = (value: number) =>
  act(() => root.render(<RangeRow label="Avkastning" value={value} onChange={onChange} min={0} max={15} step={0.5} suffix="%" />));

beforeEach(() => {
  ctx.lang = 'nb';
  onChange.mockReset();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('Settings RangeRow', () => {
  it('does not save on a blur that changed nothing', () => {
    render(7);
    blur();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('does not save a value that clamps to the stored one, and shows the stored value', () => {
    render(15);
    type('40');
    blur();
    expect(onChange).not.toHaveBeenCalled();
    expect(field().value).toBe('15');
  });

  it('follows an outside change while focused and untouched, and a blur then saves nothing', () => {
    render(7);
    act(() => { field().focus(); });
    render(9);
    expect(field().value).toBe('9');
    blur();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('saves a changed value, clamped to the slider range', () => {
    render(7);
    type('8,5');
    blur();
    expect(onChange).toHaveBeenCalledWith(8.5);
    onChange.mockReset();
    type('40');
    blur();
    expect(onChange).toHaveBeenCalledWith(15);
  });

  it('reads the number in the UI language', () => {
    ctx.lang = 'en';
    render(7);
    type('8.5');
    blur();
    expect(onChange).toHaveBeenLastCalledWith(8.5);
    type('8,5');
    blur();
    expect(onChange).toHaveBeenCalledTimes(1);
    ctx.lang = 'nb';
    render(7);
    type('2,5');
    blur();
    expect(onChange).toHaveBeenLastCalledWith(2.5);
  });
});
