import { useEffect, useInsertionEffect, useLayoutEffect, useRef, type RefObject } from 'react';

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

// Where the search around an opener stops: a level up is the whole app, with its skip link.
const OUTERMOST = 'main, body, body > *';

/** The elements around `el`, nearest first: at each level the next one, the one
 *  before, then the parent. Read while `el` is on the page, for when it is gone. */
function surroundings(el: Element | null): Element[] {
  const around: Element[] = [];
  for (let at = el; at && !at.matches(OUTERMOST); at = at.parentElement) {
    for (const near of [at.nextElementSibling, at.previousElementSibling, at.parentElement]) {
      if (near && !near.matches(OUTERMOST)) around.push(near);
    }
  }
  return around;
}

/** Focus the opener; when it is gone (a deleted row) or can't take the focus, the
 *  control nearest to where it was, else the dialog still open, else the page. */
function restoreFocus(opener: HTMLElement | null, around: Element[]) {
  opener?.focus?.();
  if (document.activeElement && document.activeElement !== document.body) return;
  for (const near of around) {
    if (!near.isConnected) continue;
    const control = near.matches(FOCUSABLE) ? near as HTMLElement : focusablesIn(near)[0];
    control?.focus({ preventScroll: true });
    if (control && document.activeElement === control) return;
  }
  const dialog = [...document.querySelectorAll('[aria-modal="true"]')].at(-1);
  const target = (dialog && focusablesIn(dialog)[0]) ?? document.querySelector('main');
  target?.focus({ preventScroll: true });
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
  // The field `autoFocus` chose. Read in a layout effect: a dialog that this one
  // replaces gives its focus back later, before the effect below runs.
  const autoRef = useRef<HTMLElement | null>(null);
  useInsertionEffect(() => {
    if (active) beforeRef.current = document.activeElement;
    autoRef.current = null;
  }, [active]);
  useLayoutEffect(() => {
    const current = document.activeElement as HTMLElement | null;
    // Only set, never cleared: StrictMode runs this again with the focus outside.
    if (active && ref.current?.contains(current)) autoRef.current = current;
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

    const target = initialFocus?.current ?? autoRef.current ?? focusables()[0] ?? node;
    if (target === node) node.setAttribute('tabindex', '-1');
    target.focus();
    // Not the text of a field with `autoFocus`: the browser doesn't select it either.
    if (target instanceof HTMLInputElement && target !== autoRef.current) target.select();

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
