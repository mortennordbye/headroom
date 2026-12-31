import { useEffect, useId, useRef, type MouseEvent, type ReactNode, type RefObject } from 'react';
import ReactDOM from 'react-dom';
import { X } from 'lucide-react';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { createModalHistory } from '../../lib/modalHistory';
import { dialogOpened } from '../../lib/openDialogs';

// Shared by every modal; created on first open so importing this needs no window.
let openModalEntry: ReturnType<typeof createModalHistory> | undefined;

interface ModalShellProps {
  title: string;
  /** Escape, Back, the X and a click outside. Returns false when the dialog stays open. */
  onClose: () => void | false;
  /** aria-label for the header X button; omit to render no X (e.g. ConfirmModal). */
  closeLabel?: string;
  /** Optional leading icon in the header row. */
  icon?: ReactNode;
  /** Per-modal panel classes: width (sm:min-w/max-w), spacing (space-y-*), scroll (max-h/overflow/flex-col). */
  panelClassName: string;
  /** id of the element that describes the dialog (wired to aria-describedby). */
  describedBy?: string;
  /** Element to focus on open; falls back to the first focusable child. */
  initialFocus?: RefObject<HTMLElement | null>;
  children: ReactNode;
  /** Optional action row rendered after the body (outside any scrollable child). */
  footer?: ReactNode;
  /** Why the save was refused. In the footer above the buttons, so it is in view when they are. */
  error?: ReactNode;
  /** When true, a backdrop click is ignored so a mis-tap can't discard unsaved
   *  edits; Escape / X / the footer buttons still close. */
  preventBackdropClose?: boolean;
  /** False when a new month's work may run under it: it holds no draft and shows live figures. */
  holdsMonthWork?: boolean;
}

/**
 * The one modal scaffold: portal → dimmed overlay (backdrop-click closes) →
 * panel with focus trap, dialog semantics and the shared header row. Bodies
 * and footers stay bespoke per modal; every dialog built on this inherits
 * Escape-to-close, Tab trapping and focus restore from `useFocusTrap`.
 */
export function ModalShell({
  title, onClose, closeLabel, icon, panelClassName, describedBy, initialFocus, children, footer, error,
  preventBackdropClose, holdsMonthWork = true,
}: ModalShellProps) {
  const dialogRef = useFocusTrap<HTMLDivElement>(onClose, initialFocus);
  const titleId = useId();
  const overlayRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);

  // Back closes the top dialog instead of navigating away (see modalHistory).
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });
  useEffect(() => (openModalEntry ??= createModalHistory(window))(() => onCloseRef.current()), []);
  useEffect(() => (holdsMonthWork ? dialogOpened() : undefined), [holdsMonthWork]);

  // The footer's height, for the overlay's scroll padding: it grows with the error text.
  const hasFooter = !!footer;
  useEffect(() => {
    const el = footerRef.current;
    if (!hasFooter || !el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => overlayRef.current?.style.setProperty('--dialog-footer', `${el.offsetHeight}px`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasFooter]);

  const onBackdrop = (e: MouseEvent) => {
    if (e.target !== e.currentTarget || preventBackdropClose) return;
    // Still open: the click took the focus out of the dialog, so put it back.
    if (onClose() === false) (initialFocus?.current ?? dialogRef.current)?.focus();
  };

  // The overlay scrolls, not the page: a panel taller than the viewport (a long
  // EditModal form) stays reachable top to bottom instead of being clipped by a
  // fixed, vertically centred flex box. Short panels still sit centred.
  // On the phone, scroll padding keeps a focused field above the sticky footer,
  // and off the edge of a scrolling box inside the panel. The 2rem is for WebKit,
  // which scrolls to the text cursor and leaves the field's own edge outside.
  const content = (
    <div ref={overlayRef} role="presentation" className="fixed inset-0 bg-black/60 z-50 overflow-y-auto overscroll-contain max-sm:scroll-pt-8 max-sm:scroll-pb-[calc(var(--dialog-footer,0px)+2rem)]" onClick={onBackdrop}>
      <div role="presentation" className="flex min-h-full items-end sm:items-center justify-center sm:p-4" onClick={onBackdrop}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={describedBy}
          className={`w-full sm:w-auto bg-[var(--bg-card)] rounded-t-[8px] sm:rounded-[8px] p-6 max-sm:[&_.overflow-y-auto]:scroll-py-8 border border-[var(--border)] ${panelClassName}`}
        >
          <div className={`flex items-center shrink-0 ${closeLabel ? 'justify-between' : 'gap-3'}`}>
            <div className="flex items-center gap-2 min-w-0">
              {icon}
              <h3 id={titleId} className="text-[14px] font-semibold text-[var(--text-1)]">{title}</h3>
            </div>
            {closeLabel && (
              <button
                onClick={onClose}
                aria-label={closeLabel}
                className="p-1 rounded-md text-[var(--text-2)] hover:text-[var(--text-1)] hover:bg-[var(--bg-elev)] transition-colors"
              >
                <X size={16} />
              </button>
            )}
          </div>
          {children}
          {/* On the phone the panel is often taller than the screen: the buttons stay in view. */}
          {footer && (
            <div ref={footerRef} className="max-sm:sticky max-sm:bottom-0 max-sm:-mx-6 max-sm:-mb-6 max-sm:px-6 max-sm:pt-1 max-sm:pb-[calc(1.5rem+env(safe-area-inset-bottom))] max-sm:bg-[var(--bg-card)]">
              {error && <p role="alert" className="pt-2 text-[12px] font-medium text-[var(--negative)]">{error}</p>}
              {footer}
            </div>
          )}
        </div>
      </div>
    </div>
  );

  return ReactDOM.createPortal(content, document.body);
}
