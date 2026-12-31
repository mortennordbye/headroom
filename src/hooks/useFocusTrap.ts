import { useEffect, useInsertionEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'textarea:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

const focusablesIn = (root: Element) =>
  Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(el => el.offsetParent !== null);

/** The elements around `el`, nearest first: at each level the next one, the one
 *  before, then the parent. Read while `el` is on the page, for when it is gone. */
function surroundings(el: Element | null): Element[] {
  const around: Element[] = [];
  for (let at = el; at && !at.matches('main, body'); at = at.parentElement) {
    for (const near of [at.nextElementSibling, at.previousElementSibling, at.parentElement]) {
      if (near && !near.matches('main, body')) around.push(near);
    }
  }
  return around;
}

/** Focus the opener; when it is gone (a deleted row) or can't take the focus, the
 *  control nearest to where it was, else the page itself. */
function restoreFocus(opener: HTMLElement | null, around: Element[]) {
  opener?.focus?.();
  if (document.activeElement && document.activeElement !== document.body) return;
  for (const near of around) {
    if (!near.isConnected) continue;
    const control = near.matches(FOCUSABLE) ? near as HTMLElement : focusablesIn(near)[0];
    control?.focus({ preventScroll: true });
    if (control && document.activeElement === control) return;
  }
  document.querySelector('main')?.focus({ preventScroll: true });
}

/**
 * Modal accessibility for portal-based dialogs: traps Tab within the container,
 * closes on Escape, moves focus in on mount, and restores it on unmount
 * (see restoreFocus). Attach
 * the returned ref to the dialog element (which should also carry
 * role="dialog" aria-modal="true" and a label).
 *
 * `initialFocus` — element to focus on open (e.g. the first input). Falls back to
 * the field with `autoFocus`, the first focusable child, then the container itself.
 * `active` — gate for conditionally-rendered dialogs mounted by an always-mounted
 * parent (e.g. a sheet toggled by state): pass the open flag so the trap engages
 * when the element appears. Defaults to true for dialogs rendered only when open.
 */
export function useFocusTrap<T extends HTMLElement>(
  onClose: () => void | false,
  initialFocus?: RefObject<HTMLElement | null>,
  active: boolean = true,
): RefObject<T | null> {
  const ref = useRef<T>(null);
  // The latest onClose, so a new one on each render does not move the focus.
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // What had the focus before the dialog. An insertion effect, because React
  // applies `autoFocus` before the effect below runs.
  const beforeRef = useRef<Element | null>(null);
  useInsertionEffect(() => {
    if (active) beforeRef.current = document.activeElement;
  }, [active]);

  useEffect(() => {
    if (!active) return;
    const node = ref.current;
    if (!node) return;
    // Outside the dialog it is newer than `beforeRef`: a dialog that this one
    // replaces has just given its focus back.
    const current = document.activeElement;
    const opener = (node.contains(current) ? beforeRef.current : current) as HTMLElement | null;
    const around = surroundings(opener);

    const focusables = () => focusablesIn(node);

    // A field with `autoFocus` already has the focus: leave it there.
    if (initialFocus?.current || !node.contains(current)) {
      const target = initialFocus?.current ?? focusables()[0] ?? node;
      if (target === node) node.setAttribute('tabindex', '-1');
      target.focus();
      if (target instanceof HTMLInputElement) target.select();
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      // The focus can start on the text or the panel, which Tab leaves for the buttons.
      if (e.shiftKey && (document.activeElement === first || !items.includes(document.activeElement as HTMLElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };

    node.addEventListener('keydown', onKey);
    return () => {
      node.removeEventListener('keydown', onKey);
      restoreFocus(opener, around);
    };
  }, [initialFocus, active]);

  return ref;
}
