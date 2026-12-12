import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import { parseLocaleNumber } from '../../lib/validators';
import { useFinance } from '../../context/FinanceContext';

/**
 * Text number input that keeps what the user types as a draft and saves on
 * blur or Enter, never on each keystroke (so "2," or "1 5" mid-typing is not
 * saved as 0). The draft is read with `parseLocaleNumber` in the UI language
 * ("700,000" is 700000 in English, 700 in Norwegian); an unreadable value,
 * or one `allow` refuses, goes back to the stored value, and an unchanged
 * value is not saved again. An empty field calls `onBlank` when given, else it
 * goes back to the stored value. Until the user types, the draft follows
 * `value` when it changes from outside (undo, import, MCP, another client),
 * even while focused, and a blur saves nothing: only typing makes the field
 * dirty, so it can never write a stale value back. A dirty draft is also
 * saved when the field unmounts without a blur (a modal closed with Escape).
 */
export function DraftNumberInput({
  value,
  onCommit,
  onBlank,
  allow,
  baseline,
  ...inputProps
}: {
  /** Null shows an empty field. */
  value: number | null;
  onCommit: (v: number) => void;
  onBlank?: () => void;
  allow?: (v: number) => boolean;
  /** The stored figure a typed value is compared with, when the field shows a
   *  different one (e.g. this month's resolved amount). Defaults to `value`. */
  baseline?: number | null;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'type' | 'onChange' | 'onBlur' | 'onKeyDown'>) {
  const { lang } = useFinance();
  const shown = value == null ? '' : String(value);
  const [draft, setDraft] = useState(shown);
  const [dirty, setDirty] = useState(false);
  // What the user typed and no blur or Enter has saved yet.
  const unsaved = useRef<string | null>(null);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!dirty) setDraft(shown); }, [shown, dirty]);

  // Saves a typed draft; an unreadable or refused one saves nothing.
  const save = (text: string) => {
    if (text.trim() === '') {
      if (onBlank && value != null) onBlank();
      return;
    }
    const n = parseLocaleNumber(text, lang);
    if (!Number.isFinite(n) || (allow && !allow(n))) return;
    if (n !== (baseline === undefined ? value : baseline)) onCommit(n);
  };

  // Clearing `dirty` puts the draft back on the (new) stored value.
  const commit = () => {
    if (!dirty) return;
    unsaved.current = null;
    setDirty(false);
    save(draft);
  };

  // The latest `save`, for the unmount save of the typed draft not yet saved:
  // Escape closes a modal and unmounts the field with no blur.
  const saveRef = useRef(save);
  useEffect(() => { saveRef.current = save; });
  useEffect(() => () => { if (unsaved.current != null) saveRef.current(unsaved.current); }, []);

  return (
    <input
      type="text"
      inputMode="decimal"
      {...inputProps}
      value={draft}
      onChange={(e) => { unsaved.current = e.target.value; setDirty(true); setDraft(e.target.value); }}
      onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
    />
  );
}
