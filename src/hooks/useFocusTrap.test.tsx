// @vitest-environment happy-dom
// Parents pass a new onClose on each render. That must not move the focus: a
// dialog under another one would take it back.
import { it, expect, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { useFocusTrap } from './useFocusTrap';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function Dialog({ onClose }: { onClose: () => void }) {
  const ref = useFocusTrap<HTMLDivElement>(onClose);
  return <div ref={ref}><button>One</button></div>;
}

it('a render with a new onClose keeps the focus, and Escape calls the new one', () => {
  const host = document.body.appendChild(document.createElement('div'));
  const other = document.body.appendChild(document.createElement('button'));
  const root = createRoot(host);
  const [before, after] = [vi.fn(), vi.fn()];
  act(() => root.render(<Dialog onClose={before} />));
  other.focus();
  act(() => root.render(<Dialog onClose={after} />));
  expect(document.activeElement).toBe(other);
  host.querySelector('button')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(before).not.toHaveBeenCalled();
  expect(after).toHaveBeenCalledTimes(1);
  act(() => root.unmount());
});
