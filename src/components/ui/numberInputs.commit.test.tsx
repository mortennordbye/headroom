// @vitest-environment happy-dom
// NumberRow and DraftNumberInput save on blur. An empty or unreadable field
// must not save 0 (a number input hands back '' for text it cannot read), and
// a blur on an unchanged value must not save it again, since a save marks the
// value as the user's own.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { NumberRow } from './NumberRow';
import { DraftNumberInput } from './DraftNumberInput';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ctx = { lang: 'nb' as 'nb' | 'en' };
vi.mock('../../context/FinanceContext', () => ({ useFinance: () => ctx }));

let host: HTMLDivElement;
let root: Root;
const input = () => host.querySelector('input') as HTMLInputElement;
// React tracks an input's value itself, so set it through the native setter.
const type = (value: string) => act(() => {
  input().focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
  input().dispatchEvent(new Event('input', { bubbles: true }));
});
const blur = () => act(() => { input().focus(); input().blur(); });
const enter = () => act(() => { input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = '';
});

describe('NumberRow', () => {
  const onCommit = vi.fn();
  const onBlank = vi.fn();
  beforeEach(() => { onCommit.mockReset(); onBlank.mockReset(); ctx.lang = 'nb'; });
  const render = (value: number | null, withBlank = false) =>
    act(() => root.render(<NumberRow label="Saldo" value={value} onCommit={onCommit} onBlank={withBlank ? onBlank : undefined} />));

  it('puts the stored value back on an emptied field instead of saving 0', () => {
    render(250_000);
    type('');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe('250000');
  });

  it('puts the stored value back on text it cannot read', () => {
    render(250_000);
    type('abc');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe('250000');
  });

  it('does not save on a blur that changed nothing', () => {
    render(250_000);
    blur();
    type('250000');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('follows an outside change while focused and untouched, and a blur then saves nothing', () => {
    render(250_000);
    act(() => { input().focus(); });
    render(300_000);
    expect(input().value).toBe('300000');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('reads the number in the UI language', () => {
    ctx.lang = 'en';
    render(1000);
    type('700,000');
    blur();
    expect(onCommit).toHaveBeenLastCalledWith(700_000);
    ctx.lang = 'nb';
    render(1000);
    type('2,5');
    blur();
    expect(onCommit).toHaveBeenLastCalledWith(2.5);
  });

  // Callers pass fallbacks (`stored ?? 0`); typing the shown figure is how the
  // user makes it theirs, so it must be saved.
  it('saves a typed figure that equals the shown one', () => {
    render(0);
    type('');
    type('0');
    blur();
    expect(onCommit).toHaveBeenCalledWith(0);
  });

  it('saves a changed value', () => {
    render(250_000);
    type('260000');
    blur();
    expect(onCommit).toHaveBeenCalledWith(260_000);
  });

  it('still hands an emptied field to onBlank, but not when it was already empty', () => {
    render(5, true);
    type('');
    blur();
    expect(onBlank).toHaveBeenCalledTimes(1);
    render(null, true);
    blur();
    expect(onBlank).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });
});

describe('DraftNumberInput', () => {
  const onCommit = vi.fn();
  const onBlank = vi.fn();
  beforeEach(() => { onCommit.mockReset(); onBlank.mockReset(); ctx.lang = 'nb'; });
  const render = (value: number | null, extra: { onBlank?: () => void; allow?: (v: number) => boolean} = {}) =>
    act(() => root.render(<DraftNumberInput aria-label="Beløp" value={value} onCommit={onCommit} {...extra} />));

  it('saves nothing while typing, then the parsed value on blur', () => {
    render(2);
    type('2,');
    type('2,5');
    expect(onCommit).not.toHaveBeenCalled();
    blur();
    expect(onCommit).toHaveBeenCalledWith(2.5);
  });

  it('reads space-grouped thousands', () => {
    render(1000);
    type('1 250 000');
    enter();
    expect(onCommit).toHaveBeenCalledWith(1_250_000);
  });

  it('puts the stored value back on an empty, unreadable or refused value', () => {
    render(40, { allow: (v) => v >= 0 });
    for (const bad of ['', 'abc', '-5']) {
      type(bad);
      blur();
      expect(input().value).toBe('40');
    }
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('calls onBlank for an emptied field that had a value', () => {
    render(40, { onBlank });
    type('');
    blur();
    expect(onBlank).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('saves a typed value even when it equals the shown one, and shows it plainly', () => {
    // Callers may show a fallback or this month's figure, not the stored one,
    // so typing the shown figure is how the user makes it the stored one.
    render(1500);
    type('1 500');
    blur();
    expect(onCommit).toHaveBeenCalledWith(1500);
    expect(input().value).toBe('1500');
  });

  it('follows an outside change while focused and untouched, and a blur then saves nothing', () => {
    render(4000);
    act(() => { input().focus(); });
    render(5000);
    expect(input().value).toBe('5000');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe('5000');
  });

  it('still saves what the user typed', () => {
    render(4000);
    type('4500');
    render(5000);
    blur();
    expect(onCommit).toHaveBeenCalledWith(4500);
  });

  it('reads the number in the UI language', () => {
    ctx.lang = 'en';
    render(1000);
    type('700,000');
    blur();
    expect(onCommit).toHaveBeenLastCalledWith(700_000);
    type('1,234.5');
    blur();
    expect(onCommit).toHaveBeenLastCalledWith(1234.5);
    ctx.lang = 'nb';
    render(1000);
    type('700,000');
    blur();
    expect(onCommit).toHaveBeenLastCalledWith(700);
  });

  it('puts the value back on an English comma that is not a thousands group', () => {
    ctx.lang = 'en';
    render(1000);
    type('700,5');
    blur();
    expect(onCommit).not.toHaveBeenCalled();
    expect(input().value).toBe('1000');
  });

  it('saves a typed draft when it unmounts without a blur, and only once', () => {
    render(40);
    type('45');
    act(() => root.render(<></>));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(45);
    render(40);
    type('50');
    blur();
    act(() => root.render(<></>));
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('saves nothing on unmount when nothing was typed', () => {
    render(40);
    act(() => { input().focus(); });
    act(() => root.render(<></>));
    expect(onCommit).not.toHaveBeenCalled();
  });

  it('follows an outside change while not focused', () => {
    render(1500);
    render(2000);
    expect(input().value).toBe('2000');
  });
});
