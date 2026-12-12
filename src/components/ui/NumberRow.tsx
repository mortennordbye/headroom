import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { parseLocaleNumber } from '../../lib/validators';
import { useFinance } from '../../context/FinanceContext';

/**
 * Labelled numeric input with a locally-buffered draft that re-syncs when the
 * committed value changes from outside. Optional provenance `badge` next to the
 * label. Shared by the Pension and Employer-cost pages.
 */
export function NumberRow({
  label,
  value,
  onCommit,
  suffix,
  badge,
  onBlank,
  placeholder,
}: {
  label: string;
  /** Null shows an empty field (with the placeholder). */
  value: number | null;
  onCommit: (v: number) => void;
  suffix?: string;
  badge?: ReactNode;
  /** Called when the field is left empty; without it an empty field goes back to `value`. */
  onBlank?: () => void;
  placeholder?: string;
}) {
  const { lang } = useFinance();
  const shown = value == null ? '' : value.toString();
  const [draft, setDraft] = useState(shown);
  const id = useId();
  // Set only by typing: a blur saves only what the user typed. Callers often
  // show a fallback (`stored ?? 0`), so a typed figure is saved even when it
  // equals the shown one; that save is what marks it as the user's own.
  const typed = useRef(false);
  // Re-sync the editable draft when the committed value changes from outside.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { typed.current = false; setDraft(shown); }, [shown]);
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <label htmlFor={id} className="text-[11px] font-semibold uppercase tracking-[0.12em] min-w-0 [overflow-wrap:anywhere]" style={{ color: 'var(--text-3)' }}>{label}</label>
          {badge}
        </div>
        {suffix && <span className="text-[11px] font-mono" style={{ color: 'var(--text-3)' }}>{suffix}</span>}
      </div>
      <input
        id={id}
        type="number"
        value={draft}
        placeholder={placeholder}
        onChange={(e) => { typed.current = true; setDraft(e.target.value); }}
        onBlur={() => {
          if (!typed.current) return;
          typed.current = false;
          if (onBlank && draft.trim() === '') { setDraft(shown); if (value != null) onBlank(); return; }
          const n = parseLocaleNumber(draft, lang);
          // An empty or unreadable field (a number input hands back '' for text
          // it cannot read) goes back to the stored value instead of saving 0.
          if (!Number.isFinite(n)) { setDraft(shown); return; }
          onCommit(n);
        }}
        className="w-full h-10 px-3 rounded-[8px] text-[14px] font-mono outline-none border"
        style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
      />
    </div>
  );
}
