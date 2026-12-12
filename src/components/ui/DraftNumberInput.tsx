import { useEffect, useState, type InputHTMLAttributes } from 'react';
import { parseLocaleNumber } from '../../lib/validators';

/**
 * Text number input that keeps what the user types as a draft and saves on
 * blur or Enter, never on each keystroke (so "2," or "1 5" mid-typing is not
 * saved as 0). The draft is read with `parseLocaleNumber`; an unreadable value,
 * or one `allow` refuses, goes back to the stored value, and an unchanged
 * value is not saved again. An empty field calls `onBlank` when given, else it
 * goes back to the stored value. While the field is not focused, the draft
 * follows `value` when it changes from outside (undo, import, MCP).
 */
export function DraftNumberInput({
  value,
  onCommit,
  onBlank,
  allow,
  ...inputProps
}: {
  /** Null shows an empty field. */
  value: number | null;
  onCommit: (v: number) => void;
  onBlank?: () => void;
  allow?: (v: number) => boolean;
} & Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'type' | 'onChange' | 'onBlur' | 'onFocus' | 'onKeyDown'>) {
  const shown = value == null ? '' : String(value);
  const [draft, setDraft] = useState(shown);
  const [focused, setFocused] = useState(false);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (!focused) setDraft(shown); }, [shown, focused]);

  const commit = () => {
    if (draft.trim() === '') {
      if (onBlank && value != null) onBlank();
      else setDraft(shown);
      return;
    }
    const n = parseLocaleNumber(draft);
    if (!Number.isFinite(n) || (allow && !allow(n))) { setDraft(shown); return; }
    if (n !== value) onCommit(n);
  };

  return (
    <input
      type="text"
      inputMode="decimal"
      {...inputProps}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => { commit(); setFocused(false); }}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); }}
    />
  );
}
